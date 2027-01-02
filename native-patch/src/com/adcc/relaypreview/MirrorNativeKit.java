package com.adcc.relaypreview;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.InetSocketAddress;
import java.net.Proxy;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

public final class MirrorNativeKit {

    public static final String PREF_STORE = "relay_store";
    public static final String PREF_ACCT_COOKIES = "relay_acct_cookies";
    public static final String PREF_NATIVE = "relay_native_v4";
    public static final String PREF_VAULT = "relay_vault";

    public static final String ACTION_DAILY_ALARM = "com.adcc.relaypreview.ACTION_DAILY_ALARM";
    public static final String ACTION_WIDGET_REFRESH = "com.adcc.relaypreview.ACTION_WIDGET_REFRESH";
    public static final String ACTION_WIDGET_CHECKIN = "com.adcc.relaypreview.ACTION_WIDGET_CHECKIN";
    public static final String EXTRA_INTERNAL_SIG = "mirror_internal_sig";

    public static final String CHANNEL_CHECKIN = "mirror_checkin";
    public static final String CHANNEL_ALERT = "mirror_alert";

    public static final int JOB_ID_PERIODIC = 4201;
    public static final int JOB_ID_ONESHOT = 4202;
    public static final int JOB_ID_ONESHOT_REFRESH = 4202;
    public static final int JOB_ID_ONESHOT_CHECKIN = 4203;
    public static final int JOB_ID_RETRY_CHECKIN = 4204;

    private static final String VAULT_KEY_ALIAS = "relay_vault";
    private static final String ENC_PREFIX = "enc:v1:";
    private static final String ENC_SW_PREFIX = "enc:v2:";
    // enc:v3: 信封加密（大 payload）：随机 DEK 软件 AES-GCM 加密正文，
    // Keystore 钥只包裹 32 字节 DEK。旧形态整份多 MB 正文直接过
    // Keystore/TEE doFinal 且全程占 VAULT_LOCK，冷启动大工作区存档
    // 一份就数秒并堵住全部凭据加解密，是存档超时雪崩的放大器。
    // enc:v3s: 同上但 DEK 由软件包裹钥包裹（Keystore 异常降级）。
    private static final String ENC_LARGE_PREFIX = "enc:v3:";
    private static final String ENC_LARGE_SW_PREFIX = "enc:v3s:";
    private static final String PREF_SW_KEY_FILE = "relay_vault_sw";
    private static final String KEY_SW_AES = "sw_aes_256_b64";
    private static final Object VAULT_LOCK = new Object();
    private static final Object BG_SYNC_LOCK = new Object();
    private static final Object DIAG_LOCK = new Object();
    private static final Object SIG_LOCK = new Object();
    private static final Object WIDGET_ACT_LOCK = new Object();
    private static final Object UPDATES_LOCK = new Object();
    private static final Object META_LOCK = new Object();
    private static final Object CRASH_LOCK = new Object();
    static final Object STORE_LOCK = new Object();
    private static volatile Context appCtxRef = null;
    static final Object COOKIE_VAULT_LOCK = new Object();

    // v4.0.67: single-thread FIFO executor for bridge persistence work
    // (proxy map, native meta) so Keystore encryption never blocks the
    // JS bridge thread. Bounded; oldest queued write is dropped when full
    // (a newer write of the same data supersedes it).
    private static final ThreadPoolExecutor PERSIST_EXEC = new ThreadPoolExecutor(
            1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<Runnable>(256),
            new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mirror-persist");
                    t.setDaemon(true);
                    return t;
                }
            },
            new ThreadPoolExecutor.DiscardOldestPolicy() /* 全局流畅:永不 CallerRuns 堵桥线程,旧写被新写取代 */);
    private static final ThreadPoolExecutor HAPTIC_EXEC = new ThreadPoolExecutor(
            1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<Runnable>(32),
            new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mirror-haptic");
                    t.setDaemon(true);
                    return t;
                }
            },
            new ThreadPoolExecutor.DiscardOldestPolicy());
    private static final java.util.concurrent.ScheduledExecutorService STORE_DRAIN_SCHED =
            java.util.concurrent.Executors.newSingleThreadScheduledExecutor(new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mirror-store-drain");
                    t.setDaemon(true);
                    return t;
                }
            });
    static void enqueuePersist(Runnable task) {
        if (task == null) return;
        try {
            PERSIST_EXEC.execute(task);
        } catch (Throwable ignored) {}
    }

    // v4.0.67: encryption circuit breaker. If Keystore encryption keeps
    // failing on a device, every encrypt call used to retry two rounds and
    // every plaintext read retried migration, amplifying jank. After a
    // hard failure, encrypt writes fail fast for 10 minutes (callers fall
    // back / skip); decrypt reads are NOT gated so old ciphertext stays
    // readable.
    private static volatile long vaultKeystoreSkipUntilMs = 0L;
    private static volatile boolean vaultEncBrokenDiagLogged = false;
    static boolean vaultEncBroken() {
        return shouldSkipKeystore();
    }
    private static boolean shouldSkipKeystore() {
        return System.currentTimeMillis() < vaultKeystoreSkipUntilMs;
    }
    private static volatile boolean crashHandlerInstalled = false;
    private static final int DIAG_MAX_ENTRIES = 200;

    private static final String KEY_HAPTICS = "haptics_enabled";
    private static final String KEY_PROXY_MAP = "proxy_map_json";
    private static final String KEY_LAST_DAILY_RUN_DAY = "bg_last_daily_run_day";
    private static final String KEY_DIAG_LOGS = "diag_logs_json";
    private static final String KEY_BG_META = "bg_stations_meta";
    private static final String KEY_BG_META_VER = "bg_stations_meta_ver";
    private static final String KEY_BG_META_HASH = "bg_stations_meta_hash";
    private static final String KEY_BG_SCHEDULE = "bg_schedule_cfg";
    private static final String KEY_BG_UPDATES = "bg_pending_updates";
    private static final String KEY_BG_GEN = "bg_run_gen";
    private static final String KEY_WIDGET_SNAP = "widget_snapshot_json";
    private static final String KEY_LOCK_MODE = "app_lock_mode";
    private static final String KEY_THEME_MODE = "app_theme_mode";
    private static final String KEY_WEBDAV_CFG = "webdav_cfg_json";
    private static final String KEY_WEBDAV_LAST_DAY = "webdav_last_sync_day";
    private static final String KEY_INTERNAL_SIG = "internal_broadcast_sig";
    private static final String KEY_LAST_WIDGET_ACT = "last_widget_action_ms";
    private static final String KEY_WEB_UA = "cached_web_ua";
    private static final String KEY_SHELL_ENABLED = "policy_shell_enabled";
    private static final String KEY_SHELL_ROOT = "policy_shell_root";
    private static final String KEY_PHONE_CTRL = "policy_phone_ctrl_enabled";
    private static final String DEFAULT_WEB_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36";
    /** 桌面 UA 单源（旧 Login Chrome/131 与 Workspace Chrome/128 分叉统一）。
     *  登录窗桌面切换按 origin 持久，后台 Rust/离屏执行同 origin 跟随，
     *  防会话 cookie 绑桌面指纹、后台却用手机 UA 被风控。 */
    public static final String DESKTOP_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

    private MirrorNativeKit() {}

    public static SharedPreferences nativePrefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF_NATIVE, Context.MODE_PRIVATE);
    }

    /** J-35: true receipt = commit() result. J-26: the persisted UA is the
     *  single generation source shared by foreground WebView and background. */
    public static boolean setWebUa(Context ctx, String ua) {
        if (ctx == null || ua == null || ua.trim().length() < 12) return false;
        return nativePrefs(ctx).edit().putString(KEY_WEB_UA, ua.trim()).commit();
    }

    /** J-26: first-launch UA generation: derive once from the device WebView
     *  default (passed in by whichever side runs first), persist with commit,
     *  and thereafter every consumer reads the same persisted value. */
    public static String ensureWebUa(Context ctx, String deviceDefaultUa) {
        if (ctx == null) return DEFAULT_WEB_UA;
        String saved = nativePrefs(ctx).getString(KEY_WEB_UA, "");
        if (saved != null && saved.length() >= 12) return saved;
        String gen = cleanWebUa(deviceDefaultUa);
        if (gen.length() < 12) gen = DEFAULT_WEB_UA;
        nativePrefs(ctx).edit().putString(KEY_WEB_UA, gen).commit();
        return gen;
    }

    public static String cleanWebUa(String rawUa) {
        if (rawUa == null) return "";
        return rawUa.replace("; wv", "").replaceAll("\\bVersion/\\d+\\.\\d+\\s*", "")
                .replaceAll("\\s{2,}", " ").trim();
    }

    public static boolean canScheduleExactAlarmsCompat(Context ctx) {
        if (ctx == null) return false;
        if (android.os.Build.VERSION.SDK_INT < 31) return true;
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        } catch (Exception e) { return false; }
    }

    public static boolean clearBgExpiredCooldown(Context ctx, String acctKey) {
        if (ctx == null || !isValidAcctKey(acctKey)) return false;
        return nativePrefs(ctx).edit().remove("bg_exp_alert|" + acctKey).commit();
    }

    public static String getWebUa(Context ctx) {
        if (ctx == null) return DEFAULT_WEB_UA;
        String ua = nativePrefs(ctx).getString(KEY_WEB_UA, "");
        if (ua != null && ua.length() >= 12) return ua;
        // J-26: background-first launch generates+persist the same UA the
        // foreground will later read (single generation source).
        return ensureWebUa(ctx, null);
    }

    public static boolean isDesktopUaForOrigin(Context ctx, String origin) {
        if (ctx == null || origin == null || origin.length() == 0) return false;
        String norm = originOfUrl(origin);
        return norm.length() > 0
                && nativePrefs(ctx).getBoolean("web_ua_desktop|" + norm, false);
    }

    public static boolean setDesktopUaForOrigin(Context ctx, String origin, boolean desktop) {
        if (ctx == null || origin == null || origin.length() == 0) return false;
        String norm = originOfUrl(origin);
        if (norm.length() == 0) return false;
        SharedPreferences.Editor ed = nativePrefs(ctx).edit();
        if (desktop) ed.putBoolean("web_ua_desktop|" + norm, true);
        else ed.remove("web_ua_desktop|" + norm);
        return ed.commit();
    }

    public static String getWebUaForOrigin(Context ctx, String origin) {
        return isDesktopUaForOrigin(ctx, origin) ? DESKTOP_WEB_UA : getWebUa(ctx);
    }

    public static boolean setShellPolicy(Context ctx, boolean enable, boolean allowRoot) {
        if (ctx == null) return false;
        return nativePrefs(ctx).edit().putBoolean(KEY_SHELL_ENABLED, enable)
                .putBoolean(KEY_SHELL_ROOT, enable && allowRoot).commit();
    }
    public static boolean isShellEnabled(Context ctx) {
        return ctx != null && nativePrefs(ctx).getBoolean(KEY_SHELL_ENABLED, false);
    }
    public static boolean isShellRootEnabled(Context ctx) {
        return ctx != null && nativePrefs(ctx).getBoolean(KEY_SHELL_ENABLED, false) && nativePrefs(ctx).getBoolean(KEY_SHELL_ROOT, false);
    }
    public static boolean setPhoneControlPolicy(Context ctx, boolean enable) {
        if (ctx == null) return false;
        return nativePrefs(ctx).edit().putBoolean(KEY_PHONE_CTRL, enable).commit();
    }
    private static volatile boolean APP_LOCKED_RUNTIME = false;
    private static volatile long LAST_UNLOCK_MS = 0L;

    public static void setAppLockedRuntime(boolean locked) {
        APP_LOCKED_RUNTIME = locked;
        if (locked) {
            STORE_MEM_CACHE.clear();
        } else {
            LAST_UNLOCK_MS = System.currentTimeMillis();
        }
        // R51/J-03: propagate to Rust gateway guard (JNI provided by Rust
        // side as nativeSetAppLocked; absent in old .so -> guarded no-op).
        RustCoreBridge.setAppLocked(locked);
    }

    /** Full app lock (launch mask): runtime lock, or launch mode before the
     *  first native auth of this process (cold start is locked immediately,
     *  no JS round-trip needed). */
    public static boolean isAppLockedRuntime(Context ctx) {
        if (APP_LOCKED_RUNTIME) return true;
        if (ctx != null && "launch".equals(getLockMode(ctx)) && LAST_UNLOCK_MS == 0L) {
            return true;
        }
        return false;
    }

    /** J-04: sensitive mode also self-locks sensitive actions on cold start
     *  until the first native auth succeeds in this process; previously the
     *  window between process start and JS setting the runtime lock left
     *  sensitive bridges open. */
    public static boolean isSensitiveActionBlockedByLock(Context ctx) {
        if (APP_LOCKED_RUNTIME) return true;
        if (ctx == null) return false;
        String mode = getLockMode(ctx);
        if (("launch".equals(mode) || "sensitive".equals(mode)) && LAST_UNLOCK_MS == 0L) return true;
        return false;
    }

    /** J-03: default-deny bridge gate. Unregistered method = denied.
     *  SENSITIVE denied while locked; PUBLIC/CLEANUP/LOCK_CONTROL/
     *  INTERNAL_NONCE pass here (their own in-method gates still apply). */
    public static boolean bridgeAllowed(Context ctx, String qualifiedName) {
        int cat = BridgeRegistry.categoryOf(qualifiedName);
        if (cat == 0) {
            if (ctx != null) appendDiagLogEx(ctx, "WARN", "bridge", String.valueOf(qualifiedName), 0,
                    "未登记桥方法已按默认拒绝拦截", false);
            return false;
        }
        if (cat == BridgeRegistry.SENSITIVE) return !isSensitiveActionBlockedByLock(ctx);
        return true;
    }

    /** J-43: acctKey shape = stationId or stationId__acctId, entity ids are
     *  [A-Za-z0-9][A-Za-z0-9_-]{0,63} with no "__" inside a part, so a key
     *  can never be confused with another account's slot or with the
     *  internal __oauth__:/act|/ck| key forms. */
    public static boolean isValidAcctKey(String acctKey) {
        if (acctKey == null || acctKey.length() == 0 || acctKey.length() > 130) return false;
        String[] parts = acctKey.split("__", -1);
        if (parts.length < 1 || parts.length > 2) return false;
        for (String part : parts) {
            if (part.length() == 0 || part.length() > 64) return false;
            for (int i = 0; i < part.length(); i++) {
                char c = part.charAt(i);
                boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                        || (c >= '0' && c <= '9') || c == '_' || c == '-';
                if (!ok) return false;
                if (i == 0 && (c == '_' || c == '-')) return false;
            }
            if (part.endsWith("_")) return false;
        }
        return true;
    }

    public static boolean isRecentlyUnlocked(long withinMs) {
        return !APP_LOCKED_RUNTIME && LAST_UNLOCK_MS > 0L
                && System.currentTimeMillis() - LAST_UNLOCK_MS <= withinMs;
    }

    public static boolean isPhoneControlPolicyEnabled(Context ctx) {
        return ctx != null && nativePrefs(ctx).getBoolean(KEY_PHONE_CTRL, false);
    }

    public static boolean saveStationSensitiveHeaders(Context ctx, String stationId, String headersJson) {
        if (ctx == null || stationId == null || stationId.trim().length() == 0) return false;
        String k = "hdr:" + stationId.trim();
        if (headersJson == null || headersJson.trim().length() <= 2) {
            vaultRemove(ctx, k);
            return true;
        }
        return vaultWrite(ctx, k, headersJson);
    }

    public static String getStationSensitiveHeaders(Context ctx, String stationId) {
        if (ctx == null || stationId == null || stationId.trim().length() == 0) return "{}";
        // Most stations have no protected headers. Do not queue such lookups
        // behind unrelated Keystore operations during log redaction.
        String vaultKey = "hdr:" + stationId.trim();
        if (!ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                .contains(vaultKey)) return "{}";
        String v = vaultRead(ctx, vaultKey);
        return (v != null && v.trim().startsWith("{")) ? v : "{}";
    }

    public static boolean deleteStationSensitiveHeaders(Context ctx, String stationId) {
        if (ctx == null || stationId == null || stationId.trim().length() == 0) return true;
        return vaultRemove(ctx, "hdr:" + stationId.trim());
    }

    public static String safeJsonObjectPayload(String payload) {
        try {
            return new JSONObject(payload).toString()
                    .replace("\u2028", "\\u2028")
                    .replace("\u2029", "\\u2029");
        } catch (Exception ignored) {
            return "{}";
        }
    }

    public static boolean isHttpOrHttpsUrl(String url) {
        if (url == null) return false;
        String t = url.trim();
        String low = t.toLowerCase(Locale.US);
        if (!(low.startsWith("https://") || low.startsWith("http://"))) return false;
        try {
            Uri u = Uri.parse(t);
            String host = u.getHost();
            return host != null && host.trim().length() > 0;
        } catch (Exception e) {
            return false;
        }
    }

    private static volatile String ephemeralInternalSig = null;

    private static String getInternalBroadcastSecret(Context ctx) {
        synchronized (SIG_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            String raw = sp.getString(KEY_INTERNAL_SIG, null);
            String sig = decryptAndMigratePref(ctx, sp, KEY_INTERNAL_SIG, raw);
            if (sig == null || sig.length() < 24) {
                if (ephemeralInternalSig != null && ephemeralInternalSig.length() >= 24 && vaultEncBroken()) {
                    return ephemeralInternalSig;
                }
                byte[] buf = new byte[32];
                new SecureRandom().nextBytes(buf);
                sig = Base64.encodeToString(buf, Base64.NO_WRAP);
                ephemeralInternalSig = sig;
                try {
                    sp.edit().putString(KEY_INTERNAL_SIG, encryptPrefValue(ctx, sig)).commit();
                } catch (Exception e) {
                    appendDiagLogEx(ctx, "WARN", "vault", "internal-sig", 0,
                            "内部广播密钥落盘失败，暂用进程级临时密钥: " + formatThrowableBrief(e), false);
                }
            }
            return sig;
        }
    }

    public static String getInternalBroadcastSig(Context ctx) {
        return getInternalBroadcastSig(ctx, "");
    }

    public static String getInternalBroadcastSig(Context ctx, String action) {
        String secret = getInternalBroadcastSecret(ctx);
        String msg = (action == null ? "" : action);
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes("UTF-8"), "HmacSHA256"));
            byte[] tag = mac.doFinal(("mirror-bcast-v1:" + msg).getBytes("UTF-8"));
            return Base64.encodeToString(tag, Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    public static boolean verifyInternalBroadcast(Context ctx, Intent intent) {
        return verifyInternalBroadcast(ctx, intent, intent != null ? intent.getAction() : "");
    }

    public static boolean verifyInternalBroadcast(Context ctx, Intent intent, String expectedAction) {
        if (ctx == null || intent == null) return false;
        String got = intent.getStringExtra(EXTRA_INTERNAL_SIG);
        if (got == null || got.length() < 24) return false;
        String expected = getInternalBroadcastSig(ctx, expectedAction);
        if (expected == null || expected.length() < 24) return false;
        try {
            return MessageDigest.isEqual(got.getBytes("UTF-8"), expected.getBytes("UTF-8"));
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean allowWidgetActionNow(Context ctx) {
        synchronized (WIDGET_ACT_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            long last = sp.getLong(KEY_LAST_WIDGET_ACT, 0L);
            long now = System.currentTimeMillis();
            if (now - last < 8000L) return false;
            sp.edit().putLong(KEY_LAST_WIDGET_ACT, now).apply();
            return true;
        }
    }

    // J-18/W05 SSRF gate (native is authoritative): a private/LAN origin is
    // allowed ONLY when all three hold:
    //  (1) a stations DB row exists for that origin (or, for WebDAV, the
    //      explicitly saved WebDAV config origin passed by the caller);
    //  (2) meta privateHostOptInOrigins contains the origin (user explicitly
    //      opted in; read from bg meta items and/or the station row extra);
    //  (3) the first allow was recorded while the app was not locked.
    // The old bgMeta-snapshot fallback (JS-written meta alone could allow a
    // LAN origin when the DB was empty) is deleted.
    private static final String KEY_PRIV_OPTIN_FIRST = "priv_optin_first|";

    // 内存级站源与私网 opt-in 缓存，避免每条 HTTP 请求/网关路由全表扫描 SQLite + 双重 AES 解密。
    private static final Object STATION_ORIGIN_CACHE_LOCK = new Object();
    private static volatile java.util.Set<String> sCachedStationOrigins = null;
    private static volatile java.util.Set<String> sCachedStationOptIns = null;
    private static volatile java.util.Set<String> sCachedMetaOptIns = null;
    private static final java.util.concurrent.atomic.AtomicLong sStationOriginCacheGen =
            new java.util.concurrent.atomic.AtomicLong(0L);

    public static void invalidateStationOriginCache() {
        sStationOriginCacheGen.incrementAndGet();
        synchronized (STATION_ORIGIN_CACHE_LOCK) {
            sCachedStationOrigins = null;
            sCachedStationOptIns = null;
            sCachedMetaOptIns = null;
        }
    }

    private static void ensureStationOriginCacheLoaded(Context ctx) {
        if (sCachedStationOrigins != null && sCachedStationOptIns != null) return;
        // P2-14: Read SQLite OUTSIDE STATION_ORIGIN_CACHE_LOCK to break ABBA deadlock with restoreEncryptedDb
        long startGen = sStationOriginCacheGen.get();
        java.util.Set<String> origins = new java.util.HashSet<String>();
        java.util.Set<String> optIns = new java.util.HashSet<String>();
        boolean loadOk = false;
        try {
            android.database.sqlite.SQLiteDatabase db =
                    MirrorDbHelper.getInstance(ctx).openReadableDbGuarded();
            android.database.Cursor c = db.rawQuery(
                    "SELECT base_url, extra_json FROM stations WHERE deleted_at IS NULL", null);
            try {
                while (c != null && c.moveToNext()) {
                    java.util.List<String> rowOrigs = new java.util.ArrayList<String>(4);
                    String bu = originOfUrl(c.getString(0));
                    if (bu.length() > 0) { origins.add(bu); rowOrigs.add(bu); }
                    String ej = c.getString(1);
                    if (ej != null && ej.length() > 2) {
                        try {
                            JSONObject ex = new JSONObject(ej);
                            for (String fk : new String[]{"apiBase", "apiHost", "siteUrl"}) {
                                String fo = originOfUrl(ex.optString(fk, ""));
                                if (fo.length() > 0) { origins.add(fo); rowOrigs.add(fo); }
                            }
                            JSONArray optArr = ex.optJSONArray("privateHostOptInOrigins");
                            if (optArr != null) {
                                for (int oi = 0; oi < optArr.length(); oi++) {
                                    String oo = originOfUrl(optArr.optString(oi, ""));
                                    /* opt-in 只对声明它的站行自身 origin 生效，禁止跨站串扰 */
                                    if (oo.length() > 0 && rowOrigs.contains(oo)) optIns.add(oo);
                                }
                            }
                            if (ex.optBoolean("allowPrivateHost", false)) {
                                optIns.addAll(rowOrigs);
                            }
                        } catch (Exception ignoredEj) {}
                    }
                }
            } finally { if (c != null) c.close(); }
            loadOk = true;
        } catch (Exception ignoredDb) {}
        if (loadOk) {
            java.util.Set<String> immOrig = java.util.Collections.unmodifiableSet(origins);
            java.util.Set<String> immOpt = java.util.Collections.unmodifiableSet(optIns);
            synchronized (STATION_ORIGIN_CACHE_LOCK) {
                if (sStationOriginCacheGen.get() == startGen) {
                    sCachedStationOrigins = immOrig;
                    sCachedStationOptIns = immOpt;
                }
            }
        }
    }

    public static boolean metaOptInContainsOrigin(Context ctx, String targetOrig) {
        if (ctx == null || targetOrig == null || targetOrig.length() == 0) return false;
        java.util.Set<String> cached = sCachedMetaOptIns;
        if (cached != null) return cached.contains(targetOrig);
        java.util.Set<String> built = new java.util.HashSet<String>();
        try {
            String metaJson = getBgStationsMetaJson(ctx);
            if (metaJson != null && metaJson.length() > 2) {
                String t = metaJson.trim();
                if (t.startsWith("[")) {
                    JSONArray arr = new JSONArray(t);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject st = arr.optJSONObject(i);
                        if (st != null) collectOptInArray(st.optJSONArray("privateHostOptInOrigins"), built);
                    }
                } else if (t.startsWith("{")) {
                    JSONObject o = new JSONObject(t);
                    collectOptInArray(o.optJSONArray("privateHostOptInOrigins"), built);
                    JSONArray arr = o.optJSONArray("stations");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject st = arr.optJSONObject(i);
                            if (st != null) collectOptInArray(st.optJSONArray("privateHostOptInOrigins"), built);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        synchronized (STATION_ORIGIN_CACHE_LOCK) {
            sCachedMetaOptIns = built;
        }
        return built.contains(targetOrig);
    }

    private static void collectOptInArray(JSONArray arr, java.util.Set<String> out) {
        if (arr == null || out == null) return;
        for (int i = 0; i < arr.length(); i++) {
            String o = originOfUrl(arr.optString(i, ""));
            if (o.length() > 0) out.add(o);
        }
    }

    private static boolean optInArrayContains(JSONArray arr, String targetOrig) {
        if (arr == null || targetOrig == null) return false;
        for (int i = 0; i < arr.length(); i++) {
            String o = originOfUrl(arr.optString(i, ""));
            if (targetOrig.equals(o)) return true;
        }
        return false;
    }

    /** DB station row for origin; also reports opt-in found in row extra (memory-cached). */
    private static boolean dbStationRowForOrigin(Context ctx, String targetOrig, boolean[] optInOut) {
        ensureStationOriginCacheLoaded(ctx);
        java.util.Set<String> origins = sCachedStationOrigins;
        java.util.Set<String> optIns = sCachedStationOptIns;
        boolean rowMatch = origins != null && origins.contains(targetOrig);
        if (rowMatch && optInOut != null && optIns != null && optIns.contains(targetOrig)) {
            optInOut[0] = true;
        }
        return rowMatch;
    }

    /** CR-3: the only trusted explicit-saved origin is the WebDAV config
     *  the user saved through the SENSITIVE-gated bridge. Callers pass this
     *  helper's result, never the request base itself. */
    public static String savedWebDavOrigin(Context ctx) {
        try {
            JSONObject cfg = new JSONObject(readWebDavCfgRaw(ctx));
            return cfg.optString("url", "").trim();
        } catch (Exception ignored) { return ""; }
    }

    /** J-18: origin belongs to a user-configured station (stations DB
     *  row matches base_url/apiBase/apiHost/siteUrl origin). Used only
     *  to narrow the VPN/proxy allow to configured stations; private
     *  literal origins still need the full privateHostGate opt-in. */
    public static boolean isConfiguredStationOrigin(Context ctx, String rawUrl) {
        if (ctx == null || rawUrl == null) return false;
        String targetOrig = originOfUrl(rawUrl);
        if (targetOrig.length() == 0) return false;
        return dbStationRowForOrigin(ctx, targetOrig, null);
    }

    public static boolean privateHostGate(Context ctx, String rawUrl, String explicitSavedOrigin) {
        if (ctx == null || rawUrl == null) return false;
        String targetOrig = originOfUrl(rawUrl);
        if (targetOrig.length() == 0) return false;
        boolean[] optInDb = new boolean[]{false};
        boolean rowExists = dbStationRowForOrigin(ctx, targetOrig, optInDb);
        // CR-3: explicitSavedOrigin is not trusted on the caller's word: it
        // must equal the origin actually saved in the WebDAV config, so a
        // caller cannot self-certify an arbitrary private base. Saving that
        // config (SENSITIVE bridge, user-typed URL) is the explicit opt-in.
        boolean explicitSaved = false;
        if (explicitSavedOrigin != null && targetOrig.equals(originOfUrl(explicitSavedOrigin))) {
            String savedDav = savedWebDavOrigin(ctx);
            explicitSaved = savedDav.length() > 0 && targetOrig.equals(originOfUrl(savedDav));
        }
        if (!rowExists && !explicitSaved) return false;
        if (!optInDb[0] && !explicitSaved && !metaOptInContainsOrigin(ctx, targetOrig)) return false;
        // First allow must be recorded while unlocked; later background runs
        // may reuse the recorded first-allow.
        String firstKey = KEY_PRIV_OPTIN_FIRST + targetOrig;
        long firstAt = nativePrefs(ctx).getLong(firstKey, 0L);
        if (firstAt > 0L) return true;
        if (isSensitiveActionBlockedByLock(ctx)) {
            appendDiagLogEx(ctx, "WARN", "ssrf", targetOrig, 0,
                    "私网 origin 首次放行被拒：应用处于锁定状态，需先解锁确认", false);
            return false;
        }
        return nativePrefs(ctx).edit().putLong(firstKey, System.currentTimeMillis()).commit();
    }

    public static String originOfUrl(String url) {
        if (url == null || url.trim().length() == 0) return "";
        try {
            Uri u = Uri.parse(url.trim());
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
            if (!"https".equals(scheme) && !"http".equals(scheme)) return "";
            String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.US);
            if (host.length() == 0) return "";
            int port = u.getPort();
            boolean isDefaultPort = (port <= 0)
                    || ("https".equals(scheme) && port == 443)
                    || ("http".equals(scheme) && port == 80);
            return scheme + "://" + host + (isDefaultPort ? "" : (":" + port));
        } catch (Exception e) {
            return "";
        }
    }

    public static String hostOfUrl(String url) {
        if (url == null || url.length() == 0) return "";
        try {
            String h = Uri.parse(url).getHost();
            return h == null ? "" : h.toLowerCase(Locale.US);
        } catch (Exception e) {
            return "";
        }
    }

    private static String registrableSiteDomain(String host) {
        if (host == null) return "";
        String h = host.trim().toLowerCase(Locale.US);
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() == 0 || h.indexOf(':') >= 0 || h.matches("^(\\d+\\.){3}\\d+$")) return h;
        String[] ps = h.split("\\.");
        if (ps.length <= 2) return h;
        String t2 = ps[ps.length - 2] + "." + ps[ps.length - 1];
        if ("co.uk".equals(t2) || "org.uk".equals(t2) || "ac.uk".equals(t2) || "gov.uk".equals(t2)
                || "com.cn".equals(t2) || "net.cn".equals(t2) || "org.cn".equals(t2) || "gov.cn".equals(t2) || "edu.cn".equals(t2)
                || "com.hk".equals(t2) || "com.tw".equals(t2) || "edu.tw".equals(t2) || "org.tw".equals(t2)
                || "co.jp".equals(t2) || "ne.jp".equals(t2) || "or.jp".equals(t2) || "ac.jp".equals(t2)
                || "com.au".equals(t2) || "net.au".equals(t2) || "org.au".equals(t2) || "co.nz".equals(t2)
                || "co.kr".equals(t2) || "or.kr".equals(t2) || "com.sg".equals(t2) || "com.br".equals(t2)
                || "com.mx".equals(t2) || "co.in".equals(t2) || "com.my".equals(t2) || "edu.kg".equals(t2)
                || "pages.dev".equals(t2) || "workers.dev".equals(t2) || "vercel.app".equals(t2)
                || "netlify.app".equals(t2) || "github.io".equals(t2) || "onrender.com".equals(t2)
                || "zeabur.app".equals(t2) || "hf.space".equals(t2) || "fly.dev".equals(t2) || "railway.app".equals(t2)) {
            return ps.length >= 3 ? (ps[ps.length - 3] + "." + t2) : h;
        }
        return t2;
    }

    public static boolean isSameSiteDomain(String urlA, String urlB) {
        String h1 = hostOfUrl(urlA);
        String h2 = hostOfUrl(urlB);
        if (h1.length() == 0 || h2.length() == 0) return false;
        if (h1.equals(h2)) return true;
        return registrableSiteDomain(h1).equals(registrableSiteDomain(h2));
    }

    private static String normalizeHttpUrl(String raw) throws Exception {
        String s = raw == null ? "" : raw.trim();
        if (s.length() == 0) throw new Exception("地址不能为空");
        if (!s.contains("://")) s = "https://" + s;
        if (!isHttpOrHttpsUrl(s)) {
            throw new Exception("仅支持 http:// 或 https:// 协议");
        }
        return s;
    }

    public static String todayStr() { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()); }
    public static String formatDateForMs(long tsMs) { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date(tsMs)); }
    public static long parseHttpDateMs(String dateHdr) {
        if (dateHdr == null || dateHdr.trim().length() == 0) return -1L;
        String s = dateHdr.trim();
        for (String fmt : new String[]{"EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd-MMM-yyyy HH:mm:ss zzz", "EEE, dd MMM yy HH:mm:ss zzz", "EEE MMM dd HH:mm:ss yyyy"}) {
            try { SimpleDateFormat sdf = new SimpleDateFormat(fmt, Locale.US); sdf.setTimeZone(java.util.TimeZone.getTimeZone("GMT")); Date d = sdf.parse(s); if (d != null) return d.getTime(); } catch (Exception ignored) {}
        }
        return -1L;
    }
    public static long clampClockOffsetMs(long offsetMs) { long maxOff = 36L * 3600L * 1000L; return (offsetMs > maxOff || offsetMs < -maxOff) ? 0L : offsetMs; }
    public static String stationDayAt(long tsMs, long clockOffsetMs) { return formatDateForMs(tsMs + clampClockOffsetMs(clockOffsetMs)); }
    public static Integer parseTzOffsetMin(JSONObject st) {
        if (st == null || !st.has("tzOffsetMin") || st.isNull("tzOffsetMin")) return null;
        int m = st.optInt("tzOffsetMin", Integer.MIN_VALUE);
        return (m >= -720 && m <= 840) ? Integer.valueOf(m) : null;
    }
    public static String stationDayAt(long tsMs, long clockOffsetMs, Integer tzOffsetMin) {
        if (tzOffsetMin != null && tzOffsetMin.intValue() >= -720 && tzOffsetMin.intValue() <= 840) {
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            sdf.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
            return sdf.format(new Date(tsMs + tzOffsetMin.intValue() * 60000L));
        }
        return stationDayAt(tsMs, clockOffsetMs);
    }
    private static int parseWindowMin(String hm) {
        if (hm == null) return -1;
        String s = hm.trim();
        if (s.length() != 5 || s.charAt(2) != ':') return -1;
        try {
            int h = Integer.parseInt(s.substring(0, 2));
            int m = Integer.parseInt(s.substring(3, 5));
            if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
            return h * 60 + m;
        } catch (Exception ignored) { return -1; }
    }
    public static boolean isWithinCheckinWindow(long tsMs, long clockOffsetMs, Integer tzOffsetMin, String startHm, String endHm) {
        int sMin = parseWindowMin(startHm);
        int eMin = parseWindowMin(endHm);
        if (sMin < 0 || eMin < 0 || sMin == eMin) return true;
        java.util.Calendar cal;
        if (tzOffsetMin != null && tzOffsetMin.intValue() >= -720 && tzOffsetMin.intValue() <= 840) {
            cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"));
            cal.setTimeInMillis(tsMs + tzOffsetMin.intValue() * 60000L);
        } else {
            cal = java.util.Calendar.getInstance();
            cal.setTimeInMillis(tsMs + clampClockOffsetMs(clockOffsetMs));
        }
        int curMin = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE);
        return sMin < eMin ? (curMin >= sMin && curMin <= eMin) : (curMin >= sMin || curMin <= eMin);
    }

    public static String nowHm() {
        return new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
    }

    private static volatile Boolean sHapticsEnabled = null;
    private static volatile Vibrator sCachedVibrator = null;
    private static volatile boolean sVibratorChecked = false;
    private static volatile boolean sHasVibrator = false;

    public static boolean isHapticsEnabled(Context ctx) {
        Boolean cached = sHapticsEnabled;
        if (cached != null) return cached.booleanValue();
        boolean val = ctx == null || nativePrefs(ctx).getBoolean(KEY_HAPTICS, true);
        sHapticsEnabled = Boolean.valueOf(val);
        return val;
    }

    public static boolean setHapticsEnabled(Context ctx, boolean on) {
        if (ctx == null) return false;
        boolean ok = nativePrefs(ctx).edit().putBoolean(KEY_HAPTICS, on).commit();
        if (ok) sHapticsEnabled = Boolean.valueOf(on);
        return ok;
    }

    @SuppressWarnings("deprecation")
    public static void haptic(final Context ctx, final String kind) {
        if (ctx == null || !isHapticsEnabled(ctx)) return;
        final Context appCtx = ctx.getApplicationContext();
        final String k = kind == null ? "tap" : kind;
        /* 120Hz 零卡顿：使用独立 HAPTIC_EXEC 派发，绝不与 PERSIST_EXEC 上的 Keystore/fsync 写盘排队竞争 */
        try { HAPTIC_EXEC.execute(new Runnable() {
            @Override public void run() {
                try {
                    Vibrator v = sCachedVibrator;
                    if (!sVibratorChecked) {
                        v = (Vibrator) appCtx.getSystemService(Context.VIBRATOR_SERVICE);
                        sCachedVibrator = v;
                        sHasVibrator = (v != null && v.hasVibrator());
                        sVibratorChecked = true;
                    }
                    if (v == null || !sHasVibrator) return;
                    if (Build.VERSION.SDK_INT >= 26) {
                        if ("success".equals(k)) {
                            v.vibrate(VibrationEffect.createWaveform(
                                    new long[]{0, 14, 38, 22}, new int[]{0, 80, 0, 120}, -1));
                        } else if ("warn".equals(k)) {
                            v.vibrate(VibrationEffect.createOneShot(28, 145));
                        } else if ("medium".equals(k)) {
                            v.vibrate(VibrationEffect.createOneShot(16, 95));
                        } else if ("tick".equals(k)) {
                            v.vibrate(VibrationEffect.createOneShot(8, 42));
                        } else {
                            v.vibrate(VibrationEffect.createOneShot(11, 55));
                        }
                    } else {
                        long ms = "warn".equals(k) ? 28L : ("success".equals(k) ? 24L : ("medium".equals(k) ? 16L : 10L));
                        v.vibrate(ms);
                    }
                } catch (Exception ignored) {}
            }
        }); } catch (Throwable ignoredH) {}
    }

    private static volatile SecretKey cachedVaultKey = null;
    private static volatile SecretKey cachedSwKey = null;
    /* v3s 归档写入闸门：归档加密产出 enc:v3s 后、rename 落位前，
       文件系统上还看不到 v3s（dst 仍旧形态、tmp 可能未写），升
       硬件清理若此刻计数为 0 删软件包裹钥，rename 后的 v3s 归档
       永久解不开。写入方 begin/end 包住加密到落位全程；清理删钥
       前查闸门，在途就延期（下轮查询再清）。闸门先于加密取得：
       清理若先删钥，写入方随后 softwareFallbackKey 会生成并
       commit 新钥，v3s 绑新钥仍可解。 */
    private static final Object SW_ARCHIVE_GATE = new Object();
    private static int swArchiveWritesInFlight = 0;
    public static void beginArchiveSwWrite() {
        synchronized (SW_ARCHIVE_GATE) { swArchiveWritesInFlight++; }
    }
    public static void endArchiveSwWrite() {
        synchronized (SW_ARCHIVE_GATE) {
            if (swArchiveWritesInFlight > 0) swArchiveWritesInFlight--;
        }
    }
    /** 调用方须持 VAULT_LOCK。无在途 v3s 写入才删软件包裹钥；
     *  钥本就不存在视为已清。返回 false=延期/删除失败，调用方
     *  不得清降级标记假报已升硬件。 */
    private static boolean deleteSoftwareKeyIfNoArchiveInFlight(Context ctx) {
        synchronized (SW_ARCHIVE_GATE) {
            if (swArchiveWritesInFlight > 0) return false;
            try {
                SharedPreferences swSp = ctx.getApplicationContext()
                        .getSharedPreferences(PREF_SW_KEY_FILE, Context.MODE_PRIVATE);
                if (!swSp.contains(KEY_SW_AES_WRAPPED) && !swSp.contains(KEY_SW_AES)) {
                    cachedSwKey = null;
                    return true;
                }
                if (swSp.edit().remove(KEY_SW_AES_WRAPPED).remove(KEY_SW_AES).commit()) {
                    cachedSwKey = null;
                    return true;
                }
            } catch (Throwable ignored) {}
            return false;
        }
    }
    private static final SecureRandom SW_GCM_RNG = new SecureRandom();

    private static void invalidateVaultKeyCache() {
        cachedVaultKey = null;
    }

    private static SecretKey vaultKey() throws Exception {
        SecretKey k = cachedVaultKey;
        if (k != null) return k;
        synchronized (VAULT_LOCK) {
            if (cachedVaultKey != null) return cachedVaultKey;
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(VAULT_KEY_ALIAS)) {
                KeyStore.Entry entry = ks.getEntry(VAULT_KEY_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    SecretKey sk = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                    if (sk != null) {
                        cachedVaultKey = sk;
                        return cachedVaultKey;
                    }
                }
                throw new IllegalStateException("Keystore entry temporarily unavailable");
            }
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(new KeyGenParameterSpec.Builder(
                    VAULT_KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build());
            cachedVaultKey = kg.generateKey();
            return cachedVaultKey;
        }
    }

    // App-private MODE_PRIVATE AES-256-GCM fallback key (requires zero storage permissions).
    private static final String KEY_VAULT_SW_FALLBACK = "vault_software_fallback";
    private static final String KEY_VAULT_SW_SINCE = "vault_software_fallback_since";

    /** J-05: fallback flag is persisted (commit) so it survives process death
     *  and JS can query it every time the settings page opens, not only once
     *  at startup. Cleared (persisted) when Keystore encryption recovers. */
    static void setVaultSoftwareFallbackPersisted(Context ctx, boolean on) {
        if (ctx == null) return;
        try {
            SharedPreferences sp = nativePrefs(ctx);
            if (on == sp.getBoolean(KEY_VAULT_SW_FALLBACK, false)) return;
            SharedPreferences.Editor ed = sp.edit().putBoolean(KEY_VAULT_SW_FALLBACK, on);
            if (on) ed.putLong(KEY_VAULT_SW_SINCE, System.currentTimeMillis());
            else ed.remove(KEY_VAULT_SW_SINCE);
            ed.commit();
        } catch (Exception ignored) {}
    }

    public static boolean isVaultSoftwareFallback(Context ctx) {
        if (ctx == null) return false;
        if (vaultEncBrokenDiagLogged || shouldSkipKeystore()) return true;
        try { return nativePrefs(ctx).getBoolean(KEY_VAULT_SW_FALLBACK, false); }
        catch (Exception e) { return false; }
    }

    /** J-05+B8 bridge payload: {softwareFallback, sinceMs,
     *  keystoreSkipUntilMs, storageLevel, swRemaining, keystoreHardware}.
     *  查询即触发自动升硬件扫描（能升的升、升不了明示残余条数）。 */
    public static String getVaultSecurityStateJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            int swRemaining = ctx == null ? 0 : upgradeSoftwareVaultIfPossible(ctx);
            String level = swRemaining > 0 ? "software" : keystoreStorageLevel();
            o.put("softwareFallback", swRemaining > 0 || shouldSkipKeystore()
                    || vaultEncBrokenDiagLogged);
            o.put("sinceMs", ctx == null ? 0L : nativePrefs(ctx).getLong(KEY_VAULT_SW_SINCE, 0L));
            o.put("keystoreSkipUntilMs", vaultKeystoreSkipUntilMs);
            o.put("storageLevel", level);
            o.put("swRemaining", swRemaining);
            o.put("keystoreHardware", "hardware".equals(level));
        } catch (Exception ignored) {}
        return o.toString();
    }

/** B8 存储等级实查：KeyInfo.isInsideSecureHardware（API31+ 优先
     *  getSecurityLevel）。查不到回 unknown，绝不假报硬件。 */
    private static String keystoreStorageLevel() {
        try {
            SecretKey k = vaultKey();
            javax.crypto.SecretKeyFactory f = javax.crypto.SecretKeyFactory
                    .getInstance(k.getAlgorithm(), "AndroidKeyStore");
            android.security.keystore.KeyInfo info = (android.security.keystore.KeyInfo)
                    f.getKeySpec(k, android.security.keystore.KeyInfo.class);
            if (Build.VERSION.SDK_INT >= 31) {
                int lvl = info.getSecurityLevel();
                if (lvl == android.security.keystore.KeyProperties.SECURITY_LEVEL_STRONGBOX
                        || lvl == android.security.keystore.KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT) {
                    return "hardware";
                }
                return "keystore";
            }
            return info.isInsideSecureHardware() ? "hardware" : "keystore";
        } catch (Throwable e) {
            return "unknown";
        }
    }

    /** B8 软件加密残余计数：四处 prefs 里 enc:v2:/v2sw: 形态条数。 */
    static int countSoftwareEncryptedValues(Context ctx) {
        if (ctx == null) return 0;
        int n = 0;
        String[] prefFiles = {PREF_STORE, PREF_NATIVE, PREF_ACCT_COOKIES};
        for (String pf : prefFiles) {
            try {
                for (Object v : ctx.getApplicationContext()
                        .getSharedPreferences(pf, Context.MODE_PRIVATE).getAll().values()) {
                    if (v instanceof String && ((String) v).startsWith(ENC_SW_PREFIX)) n++;
                }
            } catch (Throwable ignored) {}
        }
        try {
            for (Object v : ctx.getApplicationContext()
                    .getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE).getAll().values()) {
                if (v instanceof String && ((String) v).startsWith("v2sw:")) n++;
            }
        } catch (Throwable ignored) {}
        // enc:v3s: 工作区归档同样绑软件包裹钥：残余计数必须含归档文件，
        // 否则升硬件清理会删包裹钥、v3s 归档永久解不开。只读文件头判定。
        try {
            java.io.File dir = new java.io.File(
                    ctx.getApplicationContext().getFilesDir(), "ws_archives");
            java.io.File[] files = dir.listFiles();
            if (files != null) {
                for (java.io.File f : files) {
                    if (f == null || !f.isFile()) continue;
                    String fn = f.getName();
                    // 在途 tmp（.json.tmp.*）同样绑软件钥，必须计数；
                    // meta 侧车及其 tmp 不含归档内容，排除。
                    boolean archiveFile = (fn.endsWith(".json") && !fn.endsWith(".meta.json"))
                            || (fn.indexOf(".json.tmp.") >= 0 && fn.indexOf(".meta.json.tmp.") < 0);
                    if (!archiveFile) continue;
                    java.io.FileInputStream fis = null;
                    try {
                        fis = new java.io.FileInputStream(f);
                        byte[] head = new byte[16];
                        int read = fis.read(head);
                        if (read > 0 && new String(head, 0, read, "UTF-8")
                                .startsWith(ENC_LARGE_SW_PREFIX)) n++;
                    } catch (Throwable ignoredOne) {
                    } finally {
                        if (fis != null) try { fis.close(); } catch (Exception ignored) {}
                    }
                }
            }
        } catch (Throwable ignored) {}
        return n;
    }

    /** B8 能升硬件就自动升：Keystore 探针（加密+解密回读）通过后，
     *  把全部软件加密值逐条迁移为 Keystore 形态（每条回读校验、
     *  按文件 commit）；全部迁完才删软件包裹钥，任一条失败保留
     *  包裹与原值不丢钥。返回迁移后软件残余条数。设置页查询
     *  getVaultSecurityStateJson 时触发，读路径另有逐条升级。 */
    public static int upgradeSoftwareVaultIfPossible(Context ctx) {
        if (ctx == null) return 0;
        synchronized (VAULT_LOCK) {
            int remaining = countSoftwareEncryptedValues(ctx);
            if (remaining == 0) {
                // 无残余：清降级标记，残留包裹一并删（无数据绑它）；
                // v3s 归档在途写入时删钥延期，残余按 1 报不假报升完。
                if (!deleteSoftwareKeyIfNoArchiveInFlight(ctx)) return 1;
                appendDiagLogEx(ctx, "INFO", "vault", "sw-upgrade", 0,
                        "软件加密无残余，已删除软件包裹密钥", false);
                setVaultSoftwareFallbackPersisted(ctx, false);
                return 0;
            }
            if (shouldSkipKeystore()) return remaining;
            try {
                String probe = encryptWithKeystoreKey("mirror-ks-probe", ENC_PREFIX, null);
                String back = decryptGcmPayload(ctx,
                        probe.substring(ENC_PREFIX.length()), false, null);
                if (!"mirror-ks-probe".equals(back)) return remaining;
            } catch (Throwable probeErr) {
                return remaining;
            }
            int migrated = 0;
            String[] prefFiles = {PREF_STORE, PREF_NATIVE, PREF_ACCT_COOKIES};
            for (String pf : prefFiles) {
                try {
                    SharedPreferences sp = ctx.getApplicationContext()
                            .getSharedPreferences(pf, Context.MODE_PRIVATE);
                    Map<String, String> origVals = new LinkedHashMap<String, String>();
                    Map<String, String> upgradedVals = new LinkedHashMap<String, String>();
                    for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                        Object v = e.getValue();
                        if (!(v instanceof String) || !((String) v).startsWith(ENC_SW_PREFIX)) continue;
                        String plain = decryptPrefValue(ctx, (String) v);
                        if (plain == null) continue;
                        String upgraded = encryptWithKeystoreKey(plain, ENC_PREFIX, null);
                        String verify = decryptGcmPayload(ctx,
                                upgraded.substring(ENC_PREFIX.length()), false, null);
                        if (!plain.equals(verify)) continue;
                        origVals.put(e.getKey(), (String) v);
                        upgradedVals.put(e.getKey(), upgraded);
                    }
                    // P2 落盘前复核原值：迁移期间并发写入的新值不许被
                    // 旧明文的迁移结果覆盖；原值已变就跳过该条，下轮再迁。
                    SharedPreferences.Editor ed = sp.edit();
                    boolean dirty = false;
                    for (Map.Entry<String, String> e : origVals.entrySet()) {
                        if (!e.getValue().equals(sp.getString(e.getKey(), null))) continue;
                        ed.putString(e.getKey(), upgradedVals.get(e.getKey()));
                        dirty = true;
                        migrated++;
                    }
                    if (dirty && !ed.commit()) migrated = -1;
                } catch (Throwable fileErr) {
                    appendDiagLogEx(ctx, "WARN", "vault", "sw-upgrade", 0,
                            "软件加密迁移文件失败（保留原值）: " + formatThrowableBrief(fileErr), false);
                }
            }
            try {
                SharedPreferences sp = ctx.getApplicationContext()
                        .getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE);
                Map<String, String> origVals = new LinkedHashMap<String, String>();
                Map<String, String> upgradedVals = new LinkedHashMap<String, String>();
                for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                    Object v = e.getValue();
                    if (!(v instanceof String) || !((String) v).startsWith("v2sw:")) continue;
                    String aad = "vault:" + e.getKey();
                    String plain = decryptGcmPayload(ctx, ((String) v).substring(5), true, aad);
                    if (plain == null) continue;
                    String upgraded = encryptWithKeystoreKey(plain, "v2:", aad);
                    String verify = decryptGcmPayload(ctx, upgraded.substring(3), false, aad);
                    if (!plain.equals(verify)) continue;
                    origVals.put(e.getKey(), (String) v);
                    upgradedVals.put(e.getKey(), upgraded);
                }
                // P2 落盘前复核原值：同上，并发新值优先，跳过已变条目。
                SharedPreferences.Editor ed = sp.edit();
                boolean dirty = false;
                for (Map.Entry<String, String> e : origVals.entrySet()) {
                    if (!e.getValue().equals(sp.getString(e.getKey(), null))) continue;
                    ed.putString(e.getKey(), upgradedVals.get(e.getKey()));
                    dirty = true;
                    migrated++;
                }
                if (dirty && !ed.commit()) migrated = -1;
            } catch (Throwable vaultErr) {
                appendDiagLogEx(ctx, "WARN", "vault", "sw-upgrade", 0,
                        "vault 软件加密迁移失败（保留原值）: " + formatThrowableBrief(vaultErr), false);
            }
            int after = countSoftwareEncryptedValues(ctx);
            if (after == 0) {
                if (!deleteSoftwareKeyIfNoArchiveInFlight(ctx)) return 1;
                vaultEncBrokenDiagLogged = false;
                vaultKeystoreSkipUntilMs = 0L;
                setVaultSoftwareFallbackPersisted(ctx, false);
                appendDiagLogEx(ctx, "INFO", "vault", "sw-upgrade", 0,
                        "软件加密已全部升至 Keystore 并删除软件包裹密钥", false);
            } else if (migrated > 0) {
                appendDiagLogEx(ctx, "INFO", "vault", "sw-upgrade", 0,
                        "软件加密部分升级，残余 " + after + " 条保留软件包裹", false);
            }
            return after;
        }
    }

    /** 软件回退密钥包裹：KEK 由签名证书+包名+ANDROID_ID 派生，
     *  落盘只存 AES-GCM 包裹形态（sw_aes_256_wrapped），不再明文
     *  base64 存 prefs。旧明文形态首次读取后立即迁移包裹并覆盖。
     *  边界：同权限攻击者（root/已解锁设备读私有目录）仍可派生 KEK，
     *  这是 Keystore 不可用时的纵深，不是硬件保证。 */
    private static final String KEY_SW_AES_WRAPPED = "sw_aes_256_wrapped";

    private static SecretKey softwareKek(Context ctx) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update("mirror-sw-kek-v1|".getBytes("UTF-8"));
        md.update(ctx.getPackageName().getBytes("UTF-8"));
        try {
            String aid = android.provider.Settings.Secure.getString(
                    ctx.getContentResolver(), android.provider.Settings.Secure.ANDROID_ID);
            if (aid != null) md.update(aid.getBytes("UTF-8"));
        } catch (Throwable ignored) {}
        try {
            android.content.pm.PackageInfo pi = ctx.getPackageManager().getPackageInfo(
                    ctx.getPackageName(), android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES);
            if (pi.signingInfo != null) {
                android.content.pm.Signature[] sigs = pi.signingInfo.hasMultipleSigners()
                        ? pi.signingInfo.getApkContentsSigners()
                        : pi.signingInfo.getSigningCertificateHistory();
                if (sigs != null) for (android.content.pm.Signature sig : sigs) md.update(sig.toByteArray());
            }
        } catch (Throwable ignored) {}
        return new SecretKeySpec(md.digest(), "AES");
    }

    private static String wrapSoftwareKey(Context ctx, byte[] raw) throws Exception {
        byte[] iv = new byte[12];
        SW_GCM_RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, softwareKek(ctx), new GCMParameterSpec(128, iv));
        c.updateAAD("mirror-sw-key".getBytes("UTF-8"));
        byte[] ct = c.doFinal(raw);
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    private static byte[] unwrapSoftwareKey(Context ctx, String wrapped) throws Exception {
        int idx = wrapped.indexOf(':');
        if (idx < 0) return null;
        byte[] iv = Base64.decode(wrapped.substring(0, idx), Base64.NO_WRAP);
        byte[] ct = Base64.decode(wrapped.substring(idx + 1), Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, softwareKek(ctx), new GCMParameterSpec(128, iv));
        c.updateAAD("mirror-sw-key".getBytes("UTF-8"));
        byte[] raw = c.doFinal(ct);
        return raw != null && raw.length == 32 ? raw : null;
    }

    private static SecretKey softwareFallbackKey(Context ctx) throws Exception {
        SecretKey k = cachedSwKey;
        if (k != null) return k;
        if (ctx == null) throw new IllegalStateException("Context required for app-private AES key");
        synchronized (VAULT_LOCK) {
            if (cachedSwKey != null) return cachedSwKey;
            SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(PREF_SW_KEY_FILE, Context.MODE_PRIVATE);
            byte[] raw = null;
            String wrapped = sp.getString(KEY_SW_AES_WRAPPED, null);
            String b64 = sp.getString(KEY_SW_AES, null);
            boolean hasWrapped = wrapped != null && wrapped.length() > 0;
            boolean hasPlain = b64 != null && b64.length() > 0;
            if (hasWrapped) {
                try { raw = unwrapSoftwareKey(ctx, wrapped); } catch (Throwable unwrapErr) {
                    appendDiagLogEx(ctx, "ERR", "vault", "sw-key-unwrap", 0,
                            "软件回退密钥解包失败，已停用软件加密且绝不生成新钥覆盖: "
                                    + formatThrowableBrief(unwrapErr), false);
                    throw new IllegalStateException("sw_key_unwrap_failed", unwrapErr);
                }
                if (raw == null) {
                    // wrapped 存在但解包不出 32 字节钥：已有 enc:v2 数据
                    // 绑在这把钥上，生成新钥覆盖=永久孤儿化。抛错停用+
                    // 诊断，wrapped 原样保留待恢复（签名/ANDROID_ID 变
                    // 化或 prefs 损坏都走这里，绝不静默换钥）。
                    appendDiagLogEx(ctx, "ERR", "vault", "sw-key-unwrap", 0,
                            "软件回退密钥解包失败（wrapped 存在但无效），已停用软件加密且绝不生成新钥覆盖", false);
                    throw new IllegalStateException("sw_key_unwrap_failed");
                }
                if (hasPlain) {
                    // 残留明文清理：wrapped 已确认可解，明文键下次读取
                    // 即删（旧两步迁移中断/混合期残留），失败下轮再清。
                    try {
                        if (sp.edit().remove(KEY_SW_AES).commit()) {
                            appendDiagLogEx(ctx, "INFO", "vault", "sw-key-migrate", 0,
                                    "已清理残留明文软件密钥键（wrapped 为准）", false);
                        }
                    } catch (Throwable ignored) {}
                }
            }
            if (raw == null && hasPlain) {
                try {
                    byte[] dec = Base64.decode(b64, Base64.NO_WRAP);
                    if (dec != null && dec.length == 32) raw = dec;
                } catch (Throwable ignored) {}
                if (raw == null) {
                    // 明文存在但损坏：同样可能绑着 enc:v2 数据，绝不
                    // 生成新钥覆盖，抛错停用+诊断保留原样待恢复。
                    appendDiagLogEx(ctx, "ERR", "vault", "sw-key-unwrap", 0,
                            "软件回退密钥明文形态损坏，已停用软件加密且绝不生成新钥覆盖", false);
                    throw new IllegalStateException("sw_key_unwrap_failed");
                }
                // 旧明文迁移原子化：同一次 commit 写 wrapped + 删明文，
                // 中断只会留下旧明文或新 wrapped 之一，不留双份混合。
                try {
                    if (!sp.edit().putString(KEY_SW_AES_WRAPPED, wrapSoftwareKey(ctx, raw))
                            .remove(KEY_SW_AES).commit()) {
                        appendDiagLogEx(ctx, "WARN", "vault", "sw-key-migrate", 0,
                                "软件密钥包裹迁移 commit 失败，本轮仍用明文钥、下轮重试", false);
                    }
                } catch (Throwable migErr) {
                    appendDiagLogEx(ctx, "WARN", "vault", "sw-key-migrate", 0,
                            "软件密钥包裹迁移异常，本轮仍用明文钥、下轮重试: "
                                    + formatThrowableBrief(migErr), false);
                }
            }
            if (raw == null) {
                // 仅 wrapped 与明文都空（真首启/从未降级）才生成新钥。
                raw = new byte[32];
                SW_GCM_RNG.nextBytes(raw);
                // J-05: software key must survive an immediate process kill;
                // apply() could lose it and orphan every sw-encrypted value.
                if (!sp.edit().putString(KEY_SW_AES_WRAPPED, wrapSoftwareKey(ctx, raw))
                        .remove(KEY_SW_AES).commit()) {
                    throw new IllegalStateException("software fallback key commit failed");
                }
            }
            cachedSwKey = new SecretKeySpec(raw, "AES");
            return cachedSwKey;
        }
    }

    private static String encryptWithSoftwareKey(Context ctx, String plain, String prefix, String aad) throws Exception {
        byte[] iv = new byte[12];
        SW_GCM_RNG.nextBytes(iv);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, softwareFallbackKey(ctx), new GCMParameterSpec(128, iv));
        if (aad != null) c.updateAAD(aad.getBytes("UTF-8"));
        byte[] ct = c.doFinal(plain.getBytes("UTF-8"));
        return prefix + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    /** Keystore AES-GCM encrypt; format/prefix/AAD supplied by caller (unchanged on disk). */
    private static String encryptWithKeystoreKey(String plain, String prefix, String aad) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, vaultKey());
        if (aad != null) c.updateAAD(aad.getBytes("UTF-8"));
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(plain.getBytes("UTF-8"));
        return prefix + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    /** AES-GCM decrypt of "ivB64:ctB64" payload; key source/AAD supplied by caller. */
    private static String decryptGcmPayload(Context ctx, String payload, boolean isSw, String aad) throws Exception {
        int idx = payload.indexOf(':');
        if (idx < 0) return null;
        byte[] iv = Base64.decode(payload.substring(0, idx), Base64.NO_WRAP);
        byte[] ct = Base64.decode(payload.substring(idx + 1), Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        SecretKey key = isSw ? softwareFallbackKey(ctx) : vaultKey();
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
        if (aad != null) c.updateAAD(aad.getBytes("UTF-8"));
        return new String(c.doFinal(ct), "UTF-8");
    }

    public static String encryptPrefValue(Context ctx, String plain) {
        if (plain == null) return null;
        if (plain.length() == 0) return "";
        synchronized (VAULT_LOCK) {
            Exception lastKsErr = null;
            if (!shouldSkipKeystore()) {
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        String out = encryptWithKeystoreKey(plain, ENC_PREFIX, null);
                        if (vaultEncBrokenDiagLogged) {
                            vaultEncBrokenDiagLogged = false;
                            vaultKeystoreSkipUntilMs = 0L;
                            setVaultSoftwareFallbackPersisted(ctx, false);
                            if (ctx != null) {
                                appendDiagLogEx(ctx, "INFO", "vault", "pref-enc", 0, "Keystore 存储加密已恢复", false);
                            }
                        }
                        return out;
                    } catch (Exception e) {
                        lastKsErr = e;
                        invalidateVaultKeyCache();
                        if (attempt > 0) break;
                    }
                }
                vaultKeystoreSkipUntilMs = System.currentTimeMillis() + 2L * 60L * 1000L;
                if (ctx != null && !vaultEncBrokenDiagLogged) {
                    vaultEncBrokenDiagLogged = true;
                    setVaultSoftwareFallbackPersisted(ctx, true);
                    appendDiagLogEx(ctx, "WARN", "vault", "pref-enc", 0, "Keystore 异常，已自动切换至应用私有 AES-256-GCM 加密: " + formatThrowableBrief(lastKsErr), false);
                }
            }
            try {
                return encryptWithSoftwareKey(ctx, plain, ENC_SW_PREFIX, null);
            } catch (Exception swErr) {
                throw new IllegalStateException("Encrypted storage failed", swErr);
            }
        }
    }

    public static boolean isEncryptedPrefValue(String stored) {
        return stored != null && (stored.startsWith(ENC_PREFIX)
                || stored.startsWith(ENC_SW_PREFIX)
                || stored.startsWith(ENC_LARGE_PREFIX)
                || stored.startsWith(ENC_LARGE_SW_PREFIX));
    }

    /** 信封加密大 payload：正文软件 AES-GCM（不占 VAULT_LOCK），
     *  DEK 由 Keystore 钥包裹；Keystore 异常降级软件包裹钥（v3s）。
     *  格式 enc:v3:<wrapIv>:<wrapCt>:<iv>:<ct>（均为 Base64）。 */
    public static String encryptLargePrefValue(Context ctx, String plain) {
        if (plain == null) return null;
        if (plain.length() == 0) return "";
        try {
            byte[] dek = new byte[32];
            new SecureRandom().nextBytes(dek);
            byte[] iv = new byte[12];
            new SecureRandom().nextBytes(iv);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(dek, "AES"),
                    new GCMParameterSpec(128, iv));
            byte[] ct = c.doFinal(plain.getBytes("UTF-8"));
            String dekB64 = Base64.encodeToString(dek, Base64.NO_WRAP);
            String wrapped = null;
            String prefix = ENC_LARGE_PREFIX;
            if (!shouldSkipKeystore()) {
                synchronized (VAULT_LOCK) {
                    try {
                        wrapped = encryptWithKeystoreKey(dekB64, "", null);
                    } catch (Exception ksErr) {
                        invalidateVaultKeyCache();
                        wrapped = null;
                    }
                }
            }
            if (wrapped == null) {
                prefix = ENC_LARGE_SW_PREFIX;
                synchronized (VAULT_LOCK) {
                    wrapped = encryptWithSoftwareKey(ctx, dekB64, "", null);
                }
            }
            return prefix + wrapped + ":"
                    + Base64.encodeToString(iv, Base64.NO_WRAP) + ":"
                    + Base64.encodeToString(ct, Base64.NO_WRAP);
        } catch (Exception e) {
            throw new IllegalStateException("Encrypted storage failed", e);
        }
    }

    private static String decryptLargePrefValue(Context ctx, String stored, boolean isSw) {
        try {
            String body = stored.substring(isSw ? ENC_LARGE_SW_PREFIX.length()
                    : ENC_LARGE_PREFIX.length());
            String[] parts = body.split(":", -1);
            if (parts.length != 4) return null;
            String dekB64;
            synchronized (VAULT_LOCK) {
                dekB64 = decryptGcmPayload(ctx, parts[0] + ":" + parts[1], isSw, null);
            }
            if (dekB64 == null) return null;
            byte[] dek = Base64.decode(dekB64, Base64.NO_WRAP);
            byte[] iv = Base64.decode(parts[2], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[3], Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(dek, "AES"),
                    new GCMParameterSpec(128, iv));
            return new String(c.doFinal(ct), "UTF-8");
        } catch (Exception e) {
            if (ctx != null) {
                appendDiagLogEx(ctx, "ERR", "vault", "pref-dec", 0,
                        "存储解密失败: " + formatThrowableBrief(e), false);
            }
            return null;
        }
    }

    public static String decryptPrefValue(Context ctx, String stored) {
        if (stored == null) return null;
        if (stored.startsWith(ENC_LARGE_SW_PREFIX)) return decryptLargePrefValue(ctx, stored, true);
        if (stored.startsWith(ENC_LARGE_PREFIX)) return decryptLargePrefValue(ctx, stored, false);
        boolean isSw = stored.startsWith(ENC_SW_PREFIX);
        boolean isKs = !isSw && stored.startsWith(ENC_PREFIX);
        if (!isSw && !isKs) return stored;
        synchronized (VAULT_LOCK) {
            try {
                String body = stored.substring(isSw ? ENC_SW_PREFIX.length() : ENC_PREFIX.length());
                return decryptGcmPayload(ctx, body, isSw, null);
            } catch (Exception e) {
                if (ctx != null) {
                    appendDiagLogEx(ctx, "ERR", "vault", "pref-dec", 0, "存储解密失败: " + formatThrowableBrief(e), false);
                }
                return null;
            }
        }
    }

    /**
     * Decrypt a preference value and, when it was stored as legacy plaintext
     * (no enc:v1: / enc:v2: prefix), rewrite it encrypted in place (N-05 migration).
     * The plaintext is still returned so callers keep working even if the
     * rewrite fails.
     */
    public static String decryptAndMigratePref(Context ctx, SharedPreferences sp, String key, String raw) {
        if (raw == null) return null;
        String plain = decryptPrefValue(ctx, raw);
        if (plain != null && sp != null && key != null && raw.length() > 0
                && !isEncryptedPrefValue(raw)) {
            try {
                // P2 落盘前复核原值：并发新值不被旧明文迁移覆盖，强制同步 commit 落盘
                if (raw.equals(sp.getString(key, null))) {
                    sp.edit().putString(key, encryptPrefValue(ctx, plain)).commit();
                }
            } catch (Exception ignoredMig) {}
        } else if (plain != null && sp != null && key != null
                && raw.startsWith(ENC_SW_PREFIX) && !shouldSkipKeystore()) {
            // B8 读路径逐条升硬件：Keystore 形态回读校验后 commit 替换，
            // 失败保留软件形态原值不丢数据。
            try {
                String upgraded = encryptWithKeystoreKey(plain, ENC_PREFIX, null);
                String verify = decryptGcmPayload(ctx,
                        upgraded.substring(ENC_PREFIX.length()), false, null);
                // P2 落盘前复核原值：并发新值优先，跳过本次升级
                if (plain.equals(verify) && raw.equals(sp.getString(key, null))) {
                    sp.edit().putString(key, upgraded).commit();
                }
            } catch (Exception ignoredUp) {}
        }
        return plain;
    }

    private static final String STORE_NULL_SENTINEL = "\0__STORE_NULL__";
    private static final ConcurrentHashMap<String, String> STORE_MEM_CACHE =
            new ConcurrentHashMap<String, String>();

    /** J-32: a fresh login write (sessionAt newer than tombstone) clears it. */
    static void maybeClearCredTombstoneOnPut(Context ctx, String key, String value) {
        if (ctx == null || key == null || !key.startsWith("cred_") || value == null) return;
        long tombAt = credTombstoneAt(ctx, key);
        if (tombAt <= 0L) return;
        try {
            long sessionAt = new JSONObject(value).optLong("sessionAt", 0L);
            if (sessionAt > tombAt) clearCredTombstone(ctx, key);
        } catch (Exception ignored) {}
    }

    /* 全局流畅 P0：非鉴权 storePut 真异步合并落盘。旧实现与
       storePutSync 同体，每次测速/签到记录都在 JS 桥线程做
       Keystore 加密+全文件 commit+fsync。现内存缓存立即更新
       (storeGet 读得到最新值)，落盘在 PERSIST_EXEC 上 250ms
       窗口合并同键多次写、单次 edit commit 全部待写键。
       鉴权字段仍走 storePutSync 同步 commit，语义不变；
       sync/del/batch/CAS 写同键时先摘除待写项，防旧值覆盖。 */
    // The identity of each pending write is its ticket. A delete, CAS, login
    // or even another put of the same value invalidates the previous ticket.
    private static final class PendingWrite {
        final String value;
        PendingWrite(String value) { this.value = value; }
    }
    private static final java.util.LinkedHashMap<String, PendingWrite> STORE_PENDING =
            new java.util.LinkedHashMap<>();
    private static boolean storeDrainScheduled = false;
    private static void dropStorePendingLocked(String key) {
        if (key != null) STORE_PENDING.remove(key);
    }
    public static void flushStorePending() {
        final Context app = appCtxRef;
        final java.util.LinkedHashMap<String, PendingWrite> batch;
        synchronized (STORE_LOCK) {
            storeDrainScheduled = false;
            if (app == null || STORE_PENDING.isEmpty()) return;
            batch = new java.util.LinkedHashMap<>(STORE_PENDING);
        }
        // Do not make the JS bridge wait behind Keystore and the shared
        // cookie vault for every account. Only publish still-current tickets.
        try {
            java.util.HashMap<String, String> encoded = new java.util.HashMap<>();
            for (java.util.Map.Entry<String, PendingWrite> e : batch.entrySet()) {
                String value = e.getValue().value;
                encoded.put(e.getKey(), value == null ? null : encryptPrefValue(app, value));
            }
            boolean committed;
            synchronized (STORE_LOCK) {
                SharedPreferences.Editor ed = app.getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE).edit();
                boolean dirty = false;
                for (java.util.Map.Entry<String, PendingWrite> e : batch.entrySet()) {
                    if (STORE_PENDING.get(e.getKey()) != e.getValue()) continue;
                    ed.putString(e.getKey(), encoded.get(e.getKey()));
                    dirty = true;
                }
                if (!dirty) return;
                committed = ed.commit();
                if (committed) {
                    for (java.util.Map.Entry<String, PendingWrite> e : batch.entrySet()) {
                        if (STORE_PENDING.get(e.getKey()) == e.getValue()) STORE_PENDING.remove(e.getKey());
                    }
                }
            }
            if (!committed) appendDiagLogEx(app, "ERR", "vault", "storePutAsync", 0, "commit false", false);
        } catch (Exception e) {
            appendDiagLogEx(app, "ERR", "vault", "storePutAsync", 0, formatThrowableBrief(e), false);
        }
    }
    public static boolean storePut(Context ctx, String key, String value) {
        if (ctx == null || key == null) return false;
        appCtxRef = ctx.getApplicationContext();
        synchronized (STORE_LOCK) {
            STORE_MEM_CACHE.put(key, value == null ? STORE_NULL_SENTINEL : value);
            STORE_PENDING.put(key, new PendingWrite(value));
            maybeClearCredTombstoneOnPut(ctx, key, value);
            if (!storeDrainScheduled) {
                storeDrainScheduled = true;
                /* 全局卡顿修复:250ms 合并延迟用调度器,不在单线程落盘队列里睡,
                   免得 meta 同步回执排在睡眠后面冻 JS。 */
                try {
                    STORE_DRAIN_SCHED.schedule(new Runnable() {
                        @Override public void run() { enqueuePersist(new Runnable() {
                            @Override public void run() { flushStorePending(); }
                        }); }
                    }, 250L, TimeUnit.MILLISECONDS);
                } catch (Throwable ignoredSched) {
                    enqueuePersist(new Runnable() {
                        @Override public void run() { flushStorePending(); }
                    });
                }
            }
        }
        return true;
    }

    /** Synchronous-commit variant: apply() can lose the value if the
     *  process is killed right after (login-result stash). */
    public static boolean storePutSync(Context ctx, String key, String value) {
        if (ctx == null || key == null) return false;
        synchronized (STORE_LOCK) {
            dropStorePendingLocked(key);
            try {
                String enc = value == null ? null : encryptPrefValue(ctx, value);
                boolean ok = ctx.getApplicationContext().getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE)
                        .edit().putString(key, enc).commit();
                if (ok) { STORE_MEM_CACHE.put(key, value == null ? STORE_NULL_SENTINEL : value); maybeClearCredTombstoneOnPut(ctx, key, value); }
                return ok;
            } catch (Exception e) {
                appendDiagLogEx(ctx, "ERR", "vault", "storePutSync:" + key, 0, formatThrowableBrief(e), false);
                return false;
            }
        }
    }

    public static boolean storeDelSync(Context ctx, String key) {
        if (ctx == null || key == null) return false;
        synchronized (STORE_LOCK) {
            dropStorePendingLocked(key);
            try {
                boolean ok = ctx.getApplicationContext().getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE)
                        .edit().remove(key).commit();
                if (ok) {
                    STORE_MEM_CACHE.put(key, STORE_NULL_SENTINEL);
                    noteCredTombstoneIfCredKey(ctx, key);
                }
                return ok;
            } catch (Exception e) { return false; }
        }
    }

    public static String storeGet(Context ctx, String key) {
        if (ctx == null || key == null) return null;
        String cached = STORE_MEM_CACHE.get(key);
        if (cached != null) {
            return STORE_NULL_SENTINEL.equals(cached) ? null : cached;
        }
        synchronized (STORE_LOCK) {
            cached = STORE_MEM_CACHE.get(key);
            if (cached != null) {
                return STORE_NULL_SENTINEL.equals(cached) ? null : cached;
            }
            SharedPreferences storeSp = ctx.getApplicationContext()
                    .getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE);
            String raw = storeSp.getString(key, null);
            String plain = decryptAndMigratePref(ctx, storeSp, key, raw);
            STORE_MEM_CACHE.put(key, plain == null ? STORE_NULL_SENTINEL : plain);
            return plain;
        }
    }

    /* 流畅度：批量穿桥。keysJson = ["k1","k2"]，返回 {"k1":"v","k2":null}；
       一次 JNI + 一把锁取回全部凭据，代替冷渲染逐站 storeGet。 */
    // Shared foreground/background token-refresh lock registry, keyed by
    // refresh-endpoint origin + account. Entries expire so a crashed holder
    // cannot deadlock refresh forever.
    private static final class LockEntry {
        final String token;
        final long untilMs;
        LockEntry(String token, long untilMs) { this.token = token; this.untilMs = untilMs; }
    }

    private static final java.util.concurrent.ConcurrentHashMap<String, LockEntry> REFRESH_LOCKS =
            new java.util.concurrent.ConcurrentHashMap<String, LockEntry>();

    public static String acquireRefreshLockToken(String key, long ttlMs) {
        if (key == null || key.trim().length() == 0) return "";
        long now = System.currentTimeMillis();
        long until = now + Math.max(1000L, ttlMs);
        String tok = java.util.UUID.randomUUID().toString();
        LockEntry next = new LockEntry(tok, until);
        LockEntry cur = REFRESH_LOCKS.putIfAbsent(key, next);
        if (cur == null) return tok;
        if (cur.untilMs <= now && REFRESH_LOCKS.replace(key, cur, next)) return tok;
        return "";
    }

    public static boolean renewRefreshLockToken(String key, String token, long ttlMs) {
        if (key == null || key.trim().length() == 0 || token == null || token.length() == 0) return false;
        LockEntry cur = REFRESH_LOCKS.get(key);
        if (cur != null && token.equals(cur.token)) {
            long nextUntil = System.currentTimeMillis() + Math.max(5000L, Math.min(ttlMs, 60000L));
            return REFRESH_LOCKS.replace(key, cur, new LockEntry(token, nextUntil));
        }
        return false;
    }

    public static boolean releaseRefreshLockToken(String key, String token) {
        if (key == null || key.trim().length() == 0 || token == null || token.length() == 0) return false;
        LockEntry cur = REFRESH_LOCKS.get(key);
        if (cur != null && token.equals(cur.token)) {
            return REFRESH_LOCKS.remove(key, cur);
        }
        return false;
    }

    public static boolean acquireRefreshLock(String key, long ttlMs) {
        return acquireRefreshLockToken(key, ttlMs).length() > 0;
    }

    public static void releaseRefreshLock(String key) {
        // P1-5: 无持有者令牌不再无条件 remove，避免 TTL 超时后误删新持有者的锁；仅清理已过期条目
        if (key == null || key.trim().length() == 0) return;
        LockEntry cur = REFRESH_LOCKS.get(key);
        if (cur != null && cur.untilMs <= System.currentTimeMillis()) {
            REFRESH_LOCKS.remove(key, cur);
        }
    }

    public static boolean isRefreshLocked(String key) {
        if (key == null || key.trim().length() == 0) return false;
        LockEntry cur = REFRESH_LOCKS.get(key);
        return cur != null && cur.untilMs > System.currentTimeMillis();
    }

    // Shared foreground/background check-in mutex registry (tokenized, same pattern as REFRESH_LOCKS).
    private static final java.util.concurrent.ConcurrentHashMap<String, LockEntry> CHECKIN_LOCKS =
            new java.util.concurrent.ConcurrentHashMap<String, LockEntry>();

    public static String acquireCheckinLockToken(String key, long ttlMs) {
        if (key == null || key.trim().length() == 0) return "";
        long now = System.currentTimeMillis();
        long until = now + Math.max(1000L, ttlMs);
        String tok = java.util.UUID.randomUUID().toString();
        LockEntry next = new LockEntry(tok, until);
        LockEntry cur = CHECKIN_LOCKS.putIfAbsent(key, next);
        if (cur == null) return tok;
        if (cur.untilMs <= now && CHECKIN_LOCKS.replace(key, cur, next)) return tok;
        return "";
    }

    public static boolean renewCheckinLockToken(String key, String token, long ttlMs) {
        if (key == null || key.trim().length() == 0 || token == null || token.length() == 0) return false;
        LockEntry cur = CHECKIN_LOCKS.get(key);
        if (cur != null && token.equals(cur.token)) {
            long nextUntil = System.currentTimeMillis() + Math.max(5000L, Math.min(ttlMs, 180000L));
            return CHECKIN_LOCKS.replace(key, cur, new LockEntry(token, nextUntil));
        }
        return false;
    }

    public static boolean releaseCheckinLockToken(String key, String token) {
        if (key == null || key.trim().length() == 0 || token == null || token.length() == 0) return false;
        LockEntry cur = CHECKIN_LOCKS.get(key);
        if (cur != null && token.equals(cur.token)) {
            return CHECKIN_LOCKS.remove(key, cur);
        }
        return false;
    }

    private static volatile java.util.concurrent.ScheduledExecutorService LOCK_RENEW_EXEC = null;
    private static java.util.concurrent.ScheduledExecutorService getLockRenewExec() {
        java.util.concurrent.ScheduledExecutorService e = LOCK_RENEW_EXEC;
        if (e == null || e.isShutdown()) {
            synchronized (MirrorNativeKit.class) {
                e = LOCK_RENEW_EXEC;
                if (e == null || e.isShutdown()) {
                    e = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(new java.util.concurrent.ThreadFactory() {
                        @Override public Thread newThread(Runnable r) {
                            Thread t = new Thread(r, "jz-lock-renew");
                            t.setDaemon(true);
                            return t;
                        }
                    });
                    LOCK_RENEW_EXEC = e;
                }
            }
        }
        return e;
    }

    public static boolean acquireCheckinLock(String key, long ttlMs) {
        return acquireCheckinLockToken(key, ttlMs).length() > 0;
    }

    public static void releaseCheckinLock(String key) {
        if (key == null || key.trim().length() == 0) return;
        LockEntry cur = CHECKIN_LOCKS.get(key);
        if (cur != null && cur.untilMs <= System.currentTimeMillis()) {
            CHECKIN_LOCKS.remove(key, cur);
        }
    }

    public static boolean isCheckinLocked(String key) {
        if (key == null || key.trim().length() == 0) return false;
        LockEntry cur = CHECKIN_LOCKS.get(key);
        return cur != null && cur.untilMs > System.currentTimeMillis();
    }

    public static String storeGetBatch(Context ctx, String keysJson) {
        if (ctx == null || keysJson == null) return null;
        try {
            JSONArray keys = new JSONArray(keysJson);
            JSONObject out = new JSONObject();
            for (int i = 0; i < keys.length(); i++) {
                String k = keys.optString(i, null);
                if (k == null || k.length() == 0) continue;
                String v = storeGet(ctx, k);
                out.put(k, v == null ? JSONObject.NULL : v);
            }
            return out.toString();
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "vault", "storeGetBatch", 0, formatThrowableBrief(e), false);
            return null; // JS must fall back per-key, never cache {} as all-null
        }
    }

    /* 流畅度：批量写入。mapJson = {"k":"v"}，单次 SharedPreferences edit 提交。 */
    public static boolean storePutBatch(Context ctx, String mapJson) {
        if (ctx == null || mapJson == null) return false;
        synchronized (STORE_LOCK) {
            try {
                JSONObject map = new JSONObject(mapJson);
                SharedPreferences.Editor ed = ctx.getApplicationContext()
                        .getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE).edit();
                Iterator<String> it = map.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    dropStorePendingLocked(k);
                    Object v = map.opt(k);
                    String val = (v == null || v == JSONObject.NULL) ? null : String.valueOf(v);
                    ed.putString(k, val == null ? null : encryptPrefValue(ctx, val));
                    STORE_MEM_CACHE.put(k, val == null ? STORE_NULL_SENTINEL : val);
                }
                boolean okBatch = ed.commit();
                if (!okBatch) STORE_MEM_CACHE.clear();
                return okBatch;
            } catch (Exception e) {
                appendDiagLogEx(ctx, "ERR", "vault", "storePutBatch", 0, formatThrowableBrief(e), false);
                return false;
            }
        }
    }

    /** J-34: returns the commit receipt; a confirmed delete is never rolled
     *  back by a process kill. */
    public static boolean storeDel(Context ctx, String key) {
        if (ctx == null || key == null) return false;
        synchronized (STORE_LOCK) {
            dropStorePendingLocked(key);
            boolean ok = ctx.getApplicationContext().getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE)
                    .edit().remove(key).commit();
            if (ok) {
                STORE_MEM_CACHE.put(key, STORE_NULL_SENTINEL);
                noteCredTombstoneIfCredKey(ctx, key);
            }
            return ok;
        }
    }

    // J-32/W47: credential tombstones. Deleting a cred_* record leaves a
    // persisted tombstone (generation + time); late async CAS writes whose
    // expected generation is not newer than the tombstone are rejected, so
    // an in-flight background write cannot resurrect a logged-out token.
    private static final String KEY_CRED_TOMB_PREFIX = "cred_tomb|";
    static void noteCredTombstoneIfCredKey(Context ctx, String key) {
        if (ctx == null || key == null || !key.startsWith("cred_")) return;
        try {
            nativePrefs(ctx).edit()
                    .putLong(KEY_CRED_TOMB_PREFIX + key, System.currentTimeMillis())
                    .commit();
        } catch (Exception ignored) {}
    }
    static long credTombstoneAt(Context ctx, String key) {
        if (ctx == null || key == null) return 0L;
        try { return nativePrefs(ctx).getLong(KEY_CRED_TOMB_PREFIX + key, 0L); }
        catch (Exception e) { return 0L; }
    }
    static void clearCredTombstone(Context ctx, String key) {
        if (ctx == null || key == null || !key.startsWith("cred_")) return;
        try { nativePrefs(ctx).edit().remove(KEY_CRED_TOMB_PREFIX + key).commit(); }
        catch (Exception ignored) {}
    }

    private static boolean credValEq(Object a, Object b) {
        if (a == null || a == JSONObject.NULL) return b == null || b == JSONObject.NULL;
        if (b == null || b == JSONObject.NULL) return false;
        return String.valueOf(a).equals(String.valueOf(b));
    }

    /** CAS variant (P1-4): synchronous commit + monotonic credGen guard + deleted-cred protection.
     *  Returns the committed JSONObject snapshot (or null if skipped because cred was deleted / stale). */
    private static boolean isProtectedCredField(String k) {
        return "webRefresh".equals(k) || "webRefreshPending".equals(k)
                || "webRefreshPendingAt".equals(k) || "webRefreshPendingReason".equals(k)
                || "webRefreshQuarantined".equals(k) || "webRefreshManualRequired".equals(k)
                || "identityMismatchCount".equals(k) || "identityMismatchSince".equals(k)
                || "sub2RefreshFailCount".equals(k) || "sub2RefreshFailAt".equals(k)
                || "webToken".equals(k) || "webTokenExp".equals(k)
                || "webAccessToken".equals(k) || "webAccessExp".equals(k) || "webSid".equals(k)
                || "webNoRefresh".equals(k) || "webNoRefreshAt".equals(k)
                || "webNoRefreshOrigin".equals(k)
                || "sessionOk".equals(k) || "sessionAt".equals(k)
                // J-32: aligned with JS _AUTH_CRED_FIELDS (same list both sides)
                || "ckSubmittedAt".equals(k) || "ckSubmittedDay".equals(k)
                || "bgExpiredAlertUntil".equals(k)
                // INT: aligned with JS _AUTH_CRED_FIELDS additions
                || "identityQuarantine".equals(k)
                || "sub2NoRefresh".equals(k) || "sub2NoRefreshAt".equals(k)
                || "ckPrecheckUnknownBlockedAt".equals(k);
    }

    public static JSONObject patchStoreCredFieldsCas(Context ctx, String credKey, JSONObject updates,
                                                     String[] removals, JSONObject expected) {
        if (ctx == null || credKey == null || credKey.length() == 0) return null;
        if (expected == null) return null; // 无预期快照不得无条件覆盖
        synchronized (STORE_LOCK) {
            dropStorePendingLocked(credKey);
            try {
                String curRaw = storeGet(ctx, credKey);
                // P1-4: 凭据已被删除/清空时，绝不回落陈旧副本复活凭据
                if ((curRaw == null || curRaw.length() <= 2) && expected != null && expected.length() > 0) {
                    return null;
                }
                // J-32/W47: tombstone gate. After an explicit cred delete,
                // a late write carrying auth fields is rejected unless its
                // expected snapshot is a fresh login newer than the tombstone
                // (sessionAt after tombstone time).
                long tombAt = credTombstoneAt(ctx, credKey);
                if (tombAt > 0L && (curRaw == null || curRaw.length() <= 2)) {
                    boolean freshLogin = expected != null
                            && expected.optLong("sessionAt", 0L) > tombAt;
                    if (!freshLogin && updates != null) {
                        Iterator<String> tIt = updates.keys();
                        while (tIt.hasNext()) {
                            if (isProtectedCredField(tIt.next())) return null;
                        }
                    }
                }
                JSONObject cur = (curRaw != null && curRaw.length() > 2) ? new JSONObject(curRaw) : new JSONObject();
                long curGen = cur.optLong("credGen", 0L);
                long expGen = expected != null ? expected.optLong("credGen", 0L) : curGen;
                boolean staleGen = expected != null && curGen > expGen;
                boolean newerFgSession = expected != null
                        && (cur.optLong("sessionAt", 0L) > expected.optLong("sessionAt", 0L) || staleGen);
                boolean dirty = false;
                boolean skippedToken = false;
                if (updates != null) {
                    Iterator<String> it = updates.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if ("credGen".equals(k)) continue;
                        if (newerFgSession && isProtectedCredField(k)) { skippedToken = true; continue; }
                        Object newVal = updates.get(k);
                        Object curVal = cur.has(k) ? cur.opt(k) : null;
                        if (expected != null) {
                            Object expVal = expected.has(k) ? expected.opt(k) : null;
                            if (!credValEq(curVal, expVal) && !credValEq(curVal, newVal)) { skippedToken = true; continue; }
                        }
                        if (!credValEq(curVal, newVal)) {
                            cur.put(k, newVal);
                            dirty = true;
                        }
                    }
                }
                if (removals != null) {
                    for (String rk : removals) {
                        if (rk == null || "credGen".equals(rk)) continue;
                        if (newerFgSession && isProtectedCredField(rk)) { skippedToken = true; continue; }
                        if (expected != null) {
                            Object curVal = cur.has(rk) ? cur.opt(rk) : null;
                            Object expVal = expected.has(rk) ? expected.opt(rk) : null;
                            if (!credValEq(curVal, expVal)) { skippedToken = true; continue; }
                        }
                        if (cur.has(rk)) {
                            cur.remove(rk);
                            dirty = true;
                        }
                    }
                }
                if (dirty) {
                    cur.put("credGen", Math.max(curGen, expGen) + 1L);
                    if (!storePutSync(ctx, credKey, cur.toString())) return null;
                }
                // token 字段被 CAS 跳过时不得把 expected 推进到 cur，否则整轮末旧令牌洗白覆盖新令牌
                if (skippedToken) return null;
                return cur;
            } catch (Exception ignored) {
                return null;
            }
        }
    }

    /** J-32: non-CAS convenience write also returns a receipt (true only
     *  when the CAS commit landed); callers must not assume success. */
    public static boolean patchStoreCredFields(Context ctx, String credKey, JSONObject updates, String[] removals) {
        if (ctx == null || credKey == null || credKey.length() == 0) return false;
        try {
            String curRaw = storeGet(ctx, credKey);
            JSONObject expected = (curRaw != null && curRaw.length() > 2) ? new JSONObject(curRaw) : new JSONObject();
            return patchStoreCredFieldsCas(ctx, credKey, updates, removals, expected) != null;
        } catch (Exception ignored) { return false; }
    }

    public static boolean vaultWrite(Context ctx, String key, String plain) {
        if (ctx == null || key == null || plain == null) return false;
        synchronized (VAULT_LOCK) {
            String aad = "vault:" + key;
            // B8: pw: 不再固定软件钥，全部 Keystore 优先、失败才软件兜底
            if (!shouldSkipKeystore()) {
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        String stored = encryptWithKeystoreKey(plain, "v2:", aad);
                        boolean okCommit = ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                                .edit().putString(key, stored).commit();
                        if (!okCommit) throw new IllegalStateException("vault commit failed");
                        if (vaultEncBrokenDiagLogged) {
                            vaultEncBrokenDiagLogged = false;
                            vaultKeystoreSkipUntilMs = 0L;
                            setVaultSoftwareFallbackPersisted(ctx, false);
                        }
                        return true;
                    } catch (Exception e) {
                        invalidateVaultKeyCache();
                        if (attempt > 0) {
                            vaultKeystoreSkipUntilMs = System.currentTimeMillis() + 2L * 60L * 1000L;
                            vaultEncBrokenDiagLogged = true;
                            setVaultSoftwareFallbackPersisted(ctx, true);
                            appendDiagLogEx(ctx, "WARN", "vault", key, 0, "Keystore 写入异常，降级应用私有 AES-GCM: " + formatThrowableBrief(e), false);
                        }
                    }
                }
            }
            try {
                String stored = encryptWithSoftwareKey(ctx, plain, "v2sw:", aad);
                return ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                        .edit().putString(key, stored).commit();
            } catch (Exception swErr) {
                appendDiagLogEx(ctx, "ERR", "vault", key, 0, "加密存储写入失败: " + formatThrowableBrief(swErr), false);
                return false;
            }
        }
    }

    public static String vaultRead(Context ctx, String key) {
        if (ctx == null || key == null) return null;
        synchronized (VAULT_LOCK) {
            try {
                String stored = ctx.getApplicationContext()
                        .getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                        .getString(key, null);
                if (stored == null) return null;
                boolean isSw = stored.startsWith("v2sw:");
                boolean hasAad = isSw || stored.startsWith("v2:");
                String payload = isSw ? stored.substring(5) : (stored.startsWith("v2:") ? stored.substring(3) : stored);
                String plain = decryptGcmPayload(ctx, payload, isSw, hasAad ? ("vault:" + key) : null);
                if (plain != null && isSw && !shouldSkipKeystore()) {
                    // B8 读路径升硬件（含 pw:），校验后 commit，失败保留原值
                    try {
                        String aad = "vault:" + key;
                        String upgraded = encryptWithKeystoreKey(plain, "v2:", aad);
                        String verify = decryptGcmPayload(ctx, upgraded.substring(3), false, aad);
                        if (plain.equals(verify)) {
                            ctx.getApplicationContext()
                                    .getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                                    .edit().putString(key, upgraded).commit();
                        }
                    } catch (Exception ignoredUp) {}
                }
                return plain;
            } catch (Exception e) {
                cachedVaultKey = null;
                appendDiagLogEx(ctx, "ERR", "vault", key, 0, "加密存储解密失败: " + formatThrowableBrief(e), false);
                return null;
            }
        }
    }

    /** J-34: commit + receipt. */
    public static boolean vaultRemove(Context ctx, String key) {
        if (ctx == null || key == null) return false;
        synchronized (VAULT_LOCK) {
            return ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                    .edit().remove(key).commit();
        }
    }

    public static String encryptWithPassword(String plaintext, String password) throws Exception {
        if (password == null || password.length() == 0) {
            throw new IllegalArgumentException("加密口令不能为空");
        }
        if (!RustCoreBridge.isAvailable()) {
            throw new Exception("Rust 核心库未加载，无法执行备份加密");
        }
        return RustCoreBridge.encryptBackup(plaintext == null ? "" : plaintext, password);
    }

    public static String decryptWithPassword(String envelopeJson, String password) throws Exception {
        if (!RustCoreBridge.isAvailable()) {
            throw new Exception("Rust 核心库未加载，无法执行备份解密");
        }
        return RustCoreBridge.decryptBackup(envelopeJson == null ? "" : envelopeJson, password == null ? "" : password);
    }

    private static volatile String proxyMapCache = null;

    /** J-35: true receipt. Persisted synchronously with commit() on the
     *  caller thread (proxy map is small); the in-memory cache is only
     *  updated after a confirmed commit, so a failed write never reports
     *  success and never diverges cache vs disk. */
    public static boolean setProxyMapJson(final Context ctx, String json) {
        if (ctx == null) return false;
        final String plain = json == null ? "{}" : json;
        try {
            boolean ok = nativePrefs(ctx).edit()
                    .putString(KEY_PROXY_MAP, encryptPrefValue(ctx, plain))
                    .commit();
            if (ok) proxyMapCache = plain;
            else appendDiagLogEx(ctx, "WARN", "vault", "proxy-map-commit", 0,
                    "代理表 commit 失败，未生效", false);
            return ok;
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "vault", "proxy-map-enc", 0,
                    "代理表加密失败，已拒绝明文落盘: " + formatThrowableBrief(e), false);
            return false;
        }
    }

    public static String getBgStationsMetaJson(Context ctx) {
        if (ctx == null) return "[]";
        try {
            return readMetaPrefDecrypted(ctx, nativePrefs(ctx), KEY_BG_META, "[]");
        } catch (Exception ignored) {
            return "[]";
        }
    }

    public static String getProxyMapJson(Context ctx) {
        String cached = proxyMapCache;
        if (cached != null) return cached;
        SharedPreferences sp = nativePrefs(ctx);
        String raw = sp.getString(KEY_PROXY_MAP, "{}");
        String dec = decryptAndMigratePref(ctx, sp, KEY_PROXY_MAP, raw);
        if (dec == null || dec.length() == 0) {
            if (raw != null && raw.length() > 2) {
                appendDiagLogEx(ctx, "ERR", "vault", "proxy-map-dec", 0,
                        "代理表解密失败，代理配置已失效，请在设置中重新保存代理", false);
            }
            return "{}";
        }
        proxyMapCache = dec;
        return dec;
    }

    /** Q P0: readback must prove disk state, never memory cache.
     *  Reads shared_prefs/relay_native_v4.xml directly (commit() writes
     *  it synchronously before returning). Returns null when the file
     *  exists but cannot be read/parsed for this key shape, "" marker
     *  handled by callers as unconfirmed (never default success). */
    private static String readNativePrefsDiskXml(Context ctx) {
        try {
            java.io.File f = new java.io.File(
                    ctx.getApplicationContext().getFilesDir().getParentFile(),
                    "shared_prefs/" + PREF_NATIVE + ".xml");
            if (!f.isFile()) return "";
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            try {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                return new String(bos.toByteArray(), "UTF-8");
            } finally { try { in.close(); } catch (Exception ignored) {} }
        } catch (Exception e) {
            return null;
        }
    }

    private static String xmlUnescape(String v) {
        return v.replace("&lt;", "<").replace("&gt;", ">")
                .replace("&quot;", "\"").replace("&apos;", "'")
                .replace("&amp;", "&");
    }

    /** Disk-only proxy map (bypasses proxyMapCache and SP memory map).
     *  A genuine empty table is "{}" (no file / key never written).
     *  Decrypt failure / unreadable file returns a distinguishable
     *  ok:false failure marker — never "" — so JS readback cannot
     *  confuse decrypt failure with an empty table and judge a
     *  want={} write landed; failure defaults to unconfirmed. */
    public static String getProxyMapJsonFromDisk(Context ctx) {
        if (ctx == null)
            return "{\"ok\":false,\"state\":\"failed\",\"error\":\"proxy_disk_read_failed\"}";
        String xml = readNativePrefsDiskXml(ctx);
        if (xml == null)
            return "{\"ok\":false,\"state\":\"failed\",\"error\":\"proxy_disk_read_failed\"}";
        if (xml.length() == 0) return "{}";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                "<string name=\"" + KEY_PROXY_MAP + "\">([\\s\\S]*?)</string>").matcher(xml);
        if (!m.find()) return "{}";
        String dec = decryptPrefValue(ctx, xmlUnescape(m.group(1)));
        if (dec == null || dec.length() == 0)
            return "{\"ok\":false,\"state\":\"failed\",\"error\":\"proxy_disk_decrypt_failed\"}";
        return dec;
    }

    /** J-34: commit + receipt; J-43 acctKey shape validated. */
    static void syncBgAcctLsFromCred(Context ctx, String origin, String acctKey, JSONObject credObj) {
        if (ctx == null || origin == null || !isValidAcctKey(acctKey) || credObj == null) return;
        String normOrigin = originOfUrl(origin);
        if (normOrigin.length() == 0) return;
        String wt = credObj.optString("webToken", "");
        String wr = credObj.optString("webRefresh", "");
        String wa = credObj.optString("webAccessToken", "");
        String wu = credObj.optString("webUserRaw", "");
        if (wt.length() == 0 && wr.length() == 0 && wa.length() == 0 && wu.length() == 0) return;
        try {
            JSONObject snap = new JSONObject();
            String prev = getAcctLs(ctx, normOrigin, acctKey);
            if (prev != null && prev.length() > 2) { try { snap = new JSONObject(prev); } catch (Exception ignoredP) {} }
            if (wt.length() > 0) { snap.put("auth_token", wt); snap.put("token", wt); }
            if (wa.length() > 0) snap.put("access_token", wa);
            else if (wt.length() > 0) snap.put("access_token", wt);
            if (wr.length() > 0) snap.put("refresh_token", wr);
            if (wu.length() > 0) { snap.put("auth_user", wu); snap.put("user", wu); }
            saveAcctLs(ctx, normOrigin, acctKey, snap.toString());
        } catch (Throwable ignoredLsSync) {}
    }

    public static boolean saveAcctLs(Context ctx, String origin, String acctKey, String pairsJson) {
        if (ctx == null || origin == null || !isValidAcctKey(acctKey) || pairsJson == null) return false;
        String normOrigin = originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        try {
            return nativePrefs(ctx).edit()
                    .putString("ls|" + normOrigin + "|" + acctKey, encryptPrefValue(ctx, pairsJson))
                    .commit();
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "vault", "saveAcctLs", 0, formatThrowableBrief(e), false);
            return false;
        }
    }

    public static String getAcctLs(Context ctx, String origin, String acctKey) {
        if (ctx == null || origin == null || !isValidAcctKey(acctKey)) return "";
        String normOrigin = originOfUrl(origin);
        if (normOrigin.length() == 0) normOrigin = origin;
        SharedPreferences sp = nativePrefs(ctx);
        String matchedKey = "ls|" + normOrigin + "|" + acctKey;
        String raw = sp.getString(matchedKey, null);
        if (raw == null && !normOrigin.equals(origin)) {
            matchedKey = "ls|" + origin + "|" + acctKey;
            raw = sp.getString(matchedKey, null);
        }
        String dec = decryptAndMigratePref(ctx, sp, matchedKey, raw);
        return dec == null ? "" : dec;
    }

    public static boolean clearAcctLs(Context ctx, String origin, String acctKey) {
        if (ctx == null || origin == null || !isValidAcctKey(acctKey)) return false;
        String normOrigin = originOfUrl(origin);
        SharedPreferences.Editor ed = nativePrefs(ctx).edit().remove("ls|" + origin + "|" + acctKey);
        if (normOrigin.length() > 0 && !normOrigin.equals(origin)) {
            ed.remove("ls|" + normOrigin + "|" + acctKey);
        }
        return ed.commit();
    }

    public static String formatThrowableBrief(Throwable t) {
        if (t == null) return "unknown throwable";
        StringBuilder sb = new StringBuilder();
        sb.append(t.getClass().getSimpleName());
        if (t.getMessage() != null && t.getMessage().length() > 0) {
            sb.append(": ").append(t.getMessage());
        }
        StackTraceElement[] st = t.getStackTrace();
        if (st != null && st.length > 0) {
            int added = 0;
            for (StackTraceElement el : st) {
                if (el != null && el.getClassName() != null && el.getClassName().startsWith("com.adcc.relaypreview.")) {
                    sb.append(added == 0 ? " @ " : " <- ")
                      .append(el.getClassName().replace("com.adcc.relaypreview.", ""))
                      .append(".").append(el.getMethodName())
                      .append(":").append(el.getLineNumber());
                    if (++added >= 3) break;
                }
            }
            if (added == 0 && st[0] != null) {
                sb.append(" @ ").append(st[0].getClassName()).append(".").append(st[0].getMethodName()).append(":").append(st[0].getLineNumber());
            }
        }
        Throwable cause = t.getCause();
        if (cause != null && cause != t) {
            sb.append(" | cause=").append(cause.getClass().getSimpleName());
            if (cause.getMessage() != null && cause.getMessage().length() > 0) {
                sb.append(": ").append(cause.getMessage());
            }
        }
        return sb.toString();
    }

    public static void installCrashHandler(final Context ctx) {
        if (ctx == null) return;
        synchronized (CRASH_LOCK) {
            if (crashHandlerInstalled) return;
            crashHandlerInstalled = true;
            final Context appCtx = ctx.getApplicationContext();
            final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
            Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
                @Override
                public void uncaughtException(Thread thread, Throwable ex) {
                    try {
                        String tName = thread != null ? thread.getName() : "unknown";
                        appendDiagLogEx(appCtx, "CRASH", "app-crash", "thread:" + tName, 0, formatThrowableBrief(ex), true);
                    } catch (Throwable ignored) {}
                    if (prev != null) {
                        prev.uncaughtException(thread, ex);
                    }
                }
            });
        }
    }

    public static String getAppVersionName(Context ctx) {
        if (ctx != null) {
            try {
                android.content.pm.PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
                if (pi != null && pi.versionName != null && pi.versionName.trim().length() > 0) {
                    return pi.versionName.trim();
                }
            } catch (Throwable ignored) {}
        }
        return "4.2.2";
    }

    public static String getDeviceDiagInfoJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            o.put("versionName", "4.2.2");
            o.put("versionCode", 4202);
            o.put("apiLevel", 4202);
            o.put("sdkInt", Build.VERSION.SDK_INT);
            o.put("release", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
            o.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
            o.put("model", Build.MODEL == null ? "" : Build.MODEL);
            try {
                JSONObject rInfo = new JSONObject(RustCoreBridge.engineInfoJson());
                o.put("rustEngine", rInfo.optString("engine", "java-fallback"));
                o.put("rustPhase", rInfo.optInt("phase", 0));
                o.put("rustArch", rInfo.optString("arch", ""));
                o.put("rustTls", rInfo.optString("tls", ""));
                org.json.JSONArray rMods = rInfo.optJSONArray("modules");
                o.put("rustModules", rMods != null ? rMods.length() : 0);
            } catch (Throwable ignoredRustInfo) {}
            if (ctx != null) {
                try {
                    android.content.pm.PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
                    if (pi != null) {
                        if (pi.versionName != null) o.put("versionName", pi.versionName);
                        o.put("versionCode", pi.versionCode);
                    }
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        return o.toString();
    }

    public static String stripUrlSensitive(String url) {
        if (url == null || url.length() == 0) return "";
        String s = url.trim();
        if (!isHttpOrHttpsUrl(s)) return redact(s);
        try {
            Uri u = Uri.parse(s);
            String orig = originOfUrl(s);
            String path = u.getPath() == null ? "" : u.getPath();
            return orig + path;
        } catch (Exception e) {
            return redact(s);
        }
    }

    public static String redact(String s) {
        if (s == null || s.length() == 0) return "";
        String r = s;
        r = r.replaceAll("(https?://)[^/@\\s]+@", "$1***@");
        r = r.replaceAll("(?i)([?&](?:code|token|access_token|refresh_token|key|api_key|apikey|secret|session|state|pass|password|auth|sig)=)[^&#\\s]+", "$1***");
        r = r.replaceAll("(?:sk|pk|rk)-[A-Za-z0-9_\\-]{6,}", "sk-***");
        r = r.replaceAll("\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}", "gh_***");
        r = r.replaceAll("\\bAIza[0-9A-Za-z_\\-]{20,}", "AIza***");
        r = r.replaceAll("(?i)Bearer\\s+[A-Za-z0-9._\\-]{8,}", "Bearer ***");
        r = r.replaceAll("(?i)Basic\\s+[A-Za-z0-9+/=]{6,}", "Basic ***");
        r = r.replaceAll("(?i)Authorization\\s*[:=]\\s*token\\s+[A-Za-z0-9._\\-]{6,}", "Authorization: token ***");
        r = r.replaceAll("eyJ[A-Za-z0-9_\\-]{8,}\\.[A-Za-z0-9_\\-]{8,}(\\.[A-Za-z0-9_\\-]{6,})?", "jwt.***");
        r = r.replaceAll("(?i)\"(password|passwd|secret|access_token|accessToken|refresh_token|refreshToken|auth_token|api_key|apiKey|apikey|webToken|webRefresh|webAccessToken|webSid|token|session|cookie|authorization)\"\\s*:\\s*\"[^\"]{3,}\"", "\"$1\":\"***\"");
        r = r.replaceAll("(?i)\\b(cookie|set-cookie)\\s*[:=]\\s*[^\\r\\n\"'}]{4,}", "$1=***");
        r = r.replaceAll("(?i)\\b(authorization|proxy-authorization|x-api-key|x-goog-api-key|api-key|private-token|x-csrf-token|password|passwd|secret|access_token|refresh_token|webToken|webRefresh|token)\\s*[:=]\\s*[^,;\\s\"'}]{4,}", "$1=***");
        // N-09: never persist long opaque tokens / hex blobs (session ids,
        // keys, signatures) even when they appear without a known label.
        r = r.replaceAll("\\b[A-Za-z0-9_\\-]{40,}\\b", "***");
        r = r.replaceAll("\\b[0-9a-fA-F]{32,}\\b", "***");
        if (r.length() > 240) r = r.substring(0, 240) + "...";
        return r;
    }

    private static String inferDiagLevel(String cat, int status) {
        String c = cat == null ? "" : cat.toLowerCase(Locale.US);
        if (c.contains("crash")) return "CRASH";
        if (c.equals("js-err") || c.equals("js-console") || c.equals("promise-err")
                || c.equals("vault") || c.equals("storage-err") || c.equals("bridge-err")
                || c.equals("webview-err") || c.equals("bg-job") || c.equals("widget")
                || c.equals("login-ssl") || c.equals("http-err")) return "ERR";
        if (status >= 500) return "ERR";
        if (status >= 400 || c.contains("err") || c.contains("timeout") || c.contains("trunc")
                || c.equals("relogin") || c.equals("cross-acct") || c.equals("bg-ck") || c.equals("bg-ref")) return "WARN";
        return "INFO";
    }

    public static void appendDiagLog(Context ctx, String cat, String target, int status, String msg) {
        appendDiagLogEx(ctx, inferDiagLevel(cat, status), cat, target, status, msg, false);
    }

    /**
     * v4.0.67: diag appends go through a bounded single-thread queue.
     * The worker does decrypt-append-trim-encrypt-write once per item,
     * replacing the R-07 compare-and-retry loop that redid the whole
     * cycle up to 8 times under concurrency (a jank storm during batch
     * failures). DIAG_LOCK now only serializes the worker's
     * read-modify-write against the synchronous crash path and readers.
     * Lock order: appendDiagLogEx (async) takes no lock on the caller
     * thread, so VAULT/STORE/META holders can log safely; the worker
     * takes DIAG_LOCK then VAULT_LOCK (encrypt), and no path takes
     * VAULT_LOCK then DIAG_LOCK except the sync crash path, whose
     * callers hold no vault lock.
     */
    private static final ThreadLocal<Boolean> DIAG_APPENDING = new ThreadLocal<Boolean>();
    private static final ThreadPoolExecutor DIAG_EXEC = new ThreadPoolExecutor(
            1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<Runnable>(256),
            new ThreadFactory() {
                @Override public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "mirror-diag");
                    t.setDaemon(true);
                    return t;
                }
            },
            new ThreadPoolExecutor.DiscardOldestPolicy());

    private static void enqueueDiag(Runnable task) {
        if (task == null) return;
        try {
            DIAG_EXEC.execute(task);
        } catch (Throwable ignored) {}
    }

    private static JSONObject buildDiagItem(String lvl, String cat, String target,
                                            int status, String msg) throws Exception {
        String normLvl = (lvl == null || lvl.trim().length() == 0)
                ? inferDiagLevel(cat, status) : lvl.trim().toUpperCase(Locale.US);
        JSONObject item = new JSONObject();
        item.put("ts", System.currentTimeMillis());
        item.put("lvl", normLvl);
        item.put("cat", cat == null ? "net" : cat);
        String safeTarget = target == null ? ""
                : (isHttpOrHttpsUrl(target) ? stripUrlSensitive(target) : redact(target));
        item.put("target", safeTarget);
        item.put("status", status);
        item.put("msg", redact(msg == null ? "" : msg));
        return item;
    }

    /** Worker/sync shared write: one decrypt-append-trim-encrypt cycle. */
    private static void writeDiagItemNow(Context ctx, JSONObject item, boolean syncCommit) {
        if (Boolean.TRUE.equals(DIAG_APPENDING.get())) return;
        DIAG_APPENDING.set(Boolean.TRUE);
        try {
            SharedPreferences sp = nativePrefs(ctx);
            synchronized (DIAG_LOCK) {
                String rawDiag = sp.getString(KEY_DIAG_LOGS, "[]");
                JSONArray arr;
                try {
                    String decDiag = decryptPrefValue(ctx, rawDiag);
                    arr = new JSONArray((decDiag != null && decDiag.trim().startsWith("["))
                            ? decDiag : "[]");
                } catch (Exception e) {
                    arr = new JSONArray();
                }
                arr.put(item);
                JSONArray trimmed = new JSONArray();
                int startIdx = Math.max(0, arr.length() - DIAG_MAX_ENTRIES);
                for (int i = startIdx; i < arr.length(); i++) {
                    trimmed.put(arr.get(i));
                }
                final String diagStoreVal;
                try {
                    diagStoreVal = encryptPrefValue(ctx, trimmed.toString());
                } catch (Exception encDiagEx) {
                    // Never downgrade encrypted diagnostic logs to plaintext on disk.
                    return;
                }
                SharedPreferences.Editor ed = sp.edit().putString(KEY_DIAG_LOGS, diagStoreVal);
                if (syncCommit) ed.commit();
                else ed.apply();
            }
        } catch (Exception ignored) {
        } finally {
            DIAG_APPENDING.remove();
        }
    }

    public static void appendDiagLogEx(final Context ctx, final String lvl, final String cat,
                                       final String target, final int status, final String msg,
                                       final boolean syncCommit) {
        if (ctx == null) return;
        if (Boolean.TRUE.equals(DIAG_APPENDING.get())) return;
        if (syncCommit) {
            // Crash path: synchronous durable write, semantics unchanged.
            try { writeDiagItemNow(ctx, buildDiagItem(lvl, cat, target, status, msg), true); }
            catch (Exception ignored) {}
            return;
        }
        enqueueDiag(new Runnable() {
            @Override public void run() {
                try { writeDiagItemNow(ctx, buildDiagItem(lvl, cat, target, status, msg), false); }
                catch (Exception ignored) {}
            }
        });
    }

    public static String getDiagLogsJson(Context ctx) {
        try {
            // Flush queued appends (bounded wait) so the viewer sees the
            // latest entries, then read under the same lock as the worker.
            final CountDownLatch flushed = new CountDownLatch(1);
            enqueueDiag(new Runnable() {
                @Override public void run() { flushed.countDown(); }
            });
            try { flushed.await(2, TimeUnit.SECONDS); } catch (Exception ignored) {}
            SharedPreferences sp = nativePrefs(ctx);
            final String raw;
            synchronized (DIAG_LOCK) {
                raw = sp.getString(KEY_DIAG_LOGS, "[]");
            }
            String dec = decryptAndMigratePref(ctx, sp, KEY_DIAG_LOGS, raw);
            return (dec != null && dec.trim().startsWith("[")) ? dec : "[]";
        } catch (Exception e) {
            return "[]";
        }
    }

    public static void clearDiagLogs(final Context ctx) {
        // Queued in order so earlier appends cannot resurrect after clear.
        enqueueDiag(new Runnable() {
            @Override public void run() {
                synchronized (DIAG_LOCK) {
                    nativePrefs(ctx).edit().putString(KEY_DIAG_LOGS, "[]").apply();
                }
            }
        });
    }

    public static String getLockMode(Context ctx) {
        return nativePrefs(ctx).getString(KEY_LOCK_MODE, "off");
    }

    public static boolean setLockMode(Context ctx, String mode) {
        if (ctx == null) return false;
        String m = ("sensitive".equals(mode) || "launch".equals(mode)) ? mode : "off";
        return nativePrefs(ctx).edit().putString(KEY_LOCK_MODE, m).commit();
    }

    public static String getThemeMode(Context ctx) {
        if (ctx == null) return "auto";
        String m = nativePrefs(ctx).getString(KEY_THEME_MODE, "auto");
        return ("light".equals(m) || "dark".equals(m)) ? m : "auto";
    }

    public static boolean setThemeMode(Context ctx, String mode) {
        if (ctx == null) return false;
        String m = ("light".equals(mode) || "dark".equals(mode)) ? mode : "auto";
        return nativePrefs(ctx).edit().putString(KEY_THEME_MODE, m).commit();
    }

    private static String webDavTargetIdentity(String url, String user) {
        String orig = "";
        try {
            orig = originOfUrl(normalizeHttpUrl(url == null ? "" : url.trim()));
        } catch (Exception e) {
            orig = "";
        }
        String u = user == null ? "" : user.trim();
        return orig + "|" + u;
    }

    private static String readBoundWebDavPassword(Context ctx, JSONObject cfg, String url, String user) {
        String p = vaultRead(ctx, "sys:webdav_pass");
        if (p == null || p.length() == 0) return "";
        String wantTarget = webDavTargetIdentity(url, user);
        if (wantTarget.startsWith("|")) return "";
        String bound = cfg != null ? cfg.optString("passBoundTarget", "") : "";
        if (bound.length() == 0 && cfg != null) {
            String savedUrl = cfg.optString("url", "");
            if (savedUrl.length() > 0) {
                bound = webDavTargetIdentity(savedUrl, cfg.optString("user", ""));
            }
        }
        return bound.length() > 0 && bound.equals(wantTarget) ? p : "";
    }

    static final Object WEBDAV_CFG_LOCK = new Object();

    private static void restoreVaultSlotBestEffort(Context ctx, String key, String prevVal) {
        try {
            if (prevVal != null && prevVal.length() > 0) vaultWrite(ctx, key, prevVal);
            else vaultRemove(ctx, key);
        } catch (Throwable ignoredRb) {}
    }

    /**
     * JZ-03: Transactional WebDAV config + Vault password update under WEBDAV_CFG_LOCK.
     * Verifies every Vault & SharedPreferences commit receipt and readback; rolls back
     * on any partial failure so target and password can never split-brain.
     */
    public static boolean saveWebDavConfig(Context ctx, String url, String user, String pass,
                                           String remoteFile, boolean autoDaily,
                                           String encPass, boolean clearEncPass) {
        if (ctx == null) return false;
        synchronized (WEBDAV_CFG_LOCK) {
            String prevCfgRaw = "{}";
            String prevPass = "";
            String prevEnc = "";
            boolean passTouched = false;
            boolean encTouched = false;
            try {
                String cleanUrl = url == null ? "" : url.trim();
                if (cleanUrl.length() > 0 && !cleanUrl.contains("://")) cleanUrl = "https://" + cleanUrl;
                String cleanUser = user == null ? "" : user.trim();
                String cleanFile = (remoteFile == null || remoteFile.trim().length() == 0)
                        ? "jingzhan-backup.json" : remoteFile.trim();

                prevCfgRaw = readWebDavCfgRaw(ctx);
                prevPass = vaultRead(ctx, "sys:webdav_pass");
                prevEnc = vaultRead(ctx, "sys:webdav_enc");
                JSONObject prevCfg = new JSONObject(prevCfgRaw);
                String prevUrl = prevCfg.optString("url", "");
                String prevUser = prevCfg.optString("user", "");
                String prevBound = prevCfg.optString("passBoundTarget",
                        prevUrl.length() > 0 ? webDavTargetIdentity(prevUrl, prevUser) : "");
                String newTarget = cleanUrl.length() > 0 ? webDavTargetIdentity(cleanUrl, cleanUser) : "";
                boolean hasNewPass = pass != null && pass.length() > 0;
                boolean targetChanged = prevBound.length() > 0 && !prevBound.equals(newTarget);

                JSONObject o = new JSONObject();
                o.put("url", cleanUrl);
                o.put("user", cleanUser);
                o.put("remoteFile", cleanFile);
                o.put("autoDaily", autoDaily);
                String wantBound = "";
                if (hasNewPass && newTarget.length() > 0) {
                    wantBound = newTarget;
                    o.put("passBoundTarget", wantBound);
                } else if (!targetChanged && prevBound.length() > 0) {
                    wantBound = prevBound;
                    o.put("passBoundTarget", wantBound);
                }

                if (hasNewPass) {
                    if (!vaultWrite(ctx, "sys:webdav_pass", pass)) return false;
                    passTouched = true;
                } else if (targetChanged) {
                    if (!vaultRemove(ctx, "sys:webdav_pass")) return false;
                    passTouched = true;
                }

                if (clearEncPass) {
                    if (!vaultRemove(ctx, "sys:webdav_enc")) {
                        if (passTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_pass", prevPass);
                        return false;
                    }
                    encTouched = true;
                } else if (encPass != null && encPass.length() > 0) {
                    if (!vaultWrite(ctx, "sys:webdav_enc", encPass)) {
                        if (passTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_pass", prevPass);
                        return false;
                    }
                    encTouched = true;
                }

                boolean cfgOk = nativePrefs(ctx).edit()
                        .putString(KEY_WEBDAV_CFG, encryptPrefValue(ctx, o.toString())).commit();
                boolean verified = false;
                if (cfgOk) {
                    JSONObject rb = new JSONObject(readWebDavCfgRaw(ctx));
                    verified = cleanUrl.equals(rb.optString("url", ""))
                            && cleanUser.equals(rb.optString("user", ""))
                            && wantBound.equals(rb.optString("passBoundTarget", ""));
                }
                if (!cfgOk || !verified) {
                    if (passTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_pass", prevPass);
                    if (encTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_enc", prevEnc);
                    try {
                        nativePrefs(ctx).edit()
                                .putString(KEY_WEBDAV_CFG, encryptPrefValue(ctx, prevCfgRaw)).commit();
                    } catch (Throwable ignoredCfgRb) {}
                    appendDiagLogEx(ctx, "ERR", "webdav", "save-cfg", 0,
                            "WebDAV 配置原子提交或回读校验失败，已回滚旧配置与密码", false);
                    return false;
                }
                return true;
            } catch (Exception e) {
                if (passTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_pass", prevPass);
                if (encTouched) restoreVaultSlotBestEffort(ctx, "sys:webdav_enc", prevEnc);
                appendDiagLogEx(ctx, "ERR", "webdav", "save-cfg", 0,
                        "WebDAV 配置保存异常已回滚: " + formatThrowableBrief(e), false);
                return false;
            }
        }
    }

    private static String readWebDavCfgRaw(Context ctx) {
        SharedPreferences sp = nativePrefs(ctx);
        String dec = decryptAndMigratePref(ctx, sp, KEY_WEBDAV_CFG, sp.getString(KEY_WEBDAV_CFG, "{}"));
        return (dec != null && dec.trim().startsWith("{")) ? dec : "{}";
    }

    public static String getWebDavConfigJson(Context ctx) {
        try {
            JSONObject o = new JSONObject(readWebDavCfgRaw(ctx));
            String p = vaultRead(ctx, "sys:webdav_pass");
            String ep = vaultRead(ctx, "sys:webdav_enc");
            o.put("hasPass", p != null && p.length() > 0);
            o.put("hasEncPass", ep != null && ep.length() > 0);
            o.put("lastSyncDay", nativePrefs(ctx).getString(KEY_WEBDAV_LAST_DAY, ""));
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    public static Proxy resolveProxyForUrl(Context ctx, String urlStr) {
        if (ctx == null || urlStr == null) return null;
        try {
            String origin = originOfUrl(urlStr);
            String raw = getProxyMapJson(ctx);
            if (raw != null && raw.length() > 2) {
                JSONObject map = new JSONObject(raw);
                JSONObject cfg = map.optJSONObject(origin);
                if (cfg == null) cfg = map.optJSONObject("_default_");
                if (cfg != null) {
                    String mode = cfg.optString("mode", "system");
                    if ("direct".equals(mode)) return Proxy.NO_PROXY;
                    if ("http".equals(mode) || "socks".equals(mode)) {
                        String host = cfg.optString("host", "").trim();
                        int port = cfg.optInt("port", 0);
                        if (host.length() > 0 && port > 0 && port <= 65535) {
                            return new Proxy("socks".equals(mode) ? Proxy.Type.SOCKS : Proxy.Type.HTTP,
                                    new InetSocketAddress(host, port));
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    public static JSONObject webdavTest(Context ctx, String url, String user, String pass) {
        JSONObject res = new JSONObject();
        try {
            if (!RustCoreBridge.isAvailable()) throw new Exception("Rust 核心库未加载");
            String safeUrl = normalizeHttpUrl(url);
            String actualPass = pass;
            if (actualPass == null || actualPass.length() == 0) {
                JSONObject savedCfg = new JSONObject(readWebDavCfgRaw(ctx));
                actualPass = readBoundWebDavPassword(ctx, savedCfg, safeUrl, user);
            }
            // J-18: WebDAV private host goes through the same opt-in gate;
            // the explicitly saved WebDAV origin counts as the configured row.
            boolean allowPrivDav = privateHostGate(ctx, safeUrl, savedWebDavOrigin(ctx));
            JSONObject rDav = RustCoreBridge.webdavTest(ctx, safeUrl, user, actualPass, allowPrivDav);
            if (!rDav.optBoolean("ok", false)) {
                int rc = rDav.optInt("status", 0);
                appendDiagLogEx(ctx, rc >= 500 || rc == 0 ? "ERR" : "WARN", "webdav-rust", url, rc,
                        rDav.optString("message", "OPTIONS 失败"), false);
            }
            return rDav;
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", url, 0, "OPTIONS 异常: " + formatThrowableBrief(e), false);
            try {
                res.put("ok", false); res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
            return res;
        }
    }

    public static JSONObject webdavUpload(Context ctx, String content) {
        return webdavUpload(ctx, content, null, false);
    }

    /**
     * JZ-04: Accepts an immutable encPassSnapshot read once under WEBDAV_CFG_LOCK
     * alongside config/password so concurrent clearEncPass cannot downgrade an
     * in-flight sensitive backup to plaintext.
     */
    public static JSONObject webdavUpload(Context ctx, String content,
                                          String encPassSnapshot, boolean requireEncrypted) {
        JSONObject res = new JSONObject();
        try {
            if (!RustCoreBridge.isAvailable()) throw new Exception("Rust 核心库未加载");
            final String base;
            final String user;
            final String rfile;
            final String pass;
            final String encPass;
            final String savedOrig;
            synchronized (WEBDAV_CFG_LOCK) {
                JSONObject cfg = new JSONObject(readWebDavCfgRaw(ctx));
                base = cfg.optString("url", "");
                user = cfg.optString("user", "");
                rfile = cfg.optString("remoteFile", "jingzhan-backup.json");
                pass = readBoundWebDavPassword(ctx, cfg, base, user);
                encPass = (encPassSnapshot != null) ? encPassSnapshot : vaultRead(ctx, "sys:webdav_enc");
                savedOrig = savedWebDavOrigin(ctx);
            }
            if (base.length() == 0) throw new Exception("请先配置 WebDAV 地址");
            if (requireEncrypted && (encPass == null || encPass.length() == 0)) {
                throw new Exception("备份含敏感凭据但加密口令为空，已中止明文上传");
            }
            JSONObject rUp = RustCoreBridge.webdavUpload(ctx, normalizeHttpUrl(base), rfile, user, pass, encPass, content,
                    privateHostGate(ctx, normalizeHttpUrl(base), savedOrig));
            if (rUp.optBoolean("ok", false)) {
                nativePrefs(ctx).edit().putString(KEY_WEBDAV_LAST_DAY, todayStr()).apply();
            } else {
                int rc = rUp.optInt("status", 0);
                appendDiagLogEx(ctx, rc >= 500 || rc == 0 ? "ERR" : "WARN", "webdav-rust", base, rc,
                        rUp.optString("message", "PUT 上传失败"), false);
            }
            return rUp;
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", "upload", 0, formatThrowableBrief(e), false);
            try {
                res.put("ok", false); res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
            return res;
        }
    }

    public static JSONObject webdavDownload(Context ctx, String overrideEncPass) {
        JSONObject res = new JSONObject();
        try {
            if (!RustCoreBridge.isAvailable()) throw new Exception("Rust 核心库未加载");
            JSONObject cfg = new JSONObject(readWebDavCfgRaw(ctx));
            String base = cfg.optString("url", "");
            String user = cfg.optString("user", "");
            String rfile = cfg.optString("remoteFile", "jingzhan-backup.json");
            String pass = readBoundWebDavPassword(ctx, cfg, base, user);
            String encPass = (overrideEncPass != null && overrideEncPass.length() > 0)
                    ? overrideEncPass : vaultRead(ctx, "sys:webdav_enc");
            if (base.length() == 0) throw new Exception("请先配置 WebDAV 地址");
            JSONObject rDown = RustCoreBridge.webdavDownload(ctx, normalizeHttpUrl(base), rfile, user, pass, encPass,
                    privateHostGate(ctx, normalizeHttpUrl(base), savedWebDavOrigin(ctx)));
            if (!rDown.optBoolean("ok", false) && !rDown.optBoolean("needPassword", false)) {
                int rc = rDown.optInt("status", 0);
                appendDiagLogEx(ctx, rc >= 500 || rc == 0 ? "ERR" : "WARN", "webdav-rust", base, rc,
                        rDown.optString("message", "GET 拉取失败"), false);
            }
            return rDown;
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", "download", 0, formatThrowableBrief(e), false);
            try {
                res.put("ok", false); res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
            return res;
        }
    }

    public static void ensureNotificationChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch1 = new NotificationChannel(
                    CHANNEL_CHECKIN, "每日签到与同步通知", NotificationManager.IMPORTANCE_DEFAULT);
            ch1.setDescription("后台定时签到结果汇总与每日收益通知");
            nm.createNotificationChannel(ch1);
            NotificationChannel ch2 = new NotificationChannel(
                    CHANNEL_ALERT, "余额与登录异常提醒", NotificationManager.IMPORTANCE_HIGH);
            ch2.setDescription("站点登录过期、接口异常或低余额预警");
            nm.createNotificationChannel(ch2);
        } catch (Exception ignored) {}
    }

    public static boolean canPostNotifications(Context ctx) {
        if (Build.VERSION.SDK_INT >= 33) {
            return ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    @SuppressWarnings("deprecation")
    public static void postNotification(Context ctx, String channelId, int notifId, String title, String body) {
        if (ctx == null || !canPostNotifications(ctx)) return;
        try {
            ensureNotificationChannels(ctx);
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (launch == null) {
                launch = new Intent(Intent.ACTION_MAIN);
                launch.addCategory(Intent.CATEGORY_LAUNCHER);
                launch.setComponent(new ComponentName(ctx, MainActivity.class));
            }
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pi = PendingIntent.getActivity(
                    ctx, notifId, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
                    ? new Notification.Builder(ctx, channelId)
                    : new Notification.Builder(ctx);
            nb.setSmallIcon(R.drawable.ic_stat_mirror)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(notifId, nb.build());
        } catch (Exception ignored) {}
    }

    private static String readMetaPrefDecrypted(Context ctx, SharedPreferences sp, String key, String fallback) {
        try {
            String raw = sp.getString(key, null);
            if (raw == null || raw.length() == 0) return fallback;
            String dec = decryptAndMigratePref(ctx, sp, key, raw);
            if (dec == null || dec.length() == 0) return fallback;
            return dec;
        } catch (Exception e) {
            return fallback;
        }
    }

    interface MetaCallback { void done(String receipt); }

    // Enqueue directly on the ordered persistence executor. Never wait on the bridge thread.
    static void enqueueNativeMeta(Context ctx, final String bg, final String widget, final MetaCallback cb) {
        final Context app = ctx.getApplicationContext();
        final String failure = "{\"state\":\"failed\",\"error\":\"meta_write_failed\"}";
        try {
            PERSIST_EXEC.execute(new Runnable() {
                @Override public void run() {
                    String receipt = failure;
                    try {
                        if (isSensitiveActionBlockedByLock(app)) {
                            receipt = "{\"state\":\"failed\",\"error\":\"app_locked\"}";
                        } else {
                            String[] err = new String[]{""};
                            long version = syncNativeMetaNow(app, bg, widget, err);
                            if (version >= 0L) {
                                receipt = new JSONObject().put("state", "confirmed").put("ok", true)
                                    .put("version", version).put("payloadHash", metaPayloadHash(bg, widget)).toString();
                            } else if (!err[0].isEmpty()) {
                                receipt = new JSONObject().put("state","failed").put("error", err[0]).toString();
                            }
                        }
                    } catch (Exception ignored) { receipt = failure; }
                    cb.done(receipt);
                }
            });
        } catch (RuntimeException rejected) { cb.done(failure); }
    }

    public static boolean syncNativeMeta(final Context ctx, final String bgMetaJson,
                                         final String widgetSnapJson) {
        return syncNativeMetaReceipt(ctx, bgMetaJson, widgetSnapJson)
                .contains("\"state\":\"confirmed\"");
    }

    /** Misreport fix: three-state receipt. The write runs on the single
     *  PERSIST_EXEC thread (FIFO); waiting only 3s used to collapse
     *  "still queued/encrypting" into boolean false, and JS toasted
     *  "background check-in may use stale config" even though the write
     *  landed moments later. Timeout now returns unconfirmed with
     *  versionBefore so JS can re-read getNativeMetaSyncState and only
     *  warn after a confirmed failure (readback + one retry). */
    public static String syncNativeMetaReceipt(final Context ctx, final String bgMetaJson,
                                               final String widgetSnapJson) {
        if (ctx == null) return "{\"ok\":false,\"state\":\"failed\",\"error\":\"meta_write_failed\"}";
        final long versionBefore = getNativeMetaVersion(ctx);
        final String[] errOut = new String[]{""};
        try {
            java.util.concurrent.Future<Long> fut = PERSIST_EXEC.submit(new java.util.concurrent.Callable<Long>() {
                @Override public Long call() {
                    return syncNativeMetaNow(ctx, bgMetaJson, widgetSnapJson, errOut);
                }
            });
            Long res = fut.get(800L, TimeUnit.MILLISECONDS) /* 全局卡顿:同步等待上限 800ms,超时走既有 unconfirmed 回读 */;
            if (res != null && res.longValue() >= 0L) {
                return "{\"ok\":true,\"state\":\"confirmed\",\"version\":" + res.longValue()
                        + ",\"versionBefore\":" + versionBefore
                        + ",\"payloadHash\":\"" + metaPayloadHash(bgMetaJson, widgetSnapJson) + "\"}";
            }
            // encrypt_failed 有真实产生源：加密抛错与 commit 失败分开报，
            // JS bridgeReceiptReasonCode 据此分类，不再是无源分类。
            String errCode = errOut[0] != null && errOut[0].length() > 0 ? errOut[0] : "meta_write_failed";
            return "{\"ok\":false,\"state\":\"failed\",\"error\":\"" + errCode + "\""
                    + ",\"versionBefore\":" + versionBefore + "}";
        } catch (java.util.concurrent.TimeoutException te) {
            appendDiagLogEx(ctx, "WARN", "vault", "bgMeta-sync", 0,
                    "后台元数据同步等待超时(unconfirmed,写入可能随后完成) versionBefore=" + versionBefore, false);
            return "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"timeout\""
                    + ",\"versionBefore\":" + versionBefore + "}";
        } catch (Throwable t) {
            appendDiagLogEx(ctx, "WARN", "vault", "bgMeta-sync", 0, "后台元数据同步回执异常: " + formatThrowableBrief(t), false);
            return "{\"ok\":false,\"state\":\"failed\",\"error\":\"meta_write_failed\""
                    + ",\"versionBefore\":" + versionBefore + "}";
        }
    }

    /** Disk version (shared_prefs/relay_native_v4.xml), not the SP
     *  in-memory map: only a commit() that reached disk advances it.
     *  Missing file/key = 0 (fresh install); unreadable = -1 so JS
     *  readback stays unconfirmed instead of defaulting to success. */
    public static long getNativeMetaVersion(Context ctx) {
        if (ctx == null) return -1L;
        String xml = readNativePrefsDiskXml(ctx);
        if (xml == null) return -1L;
        if (xml.length() == 0) return 0L;
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                "<long name=\"" + KEY_BG_META_VER + "\" value=\"(-?\\d+)\"").matcher(xml);
        if (!m.find()) return 0L;
        try {
            return Long.parseLong(m.group(1));
        } catch (Exception e) {
            return -1L;
        }
    }

    /** FNV-1a 64 payload identity hash (JS metaPayloadHash same algorithm).
     *  Version advance only proves some write landed; hash equality proves
     *  THIS payload landed. Stored in the same commit as meta+widget. */
    static String metaPayloadHash(String bgMetaJson, String widgetSnapJson) {
        try {
            byte[] bytes = ((bgMetaJson == null ? "" : bgMetaJson) + "\n"
                    + (widgetSnapJson == null ? "" : widgetSnapJson)).getBytes("UTF-8");
            long h = 0xcbf29ce484222325L;
            for (byte b : bytes) { h ^= (b & 0xffL); h *= 0x100000001b3L; }
            return String.format(Locale.US, "%016x", h);
        } catch (Exception e) {
            return "";
        }
    }

    private static String getNativeMetaHashDisk(Context ctx) {
        String xml = readNativePrefsDiskXml(ctx);
        if (xml == null || xml.length() == 0) return "";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
                "<string name=\"" + KEY_BG_META_HASH + "\">([0-9a-fA-F]+)</string>").matcher(xml);
        return m.find() ? m.group(1).toLowerCase(Locale.US) : "";
    }

    public static String getNativeMetaSyncStateJson(Context ctx) {
        String xml = readNativePrefsDiskXml(ctx);
        long ver = -1L;
        String hash = "";
        if (xml != null && xml.length() > 0) {
            java.util.regex.Matcher mv = java.util.regex.Pattern.compile(
                    "<long name=\"" + KEY_BG_META_VER + "\" value=\"(-?\\d+)\"").matcher(xml);
            if (mv.find()) {
                try { ver = Long.parseLong(mv.group(1)); } catch (Exception ignoredV) {}
            }
            java.util.regex.Matcher mh = java.util.regex.Pattern.compile(
                    "<string name=\"" + KEY_BG_META_HASH + "\">([0-9a-fA-F]+)</string>").matcher(xml);
            if (mh.find()) hash = mh.group(1).toLowerCase(Locale.US);
        } else {
            ver = getNativeMetaVersion(ctx);
            if (ver >= 0L) hash = getNativeMetaHashDisk(ctx);
        }
        if (ver < 0L) return "{\"ok\":false,\"state\":\"failed\",\"error\":\"meta_write_failed\"}";
        return "{\"ok\":true,\"state\":\"confirmed\",\"version\":" + ver
                + (hash.length() > 0 ? ",\"payloadHash\":\"" + hash + "\"" : "") + "}";
    }

    /** @return committed bg-meta version, or -1 on failure. */
    private static long syncNativeMetaNow(Context ctx, String bgMetaJson, String widgetSnapJson,
                                          String[] errOut) {
        if (ctx == null) { if (errOut != null) errOut[0] = "meta_write_failed"; return -1L; }
        invalidateStationOriginCache();
        boolean okMeta = false;
        long committedVer = -1L;
        synchronized (META_LOCK) {
            /* 全局流畅：payload 与磁盘哈希相同直接确认，不再加密+commit */
            try {
                String wantHash = metaPayloadHash(bgMetaJson, widgetSnapJson);
                if (wantHash.length() > 0 && wantHash.equals(getNativeMetaHashDisk(ctx))) {
                    return getNativeMetaVersion(ctx);
                }
            } catch (Exception ignored) {}
            SharedPreferences sp = nativePrefs(ctx);
            long nextVer = sp.getLong(KEY_BG_META_VER, 0L) + 1L;
            SharedPreferences.Editor ed = sp.edit();
            boolean encErr = false;
            boolean hasMeta = bgMetaJson != null && bgMetaJson.length() > 1;
            boolean hasWidget = widgetSnapJson != null && widgetSnapJson.length() > 1;
            if (hasMeta) {
                try {
                    ed.putString(KEY_BG_META, encryptPrefValue(ctx, bgMetaJson));
                    ed.putLong(KEY_BG_META_VER, nextVer);
                } catch (Exception encEx) {
                    encErr = true;
                    appendDiagLogEx(ctx, "ERR", "vault", "bgMeta-enc", 0, formatThrowableBrief(encEx), false);
                }
            }
            if (hasWidget) {
                try {
                    ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, widgetSnapJson));
                } catch (Exception encSnapEx) {
                    encErr = true;
                    appendDiagLogEx(ctx, "ERR", "vault", "widgetSnap-enc", 0, formatThrowableBrief(encSnapEx), false);
                }
            }
            // 哈希 widget 分支同步维护：meta-only / widget-only / 双写
            // 都在同一次 commit 写提交对哈希（与 JS metaPayloadHash
            // 同入参口径），不再 widget-only 时留旧哈希冒充本 payload。
            if (!encErr && (hasMeta || hasWidget)) {
                ed.putString(KEY_BG_META_HASH, metaPayloadHash(bgMetaJson, widgetSnapJson));
            }
            okMeta = !encErr && ed.commit();
            if (errOut != null) errOut[0] = encErr ? "encrypt_failed" : (okMeta ? "" : "meta_write_failed");
            if (okMeta) {
                committedVer = hasMeta ? nextVer : sp.getLong(KEY_BG_META_VER, 0L);
            } else {
                appendDiagLogEx(ctx, "WARN", "vault", "bgMeta-commit", 0,
                        encErr ? "后台元数据加密失败(encrypt_failed)，未落盘" : "后台元数据 commit 失败", false);
            }
        }
        requestWidgetRefreshUI(ctx);
        return okMeta ? committedVer : -1L;
    }

    public static JSONObject getWidgetSnapshot(Context ctx) {
        synchronized (META_LOCK) {
            try {
                String raw = readMetaPrefDecrypted(ctx, nativePrefs(ctx), KEY_WIDGET_SNAP, "{}");
                return new JSONObject(raw);
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    public static void requestWidgetRefreshUI(Context ctx) {
        if (ctx == null) return;
        try {
            MirrorWidgetProvider.refreshAllWidgetsNow(ctx.getApplicationContext());
        } catch (Exception ignored) {}
    }

    public static boolean saveBgScheduleConfig(Context ctx, String cfgJson) {
        if (ctx == null) return false;
        boolean ok = nativePrefs(ctx).edit().putString(KEY_BG_SCHEDULE, cfgJson == null ? "{}" : cfgJson).commit();
        return ok && scheduleBgTasks(ctx);
    }

    public static String getBgScheduleConfigJson(Context ctx) {
        return nativePrefs(ctx).getString(KEY_BG_SCHEDULE, "{}");
    }

    public static void scheduleDailyAlarmOnly(Context ctx) {
        try {
            JSONObject cfg = new JSONObject(getBgScheduleConfigJson(ctx));
            boolean bgCheckin = cfg.optBoolean("bgCheckin", false);
            String timeStr = cfg.optString("time", "08:30");

            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            Intent alIntent = new Intent(ctx, BgDailyAlarmReceiver.class);
            alIntent.setAction(ACTION_DAILY_ALARM);
            alIntent.putExtra(EXTRA_INTERNAL_SIG, getInternalBroadcastSig(ctx, ACTION_DAILY_ALARM));
            PendingIntent pi = PendingIntent.getBroadcast(
                    ctx, 4210, alIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            if (am != null) {
                am.cancel(pi);
                if (bgCheckin) {
                    int hour = 8, min = 30;
                    try {
                        String[] parts = timeStr.split(":");
                        if (parts.length == 2) {
                            hour = Math.max(0, Math.min(23, Integer.parseInt(parts[0].trim())));
                            min = Math.max(0, Math.min(59, Integer.parseInt(parts[1].trim())));
                        }
                    } catch (Exception ignored) {}
                    Calendar cal = Calendar.getInstance();
                    cal.set(Calendar.HOUR_OF_DAY, hour);
                    cal.set(Calendar.MINUTE, min);
                    cal.set(Calendar.SECOND, 0);
                    cal.set(Calendar.MILLISECOND, 0);
                    long nowMs = System.currentTimeMillis();
                    boolean doneToday = todayStr().equals(nativePrefs(ctx).getString(BgAlarmReceiver.KEY_DAILY_DONE_DAY, ""));
                    boolean targetPassed = cal.getTimeInMillis() <= nowMs;
                    if (targetPassed || doneToday) {
                        cal.add(Calendar.DAY_OF_MONTH, 1);
                    }
                    long triggerAt = cal.getTimeInMillis();
                    boolean scheduledExact = false;
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 31) {
                            if (am.canScheduleExactAlarms()) {
                                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
                                scheduledExact = true;
                            }
                        } else if (android.os.Build.VERSION.SDK_INT >= 23) {
                            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
                            scheduledExact = true;
                        }
                    } catch (SecurityException ignoredExact) {
                        scheduledExact = false;
                    }
                    if (!scheduledExact) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
                    }
                    // R-01: today's target already passed (e.g. user just enabled
                    // bg check-in in settings, or the alarm was missed) -> catch
                    // up today instead of silently waiting for tomorrow. The
                    // catch-up entry itself checks the terminal done-day marker
                    // and is rate-limited, so repeated scheduling is harmless.
                    if (targetPassed) {
                        BgAlarmReceiver.maybeCatchUpCheckin(ctx, "schedule");
                    }
                }
            }
        } catch (Exception e) {
            appendDiagLog(ctx, "bg", "schedule-alarm", 0, String.valueOf(e));
        }
    }

    public static boolean scheduleBgTasks(Context ctx) {
        try {
            scheduleDailyAlarmOnly(ctx);
            JSONObject cfg = new JSONObject(getBgScheduleConfigJson(ctx));
            boolean bgCheckin = cfg.optBoolean("bgCheckin", false);
            boolean bgRefresh = cfg.optBoolean("bgRefresh", false);
            int wantNotify = cfg.optBoolean("notify", true) ? 1 : 0;

            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) {
                if (!bgCheckin) {
                    js.cancel(JOB_ID_RETRY_CHECKIN);
                    try {
                        JobInfo pendOneshot = js.getPendingJob(JOB_ID_ONESHOT_CHECKIN);
                        boolean isManualOne = pendOneshot != null && pendOneshot.getExtras() != null
                                && pendOneshot.getExtras().getInt("userInitiated", 0) == 1;
                        if (pendOneshot != null && !isManualOne) {
                            js.cancel(JOB_ID_ONESHOT_CHECKIN);
                        }
                    } catch (Throwable ignoredCancelOne) {}
                }
                if (bgRefresh) {
                    JobInfo existing = js.getPendingJob(JOB_ID_PERIODIC);
                    boolean alreadySame = existing != null
                            && existing.getExtras() != null
                            && existing.getExtras().getInt("notify", -1) == wantNotify;
                    if (!alreadySame) {
                        PersistableBundle pb = new PersistableBundle();
                        pb.putInt("doCheckin", 0);
                        pb.putInt("doRefresh", 1);
                        pb.putInt("notify", wantNotify);
                        JobInfo ji = new JobInfo.Builder(JOB_ID_PERIODIC, new ComponentName(ctx, BgTaskJobService.class))
                                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                                .setPeriodic(30L * 60L * 1000L)
                                .setPersisted(true)
                                .setExtras(pb)
                                .build();
                        if (js.schedule(ji) != JobScheduler.RESULT_SUCCESS) return false;
                    }
                } else {
                    js.cancel(JOB_ID_PERIODIC);
                }
            } else if (bgRefresh) {
                return false;
            }
            try {
                Class<?> wmCls = Class.forName("com.adcc.relaypreview.MirrorWorkScheduler");
                wmCls.getMethod("syncSchedule", Context.class).invoke(null, ctx);
            } catch (Throwable ignoredWm) {}
            return true;
        } catch (Exception e) {
            appendDiagLog(ctx, "bg", "schedule", 0, String.valueOf(e));
            return false;
        }
    }

    public static void enqueueImmediateBgJob(Context ctx, boolean doCheckin, boolean doRefresh, boolean notify) {
        enqueueImmediateBgJob(ctx, doCheckin, doRefresh, notify, false);
    }

    private static boolean hasUsableNetworkCaps(android.net.NetworkCapabilities caps) {
        if (caps == null) return false;
        // [PERMANENT CONTRACT — DO NOT REQUIRE NET_CAPABILITY_VALIDATED]
        // Under Clash/Mihomo/V2Ray TUN VPN or mainland China networks, Google 204 validation
        // often fails or lags even when sockets work fine. Treat INTERNET or active VPN/Wi-Fi/
        // Cellular/Ethernet transport as online.
        return caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
                || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)
                || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)
                || caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET);
    }

    @SuppressWarnings("deprecation")
    public static boolean isDeviceNetworkAvailable(Context ctx) {
        if (ctx == null) return true;
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                    ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            if (Build.VERSION.SDK_INT >= 23) {
                android.net.Network nw = cm.getActiveNetwork();
                if (nw != null && hasUsableNetworkCaps(cm.getNetworkCapabilities(nw))) {
                    return true;
                }
                // Handover / VPN TUN rebuild fallback: activeNetwork can briefly be null or lack
                // INTERNET capability during Wi-Fi <-> 4G switch or Clash node reload.
                android.net.Network[] all = cm.getAllNetworks();
                if (all != null) {
                    for (android.net.Network n : all) {
                        if (n != null && hasUsableNetworkCaps(cm.getNetworkCapabilities(n))) {
                            return true;
                        }
                    }
                }
                return false;
            }
            android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
            return ni != null && ni.isConnected();
        } catch (Throwable ignored) {
            return true;
        }
    }

    public static void enqueueImmediateBgJob(Context ctx, boolean doCheckin, boolean doRefresh,
                                             boolean notify, boolean userInitiated) {
        enqueueImmediateBgJobStatus(ctx, doCheckin, doRefresh, notify, userInitiated);
    }

    public static int enqueueImmediateBgJobStatus(Context ctx, boolean doCheckin, boolean doRefresh,
                                                  boolean notify, boolean userInitiated) {
        try {
            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js == null) return 0;
            PersistableBundle pb = new PersistableBundle();
            pb.putInt("doCheckin", doCheckin ? 1 : 0);
            pb.putInt("doRefresh", doRefresh ? 1 : 0);
            pb.putInt("notify", notify ? 1 : 0);
            pb.putInt("userInitiated", userInitiated ? 1 : 0);
            int jobId = doCheckin ? JOB_ID_ONESHOT_CHECKIN : JOB_ID_ONESHOT_REFRESH;
            int res = JobScheduler.RESULT_FAILURE;
            if (userInitiated && Build.VERSION.SDK_INT >= 31) {
                try {
                    JobInfo expJob = new JobInfo.Builder(jobId, new ComponentName(ctx, BgTaskJobService.class))
                            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                            .setExpedited(true)
                            .setExtras(pb)
                            .build();
                    res = js.schedule(expJob);
                } catch (Throwable ignoredExp) {
                    res = JobScheduler.RESULT_FAILURE;
                }
            }
            if (res != JobScheduler.RESULT_SUCCESS) {
                JobInfo normalJob = new JobInfo.Builder(jobId, new ComponentName(ctx, BgTaskJobService.class))
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                        .setPersisted(true)
                        .setOverrideDeadline(6L * 60L * 60L * 1000L)
                        .setExtras(pb)
                        .build();
                res = js.schedule(normalJob);
            }
            if (res != JobScheduler.RESULT_SUCCESS) return 0;
            return isDeviceNetworkAvailable(ctx) ? 1 : 2;
        } catch (Exception e) {
            appendDiagLog(ctx, "bg", "enqueue", 0, String.valueOf(e));
            return 0;
        }
    }

    // P1-5/P1-10: 正向识别会话/鉴权 Cookie（未知命名放宽见 ResidualFixLogic）
    private static boolean hasSessionCookieInHeader(String ckHeader) {
        if (ckHeader == null || ckHeader.length() == 0) return false;
        for (String p : ckHeader.split(";")) {
            int eq = p.indexOf('=');
            if (eq <= 0) continue;
            if (ResidualFixLogic.isSessionCookieName(
                    p.substring(0, eq).trim(), p.substring(eq + 1).trim())) {
                return true;
            }
        }
        return false;
    }

    /** J-50: live CookieManager first (only when act|origin proves the live
     *  slot belongs to this account), snapshot second with per-cookie expiry
     *  from the cka| attribute table (J-30). No act = never read live (no
     *  cross-account bleed). J-43: malformed acctKey reads nothing. */
    private static String readCookieHeaderForAcct(Context ctx, String origin, String acctKey, boolean allowCmFallback) {
        if (!isValidAcctKey(acctKey)) return null;
        final CookieManager profileCmInst = allowCmFallback
                ? MainActivity.resolveAccountProfileCookieManager(acctKey, false) : null;
        synchronized (COOKIE_VAULT_LOCK) {
            try {
                String normOrig = originOfUrl(origin);
                if (normOrig.length() == 0) return null;
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREF_ACCT_COOKIES, Context.MODE_PRIVATE);
                String curActive = sp.getString("act|" + normOrig, null);
                boolean actIsMine = acctKey.equals(curActive);
                if (allowCmFallback && (profileCmInst != null || actIsMine)) {
                    try {
                        CookieManager cmInst = profileCmInst != null ? profileCmInst : CookieManager.getInstance();
                        java.util.LinkedHashMap<String, String> cMap = new java.util.LinkedHashMap<String, String>();
                        String[] cPaths = new String[]{"", "/api/user/auth", "/api/user/auth/refresh", "/auth/status"};
                        for (String cp : cPaths) {
                            String cs = cmInst.getCookie(normOrig + cp);
                            if (cs != null && cs.length() > 0) {
                                for (String part : cs.split(";")) {
                                    String tr = part.trim();
                                    int eq = tr.indexOf('=');
                                    if (eq > 0) {
                                        String ckName = tr.substring(0, eq).trim();
                                        if (ckName.length() > 0) cMap.put(ckName, tr.substring(eq + 1).trim());
                                    }
                                }
                            }
                        }
                        if (!cMap.isEmpty()) {
                            StringBuilder csb = new StringBuilder();
                            for (Map.Entry<String, String> ce : cMap.entrySet()) {
                                if (csb.length() > 0) csb.append("; ");
                                csb.append(ce.getKey()).append("=").append(ce.getValue());
                            }
                            return csb.toString();
                        }
                    } catch (Throwable ignored) {}
                }
                String targetKey = "ck|" + normOrig + "|" + acctKey;
                String matchedKey = targetKey;
                String raw = sp.getString(targetKey, null);
                if (raw == null && origin != null && !normOrig.equals(origin)) {
                    matchedKey = "ck|" + origin + "|" + acctKey;
                    raw = sp.getString(matchedKey, null);
                }
                raw = decryptAndMigratePref(ctx, sp, matchedKey, raw);
                if (raw != null && raw.length() > 2) {
                    JSONObject attrs = null;
                    try {
                        String aRaw = sp.getString("cka|" + normOrig + "|" + acctKey, null);
                        aRaw = decryptAndMigratePref(ctx, sp, "cka|" + normOrig + "|" + acctKey, aRaw);
                        if (aRaw != null && aRaw.length() > 2) attrs = new JSONObject(aRaw);
                    } catch (Exception ignoredAttrs) {}
                    long nowMs = System.currentTimeMillis();
                    JSONObject obj = new JSONObject(raw);
                    // P1-10: 过期 cookie 删除落盘而非只跳过发送。
                    if (attrs != null && ResidualFixLogic.pruneExpiredCookies(obj, attrs, nowMs) > 0) {
                        SharedPreferences.Editor pruneEd = sp.edit();
                        if (obj.length() == 0) pruneEd.remove(matchedKey);
                        else pruneEd.putString(matchedKey, encryptPrefValue(ctx, obj.toString()));
                        if (attrs.length() == 0) pruneEd.remove("cka|" + normOrig + "|" + acctKey);
                        else pruneEd.putString("cka|" + normOrig + "|" + acctKey,
                                encryptPrefValue(ctx, attrs.toString()));
                        pruneEd.commit();
                    }
                    StringBuilder sb = new StringBuilder();
                    Iterator<String> it = obj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = obj.optString(k, "");
                        if (k == null || k.length() == 0) continue;
                        if (sb.length() > 0) sb.append("; ");
                        sb.append(k).append("=").append(v);
                    }
                    if (sb.length() > 0) return sb.toString();
                }
                return null;
            } catch (Exception e) {
                return null;
            }
        }
    }

    private static void markBgSessionExpired(Context ctx, JSONObject cred, String credKey, boolean dropSub2Tokens) {
        if (ctx == null || cred == null || credKey == null || credKey.length() == 0) return;
        try {
            JSONObject expected = new JSONObject(cred.toString());
            cred.put("sessionOk", false);
            cred.remove("webAccessToken");
            cred.remove("webAccessExp");
            if (dropSub2Tokens) {
                cred.remove("webToken");
            }
            JSONObject patch = new JSONObject();
            patch.put("sessionOk", false);
            String[] rems = dropSub2Tokens
                    ? new String[]{"webAccessToken", "webAccessExp", "webToken"}
                    : new String[]{"webAccessToken", "webAccessExp"};
            patchStoreCredFieldsCas(ctx, credKey, patch, rems, expected);
        } catch (Exception ignored) {}
    }

    /**
     * INT-2/R02: credRemovals CAS. Rust removals carry credRemovalsExpectGen
     * (the credGen the run started from) and per-key credRemovalGuards
     * {key,expectValue,expectGen}. A removal is dropped when the stored
     * credGen has moved past both the run's start gen and this run's own
     * last committed snapshot (i.e. a newer foreground login/rotation
     * landed meanwhile — an old rt 401 must not delete the new token),
     * or when a guard's expectValue no longer matches the stored value.
     * Patch fields are unaffected (they keep their own CAS in
     * patchStoreCredFieldsCas). Returns the removals allowed to land.
     */
    static String[] filterCredRemovalsCas(Context ctx, String credKey, JSONArray remsArr,
                                          JSONObject payload, JSONObject expectedSnap, String diagTarget) {
        if (remsArr == null || remsArr.length() == 0) return null;
        java.util.ArrayList<String> all = new java.util.ArrayList<String>();
        for (int i = 0; i < remsArr.length(); i++) {
            String k = remsArr.optString(i, "");
            if (k.length() > 0) all.add(k);
        }
        if (all.isEmpty()) return null;
        try {
            JSONObject cur = new JSONObject();
            String curRaw = (credKey != null && credKey.length() > 0) ? storeGet(ctx, credKey) : null;
            if (curRaw != null && curRaw.length() > 2) cur = new JSONObject(curRaw);
            long curGen = cur.optLong("credGen", 0L);
            boolean hasExpectGen = payload != null && payload.has("credRemovalsExpectGen");
            long expectGen = hasExpectGen ? payload.optLong("credRemovalsExpectGen", 0L) : curGen;
            long ownGen = expectedSnap != null ? expectedSnap.optLong("credGen", 0L) : expectGen;
            if (hasExpectGen && curGen != expectGen && curGen != ownGen) {
                appendDiagLog(ctx, "bg-cred-cas", diagTarget == null ? "" : diagTarget, 0,
                        "credRemovals 已跳过：当前 credGen=" + curGen + " 与本轮 expectGen=" + expectGen
                                + " 不一致（疑似前台已换新凭据），不删新令牌 keys=" + all);
                return new String[0];
            }
            JSONArray guards = payload != null ? payload.optJSONArray("credRemovalGuards") : null;
            if (guards != null && guards.length() > 0) {
                java.util.ArrayList<String> kept = new java.util.ArrayList<String>();
                for (String k : all) {
                    boolean drop = false;
                    for (int gi = 0; gi < guards.length(); gi++) {
                        JSONObject g = guards.optJSONObject(gi);
                        if (g == null || !k.equals(g.optString("key", ""))) continue;
                        String expectVal = g.optString("expectValue", "");
                        String curVal = cur.has(k) ? String.valueOf(cur.opt(k)) : "";
                        if (expectVal.length() > 0 && !expectVal.equals(curVal)) { drop = true; break; }
                    }
                    if (drop) {
                        appendDiagLog(ctx, "bg-cred-cas", diagTarget == null ? "" : diagTarget, 0,
                                "credRemoval 已跳过：key=" + k + " 当前值与 guard 期望不一致（新令牌不删）");
                    } else {
                        kept.add(k);
                    }
                }
                return kept.toArray(new String[0]);
            }
        } catch (Throwable t) {
            appendDiagLog(ctx, "bg-cred-cas", diagTarget == null ? "" : diagTarget, 0,
                    "credRemovals CAS 校验异常，保守跳过 removals: " + formatThrowableBrief(t));
            return new String[0];
        }
        return all.toArray(new String[0]);
    }

    /**
     * Rust bg_engine 入口（2026-12-22 已接线）：单账号刷新/探活/签到全走 Rust，
     * 与原 Java 实现等价（token 刷新与凭据回写、visit 防假已签、generic 预检、
     * ckApi 同源校验、probe 语义、时钟 date、CSRF、LAN 边界、ckDelaySec）。
     * credPatch/credRemovals/diag 在此统一落盘，编排器只处理 meta/widget/通知。
     */
    /** CM 镜像回读：setCookie 后 getCookie 必须含期望 name=value
     *  （删除项必须不在）。flush() 本身非落盘保证，回读+ vault 双写
     *  是包内可证明上限；回读失败重试一次后仍失败只记诊断不推翻
     *  vault 已落盘事实（vault 为权威源，CM 为镜像）。 */
    /** 清理指定 cookie 键在精确域/父域/常见路径/Secure 维度下的陈旧变体，消除同名双键触发服务端踢下线。 */
    private static void purgeStaleCmCookieVariants(CookieManager cm, String origin,
                                                   java.util.Set<String> names, boolean includeParents) {
        if (cm == null || origin == null || origin.length() == 0 || names == null || names.isEmpty()) return;
        try {
            Uri parsed = Uri.parse(origin);
            String host = parsed.getHost();
            if (host == null || host.length() == 0) return;
            String lowH = host.toLowerCase(Locale.US);
            boolean isHttps = origin.startsWith("https://");
            java.util.LinkedHashSet<String> domains = new java.util.LinkedHashSet<String>();
            domains.add("");
            domains.add(lowH);
            domains.add("." + lowH);
            if (includeParents) {
                for (String pd : ResidualFixLogic.parentDomains(lowH)) {
                    domains.add(pd);
                    domains.add("." + pd);
                }
            }
            String[] paths = new String[]{"/", "/api", "/api/user", "/api/v1", "/auth", "/console", "/checkin", "/checkin/api"};
            for (String name : names) {
                if (name == null || name.length() == 0) continue;
                String lowN = name.toLowerCase(Locale.US);
                if ("cf_clearance".equals(lowN) || "__cf_bm".equals(lowN) || "_cfuvid".equals(lowN)
                        || lowN.startsWith("acw_") || "cdn_sec_tc".equals(lowN)) continue;
                for (String path : paths) {
                    String targetUrl = "/".equals(path) ? origin : (origin + path);
                    for (String dm : domains) {
                        String dmAttr = dm.length() == 0 ? "" : ("; Domain=" + dm);
                        String exp = name + "=; Path=" + path + dmAttr
                                + "; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
                        cm.setCookie(targetUrl, exp);
                        if (isHttps) {
                            cm.setCookie(targetUrl, exp + "; Secure");
                            cm.setCookie(targetUrl, exp + "; Secure; SameSite=None; Partitioned");
                        }
                    }
                }
            }
        } catch (Throwable ignored) {}
    }

    private static boolean readbackCmCookies(CookieManager cm, String origin,
                                             java.util.LinkedHashMap<String, String> expect,
                                             java.util.HashSet<String> removed) {
        try {
            java.util.HashMap<String, String> live = new java.util.HashMap<String, String>();
            String[] urls = new String[]{origin, origin + "/api", origin + "/api/user/auth/refresh", origin + "/auth/status", origin + "/checkin", origin + "/checkin/api"};
            for (String u : urls) {
                String raw = cm.getCookie(u);
                if (raw == null || raw.length() == 0) continue;
                java.util.HashMap<String, String> seenVal = new java.util.HashMap<String, String>();
                for (String part : raw.split(";")) {
                    int eq = part.indexOf('=');
                    if (eq > 0) {
                        String k = part.substring(0, eq).trim();
                        String v = part.substring(eq + 1).trim();
                        if (k.length() > 0) {
                            String prevV = seenVal.get(k);
                            /* 同名同值合法重复不误判；异值双键才判失败触发清理重写 */
                            if (expect.containsKey(k) && prevV != null && !prevV.equals(v)) return false;
                            seenVal.put(k, v);
                            live.put(k, v);
                        }
                    }
                }
            }
            for (Map.Entry<String, String> e : expect.entrySet()) {
                if (!e.getValue().equals(live.get(e.getKey()))) return false;
            }
            for (String rn : removed) {
                if (live.containsKey(rn) && live.get(rn).length() > 0) return false;
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean persistBgSetCookies(Context ctx, JSONObject st, String siteOrig, String acctKey,
                                               boolean allowSiteCm, boolean allowApiCm, JSONArray scArr) {
        if (ctx == null || st == null || scArr == null || scArr.length() == 0 || !isValidAcctKey(acctKey)) return true;
        final CookieManager profileCm = MainActivity.resolveAccountProfileCookieManager(acctKey, false);
        try {
            synchronized (COOKIE_VAULT_LOCK) {
                SharedPreferences ckSp = ctx.getApplicationContext().getSharedPreferences(PREF_ACCT_COOKIES, Context.MODE_PRIVATE);
                java.util.LinkedHashMap<String, java.util.ArrayList<String>> byOrig = new java.util.LinkedHashMap<String, java.util.ArrayList<String>>();
                String allowOrig1 = originOfUrl(siteOrig);
                String allowOrig2 = originOfUrl(st.optString("apiHost", ""));
                String allowOrig3 = originOfUrl(st.optString("apiBase", ""));
                for (int sci = 0; sci < scArr.length(); sci++) {
                    JSONObject scObj = scArr.optJSONObject(sci);
                    String scOrig = (scObj != null) ? originOfUrl(scObj.optString("origin", "")) : allowOrig1;
                    String scVal = (scObj != null) ? scObj.optString("cookie", "").trim() : scArr.optString(sci, "").trim();
                    if (scOrig.length() == 0) scOrig = allowOrig1;
                    if (scOrig.length() == 0 || scVal.length() == 0) continue;
                    boolean origAllowed = scOrig.equals(allowOrig1)
                            || (allowOrig2.length() > 0 && scOrig.equals(allowOrig2))
                            || (allowOrig3.length() > 0 && scOrig.equals(allowOrig3));
                    if (!origAllowed) continue;
                    java.util.ArrayList<String> lst = byOrig.get(scOrig);
                    if (lst == null) { lst = new java.util.ArrayList<String>(); byOrig.put(scOrig, lst); }
                    lst.add(scVal);
                }
                for (Map.Entry<String, java.util.ArrayList<String>> ent : byOrig.entrySet()) {
                    String normOrig = ent.getKey();
                    String ckTargetKey = "ck|" + normOrig + "|" + acctKey;
                    String storedRaw = ckSp.getString(ckTargetKey, null);
                    String decRaw = decryptAndMigratePref(ctx, ckSp, ckTargetKey, storedRaw);
                    if (storedRaw != null && storedRaw.length() > 0 && (decRaw == null || decRaw.length() == 0)) {
                        return false;
                    }
                    JSONObject ckObj = (decRaw != null && decRaw.length() > 2) ? new JSONObject(decRaw) : new JSONObject();
                    JSONObject ckAttrs = MainActivity.loadCookieAttrs(ctx, ckSp, normOrig, acctKey);
                    boolean ckDirty = false;
                    for (String scVal : ent.getValue()) {
                        String firstPart = scVal.split(";", 2)[0].trim();
                        int eq = firstPart.indexOf('=');
                        if (eq > 0) {
                            String cn = firstPart.substring(0, eq).trim();
                            String cv = firstPart.substring(eq + 1).trim();
                            if (cn.length() > 0) {
                                if (cv.length() == 0 || scVal.toLowerCase(Locale.US).contains("max-age=0")) {
                                    ckObj.remove(cn);
                                    ckAttrs.remove(cn);
                                } else {
                                    ckObj.put(cn, cv);
                                    ckAttrs.put(cn, MainActivity.parseSetCookieAttrs(scVal));
                                }
                                ckDirty = true;
                            }
                        }
                    }
                    if (ckDirty) {
                        SharedPreferences.Editor ckEd = ckSp.edit();
                        if (ckObj.length() == 0) {
                            ckEd.remove(ckTargetKey);
                            ckEd.remove("cka|" + normOrig + "|" + acctKey);
                        } else {
                            ckEd.putString(ckTargetKey, encryptPrefValue(ctx, ckObj.toString()));
                            ckEd.putString("cka|" + normOrig + "|" + acctKey,
                                    encryptPrefValue(ctx, ckAttrs.toString()));
                        }
                        boolean okCommit = ckEd.commit();
                        if (!okCommit) return false;
                    }
                    String curActiveCm = ckSp.getString("act|" + normOrig, null);
                    boolean cmSafe = curActiveCm != null && curActiveCm.equals(acctKey);
                    boolean origAllowCm = normOrig.equals(allowOrig1) ? allowSiteCm : allowApiCm;
                    if (origAllowCm && profileCm != null) {
                        for (String scValP : ent.getValue()) {
                            try { profileCm.setCookie(normOrig, scValP); } catch (Throwable ignoredPsc) {}
                        }
                        MainActivity.awaitCookieManagerBarrier(profileCm, normOrig);
                    }
                    if (origAllowCm && cmSafe) {
                        CookieManager cm = CookieManager.getInstance();
                        if (cm != null) {
                            java.util.LinkedHashMap<String, String> expect = new java.util.LinkedHashMap<String, String>();
                            java.util.HashSet<String> removed = new java.util.HashSet<String>();
                            for (String scVal : ent.getValue()) {
                                cm.setCookie(normOrig, scVal);
                                String firstPart = scVal.split(";", 2)[0].trim();
                                int eq = firstPart.indexOf('=');
                                if (eq > 0) {
                                    String cn = firstPart.substring(0, eq).trim();
                                    String cv = firstPart.substring(eq + 1).trim();
                                    if (cv.length() == 0 || scVal.toLowerCase(Locale.US).contains("max-age=0")) {
                                        expect.remove(cn); removed.add(cn);
                                    } else {
                                        removed.remove(cn); expect.put(cn, cv);
                                    }
                                }
                            }
                            MainActivity.awaitCookieManagerBarrier(cm, normOrig);
                            boolean cmReadbackOk = readbackCmCookies(cm, normOrig, expect, removed);
                            if (!cmReadbackOk) {
                                /* expect 键清父域变体；removed 键只清精确域，
                                   不连坐兄弟子域共享 SSO */
                                purgeStaleCmCookieVariants(cm, normOrig, expect.keySet(), true);
                                purgeStaleCmCookieVariants(cm, normOrig, removed, false);
                                MainActivity.awaitCookieManagerBarrier(cm, normOrig);
                                for (String scVal : ent.getValue()) cm.setCookie(normOrig, scVal);
                                MainActivity.awaitCookieManagerBarrier(cm, normOrig);
                                cmReadbackOk = readbackCmCookies(cm, normOrig, expect, removed);
                            }
                            if (!cmReadbackOk) {
                                appendDiagLogEx(ctx, "WARN", "vault", "cm-readback", 0,
                                        "CookieManager 回读未确认（含父子域重键校验，vault 已落盘为权威源）origin=" + normOrig
                                                + " keys=" + expect.keySet(), false);
                            }
                        }
                    }
                }
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * R52/J-37 后台页面真执行合并：Rust 返回 pageExecTask 时，在 refresh+checkin
     * 锁内写防重守卫（write-ahead）、离屏开页执行 ACT_JS、按前台口径核验
     * （金额回执 / 余额 delta 二次刷新），把判定合并回 res。失败如实回落
     * pageModePending + 原因码，绝不假标 done。C18 与此无关、未动。
     */

    /** 页+接口统一顺序的降级半段：页面明确未提交（守卫已清、非 ambiguous）
     *  时同轮降级直调接口（ckSuppressPageExec 防 Rust 再发页面任务），
     *  与前台 pageExplicitlyNotSubmitted 降级同口径。needVisible 站仅
     *  custom ckApi 可降级（家族接口可能同样要验证，前台同口径）；
     *  无接口路径返回 false 保持 pending 通知。 */
    private static boolean tryBgApiFallback(Context ctx, JSONObject st, JSONObject cred,
                                            String credKey, String acctKey, boolean allowCmFallback,
                                            boolean allowApiCmFallback, long deadlineMs,
                                            JSONObject req, JSONObject res, String pageReason,
                                            JSONObject[] expectedCredRef,
                                            RustCoreBridge.TokenPersistCallback waCb) {
        try {
            // abort/ambiguous 标记传导进降级决策：页面已点击/已提交待确认/
            // abort 结果未知一律绝不降级接口双提（客户端放弃等待不证明
            // 服务端未处理）。只有明确未提交出口才走到这里。
            if (res != null && (res.optBoolean("ckAmbiguousManual", false)
                    || res.optBoolean("ckAbortedAmbiguous", false))) {
                appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                        "[" + pageReason + "] ambiguous/abort 标记在场，拒绝降级接口防双提");
                return false;
            }
            JSONObject ckApi = st.optJSONObject("ckApi");
            boolean hasCkApi = ckApi != null && ckApi.optString("url", "").trim().length() > 0;
            boolean customCkApi = hasCkApi && ckApi.optBoolean("custom", false);
            String fam = st.optString("adapterResolved", "");
            if (fam.length() == 0) fam = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
            boolean stdFam = "newapi".equals(fam) || "sub2".equals(fam) || "voapi".equals(fam)
                    || ("generic".equals(fam) && "chatgpt2api".equals(st.optString("genStyle", "")));
            boolean needVisible = st.optBoolean("ckNeedVisible", false);
            boolean eligible = customCkApi || (!needVisible && (hasCkApi || stdFam));
            if (!eligible) return false;
            long remain = deadlineMs > 0L ? deadlineMs - System.currentTimeMillis() : 25000L;
            if (remain < 3000L) return false;
            JSONObject reqF = new JSONObject(req.toString());
            reqF.put("doCheckin", true);
            reqF.put("doRefresh", true);
            reqF.put("doProbeKey", false);
            reqF.put("ckSuppressPageExec", true);
            reqF.put("ckSubmittedUnconfirmed", false);
            reqF.put("deadlineMs", System.currentTimeMillis() + Math.min(remain, 30000L));
            if (res.optBoolean("refOk", false) && res.has("balance") && !res.isNull("balance")) {
                reqF.put("prevBalance", res.optDouble("balance"));
            }
            JSONObject resF = RustCoreBridge.bgSyncAccount(reqF, waCb);
            if (resF == null || resF.optBoolean("pageExecTask", false)) return false;
            String outcomeF = resF.optString("checkinOutcome", "");
            if (outcomeF.length() == 0) return false;
            // 终局 credPatch/setCookies 同步落盘（write-ahead 已覆盖轮换，
            // 这里补整轮信封，与主路径同口径）。
            JSONObject patchF = resF.optJSONObject("credPatch");
            JSONArray remsF = resF.optJSONArray("credRemovals");
            if ((patchF != null && patchF.length() > 0) || (remsF != null && remsF.length() > 0)) {
                String[] rems = filterCredRemovalsCas(ctx, credKey, remsF, resF,
                        expectedCredRef[0], st.optString("name", ""));
                String[][] holder = new String[][]{rems};
                patchF = stampNoRefreshPatch(patchF, holder, originOfUrl(st.optString("siteUrl", "")));
                JSONObject committed = patchStoreCredFieldsCas(ctx, credKey, patchF, holder[0], expectedCredRef[0]);
                if (committed != null) expectedCredRef[0] = new JSONObject(committed.toString());
            }
            JSONArray scF = resF.optJSONArray("setCookies");
            if (scF != null && scF.length() > 0) {
                persistBgSetCookies(ctx, st, originOfUrl(st.optString("siteUrl", "")), acctKey, allowCmFallback, allowApiCmFallback, scF);
            }
            long submittedF = resF.optLong("ckSubmittedAt", 0L);
            res.put("checkinOutcome", outcomeF);
            res.put("reasonCode", resF.optString("reasonCode", resF.optString("skipReason", "")));
            res.put("skipReason", resF.optString("skipReason", ""));
            res.put("pageModePending", resF.optBoolean("pageModePending", false));
            res.put("pending", resF.optBoolean("pending", "manual".equals(outcomeF)));
            res.put("checkinMethod", "bg_page_api_fallback");
            res.put("bgPageApiOrder", "page_first_api_degrade");
            if (resF.optBoolean("expired", false)) res.put("expired", true);
            if (resF.has("balance") && !resF.isNull("balance")) {
                res.put("balance", resF.optDouble("balance"));
                res.put("refOk", resF.optBoolean("refOk", false));
            }
            for (String dk : new String[]{"deltaUsd", "deltaCny", "deltaPoints"}) {
                if (resF.has(dk)) res.put(dk, resF.optDouble(dk));
            }
            JSONArray diagF = resF.optJSONArray("diag");
            if (diagF != null && diagF.length() > 0) {
                JSONArray mergedDiag = res.optJSONArray("diag");
                if (mergedDiag == null) mergedDiag = new JSONArray();
                for (int di = 0; di < diagF.length(); di++) mergedDiag.put(diagF.opt(di));
                res.put("diag", mergedDiag);
            }
            if (resF.optBoolean("ckAmbiguousManual", false)) res.put("ckAmbiguousManual", true);
            if (submittedF > 0L) res.put("ckSubmittedAt", submittedF);
            appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                    "[" + pageReason + "] 页面明确未提交，同轮降级接口 outcome=" + outcomeF);
            return true;
        } catch (Throwable t) {
            appendDiagLogEx(ctx, "WARN", "bg-page", st.optString("name", ""), 0,
                    "页面降级接口异常，保持 pending: " + formatThrowableBrief(t), false);
            return false;
        }
    }

    private static String reloginReasonText(String code) {
        if ("relogin_bg_done".equals(code)) return "后台已重登签到（余额上涨按签到进账记，如今日有充值/其他入账请核对流水）";
        if ("relogin_bg_human".equals(code)) return "后台重登需本人完成验证（人机/两步验证/密码），今日未签到，需打开 App 处理";
        if ("relogin_bg_unconfirmed".equals(code)) return "后台已重登但进账未核实，今日签到未确认（守卫释放：打开 App 补核流水/状态证实已签或未签、或跨站日自动过期；同日不重复重登）";
        if ("relogin_bg_timeout".equals(code)) return "后台重登超时，今日未签到，将自动重试";
        if ("relogin_bg_proxy".equals(code)) return "本站配了站级代理，后台重登需打开 App 前台执行，今日未签到";
        if ("relogin_bg_session".equals(code)) return "账号会话切换未确认，后台重登需打开 App 前台执行，今日未签到";
        if ("relogin_bg_mismatch".equals(code)) return "后台重登登录页配置不符，今日未签到，需打开 App 核对";
        if ("relogin_bg_capped".equals(code)) return "今日后台重登已多次尝试仍未完成，今日未签到，需打开 App 处理";
        return "后台重登未完成，今日未签到，需打开 App 处理";
    }

    /**
     * 重登型后台静默重登签到合并：守卫 write-ahead -> 离屏 LOGIN_JS 真重登
     * -> 证据判定只认 OAuth 回调 checked_in / 余额 delta（流水由前台
     * 核实链补，后台无证据绝不假标）。人机/2FA/密码回落 pending 通知
     * 明示未签；已提交未确认保留守卫不重复重登。
     */
    private static void mergeBgReloginExec(Context ctx, JSONObject st, JSONObject cred,
                                           String credKey, String acctKey, String acctId,
                                           long deadlineMs, JSONObject req, JSONObject res,
                                           String guardPrefKey, String guardDayStr, long guardTs,
                                           JSONObject[] expectedCredRef,
                                           RustCoreBridge.TokenPersistCallback waCb) {
        try {
            if (res == null || !req.optBoolean("reloginCkBg", false)) return;
            // 2026-12-26 会话恢复口径：普通站过期后用保存的账号密码/GitHub/L站
            // 自动重登恢复会话，与 reloginCk「重登即签到」证据口径拆开——
            // 身份核实成功即恢复，随后正常刷新+签到，不落签到守卫挡当天。
            boolean sessionRecovery = req.optBoolean("sessionRecovery", false);
            String doneOutcome = res.optString("checkinOutcome", "");
            if ("done".equals(doneOutcome) || "already".equals(doneOutcome)) return;
            String dispName = st.optString("name", "");
            long nowMs = System.currentTimeMillis();
            if (!sessionRecovery && guardTs > 0L && (nowMs - guardTs) < 26L * 60L * 60L * 1000L) {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("ckSubmittedAt", guardTs);
                res.put("reasonCode", "relogin_bg_unconfirmed");
                res.put("skipReason", "relogin_bg_unconfirmed");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
                res.put("guardRelease", "foreground_log_or_status_or_next_station_day");
                appendDiagLog(ctx, "bg-relogin", dispName, 0, "已有未确认提交守卫，后台重登不重复执行；守卫释放：前台补核流水/状态证实已签或未签、或跨站日过期");
                return;
            }
            String attemptKey = (sessionRecovery ? "relogin_session_attempt|" : "relogin_exec_attempt|") + acctKey + "|" + guardDayStr;
            int attempts = nativePrefs(ctx).getInt(attemptKey, 0);
            if (attempts >= (sessionRecovery ? 3 : 2)) {
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", "relogin_bg_capped");
                res.put("skipReason", "relogin_bg_capped");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
                appendDiagLog(ctx, "bg-relogin", dispName, 0,
                        "今日后台重登已达 " + attempts + " 次上限，留 pending 前台处理");
                return;
            }
            long guardNow = System.currentTimeMillis();
            boolean guardPrefOk = sessionRecovery || guardPrefKey.length() == 0
                    || nativePrefs(ctx).edit().putLong(guardPrefKey, guardNow).commit();
            boolean guardCredOk = true;
            if (!sessionRecovery && credKey != null && credKey.length() > 0) {
                JSONObject guardPatch = new JSONObject();
                guardPatch.put("ckSubmittedAt", guardNow);
                guardPatch.put("ckSubmittedDay", guardDayStr);
                JSONObject committedGuard = patchStoreCredFieldsCas(ctx, credKey, guardPatch, null, expectedCredRef[0]);
                if (committedGuard != null) {
                    expectedCredRef[0] = new JSONObject(committedGuard.toString());
                    if (cred != null) {
                        cred.put("ckSubmittedAt", guardNow);
                        cred.put("ckSubmittedDay", guardDayStr);
                    }
                } else {
                    guardCredOk = false;
                }
            }
            if (!guardPrefOk || !guardCredOk) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                appendDiagLogEx(ctx, "ERR", "bg-relogin", dispName, 0,
                        "防重守卫落盘未确认，中止后台重登", false);
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", "relogin_bg_session");
                res.put("skipReason", "relogin_bg_session");
                res.put("pageModePending", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
                return;
            }
            nativePrefs(ctx).edit().putInt(attemptKey, attempts + 1).commit();
            Double beforeBal = res.optBoolean("refOk", false) && res.has("balance") && !res.isNull("balance")
                    ? Double.valueOf(res.optDouble("balance")) : null;
            boolean baselineFromPrev = false;
            if (beforeBal == null && req.has("prevBalance") && !req.isNull("prevBalance")) {
                // 基线失效（会话过期读不到新鲜余额正是重登原因）：用上次
                // 已知余额作 delta 基线，二次确认+文案披露其他入账污染。
                beforeBal = Double.valueOf(req.optDouble("prevBalance"));
                baselineFromPrev = true;
            }
            String credUidPre = cred != null ? cred.optString("webUserId", cred.optString("userId", "")) : "";
            JSONObject exec = BgReloginExecutor.execute(ctx, st, acctKey, acctId, deadlineMs, credUidPre);
            String skippedReason = exec != null ? exec.optString("skipped", "") : "";
            if (skippedReason.length() > 0) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                int curAttempts = nativePrefs(ctx).getInt(attemptKey, 0);
                if (curAttempts > 0) nativePrefs(ctx).edit().putInt(attemptKey, curAttempts - 1).commit();
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", skippedReason);
                res.put("skipReason", skippedReason);
                res.put("pageModePending", true);
                if ("relogin_bg_proxy".equals(skippedReason) || "page_exec_proxy".equals(skippedReason)) res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
                appendDiagLog(ctx, "bg-relogin", dispName, 0,
                        "[" + skippedReason + "] 后台重登未执行，留 pending");
                return;
            }
            String stage = exec != null ? exec.optString("stage", "") : "";
            JSONObject oauthCb = exec != null ? exec.optJSONObject("oauthCb") : null;
            String execUid = exec != null ? exec.optString("userId", "") : "";
            String credUid = credUidPre;
            boolean identityBindable = exec != null && exec.optBoolean("identityBindable", false)
                    && "done".equals(stage) && execUid.length() > 0 && credUid.length() == 0;
            boolean identityVerified = exec != null && exec.optBoolean("identityVerified", false)
                    && "done".equals(stage) && execUid.length() > 0
                    && (identityBindable || execUid.equals(credUid));
            // checked_in 只认 done+身份核实后的 OAuth 回调，半途回调不算。
            boolean checkedInCb = "done".equals(stage) && identityVerified
                    && oauthCb != null && oauthCb.optBoolean("checked_in", false);
            boolean identityMismatch = "done".equals(stage) && !identityVerified;
            if (identityMismatch) {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("ckSubmittedAt", guardNow);
                res.put("reasonCode", "relogin_bg_unconfirmed");
                res.put("skipReason", "relogin_bg_unconfirmed");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
                res.put("guardRelease", "foreground_log_or_status_or_next_station_day");
                appendDiagLogEx(ctx, "WARN", "bg-relogin", dispName, 0,
                        "后台重登身份未核实（execUid空=" + (execUid.length() == 0)
                                + " credUid空=" + (credUid.length() == 0)
                                + " 不一致=" + (execUid.length() > 0 && credUid.length() > 0 && !execUid.equals(credUid))
                                + "），不写凭据不落戳，会话已回滚；前台登录一次绑定身份后后台才落戳", false);
                return;
            }
            // done 凭据回收 CAS（令牌轮换防陈旧 refresh 吊销）：身份核实
            // 后才写，credUid 空绝不把未知账号凭据绑到本账号。
            if (identityVerified && credKey != null && credKey.length() > 0) {
                JSONObject lsPatch = new JSONObject();
                String capTok = exec.optString("token", "");
                String capRef = exec.optString("refresh", "");
                String capBearer = exec.optString("bearer", "");
                String capUserRaw = exec.optString("user", "");
                if (capTok.length() > 0) lsPatch.put("webToken", capTok);
                if (capRef.length() > 0) lsPatch.put("webRefresh", capRef);
                if (capBearer.length() > 0) lsPatch.put("webAccessToken", capBearer);
                if (capUserRaw.length() > 0) lsPatch.put("webUserRaw", capUserRaw);
                if (execUid.length() > 0) lsPatch.put("webUserId", execUid);
                if (lsPatch.length() > 0) {
                    JSONObject committedLs = patchStoreCredFieldsCas(ctx, credKey, lsPatch, null, expectedCredRef[0]);
                    if (committedLs != null) {
                        expectedCredRef[0] = new JSONObject(committedLs.toString());
                        String lsOrigSync = originOfUrl(st.optString("siteUrl", st.optString("url", "")));
                        syncBgAcctLsFromCred(ctx, lsOrigSync, acctKey, committedLs);
                        if (cred != null) {
                            Iterator<String> lIt = lsPatch.keys();
                            while (lIt.hasNext()) {
                                String k = lIt.next();
                                cred.put(k, lsPatch.opt(k));
                            }
                        }
                    }
                }
            }
            // 证据：checked_in 回调，或刷新余额 delta（二次确认上涨持续）。
            boolean evidence = checkedInCb;
            double deltaAmt = 0.0;
            String res2Outcome = "";
            boolean res2PageExecTask = false;
            if (!evidence && identityVerified) {
                JSONObject req2 = new JSONObject(req.toString());
                req2.put("doCheckin", sessionRecovery && req.optBoolean("doCheckin", false));
                req2.put("reloginCkBg", false);
                req2.put("sessionRecovery", false);
                req2.put("doProbeKey", false);
                req2.put("doRefresh", true);
                // req2 注入本次重登新凭据+新鲜 cookie，否则刷新仍用旧
                // 过期令牌，余额读不到、delta 证据链断裂。
                String capTok2 = exec.optString("token", "");
                String capRef2 = exec.optString("refresh", "");
                String capBearer2 = exec.optString("bearer", "");
                if (capTok2.length() > 0) req2.put("webToken", capTok2);
                if (capRef2.length() > 0) req2.put("webRefresh", capRef2);
                if (capBearer2.length() > 0) req2.put("webAccessToken", capBearer2);
                if (execUid.length() > 0) req2.put("userId", execUid);
                String siteOrig2 = originOfUrl(st.optString("siteUrl", st.optString("url", "")));
                String freshCk = readCookieHeaderForAcct(ctx, siteOrig2, acctKey, false);
                if (freshCk != null && freshCk.length() > 0) req2.put("cookie", freshCk);
                long verifyDeadline = System.currentTimeMillis() + 25000L;
                if (deadlineMs > 0L) verifyDeadline = Math.min(verifyDeadline, deadlineMs);
                req2.put("deadlineMs", verifyDeadline);
                if (beforeBal != null) req2.put("prevBalance", beforeBal.doubleValue());
                JSONObject res2 = RustCoreBridge.bgSyncAccount(req2, waCb);
                if (res2 != null) {
                    JSONObject patch2 = res2.optJSONObject("credPatch");
                    if (patch2 != null && patch2.length() > 0) {
                        JSONObject mergedPatch = res.optJSONObject("credPatch");
                        if (mergedPatch == null) mergedPatch = new JSONObject();
                        Iterator<String> pIt = patch2.keys();
                        while (pIt.hasNext()) {
                            String k = pIt.next();
                            mergedPatch.put(k, patch2.opt(k));
                        }
                        res.put("credPatch", mergedPatch);
                        // 立即 CAS 落盘（bgSyncAccountViaRust 主落盘段在 mergeBgReloginExec 之前已执行）
                        try {
                            JSONObject committedP2 = patchStoreCredFieldsCas(ctx, credKey, patch2, null, expectedCredRef[0]);
                            if (committedP2 != null) {
                                expectedCredRef[0] = new JSONObject(committedP2.toString());
                                if (cred != null) {
                                    Iterator<String> pIt2 = patch2.keys();
                                    while (pIt2.hasNext()) {
                                        String k2 = pIt2.next();
                                        if (committedP2.has(k2)) cred.put(k2, committedP2.opt(k2));
                                    }
                                    if (committedP2.has("credGen")) cred.put("credGen", committedP2.optLong("credGen", 0L));
                                }
                            }
                        } catch (Throwable ignoredP2) {}
                    }
                    JSONArray sc2 = res2.optJSONArray("setCookies");
                    if (sc2 != null && sc2.length() > 0) {
                        JSONArray mergedSc = res.optJSONArray("setCookies");
                        if (mergedSc == null) mergedSc = new JSONArray();
                        for (int i = 0; i < sc2.length(); i++) mergedSc.put(sc2.opt(i));
                        res.put("setCookies", mergedSc);
                        if (acctKey != null && acctKey.length() > 0) {
                            try { persistBgSetCookies(ctx, st, siteOrig2, acctKey, false, false, sc2); }
                            catch (Throwable ignoredSc2) {}
                        }
                    }
                    String oc2 = res2.optString("checkinOutcome", "");
                    res2Outcome = oc2;
                    if (res2.optBoolean("pageExecTask", false)) {
                        res2PageExecTask = true;
                        res.put("pageExecTask", true);
                    }
                    for (String dk : new String[]{"deltaUsd", "deltaCny", "deltaPoints", "ckSubmittedAt", "checkinConfirmPending"}) {
                        if (res2.has(dk) && !res2.isNull(dk)) res.put(dk, res2.opt(dk));
                    }
                    if ("done".equals(oc2) || "already".equals(oc2)) evidence = true;
                    Double afterBal = res2.has("balance") && !res2.isNull("balance")
                            ? Double.valueOf(res2.optDouble("balance")) : null;
                    if (!evidence && beforeBal != null && afterBal != null
                            && BgPageExecLogic.deltaCredited(beforeBal, afterBal, null)) {
                        // 二次余额确认只刷余额、绝不再触发 doCheckin（防重复 POST 签到）
                        JSONObject reqConfirm = new JSONObject(req2.toString());
                        reqConfirm.put("doCheckin", false);
                        JSONObject res3 = RustCoreBridge.bgSyncAccount(reqConfirm, waCb);
                        Double confirmBal = res3 != null && res3.has("balance") && !res3.isNull("balance")
                                ? Double.valueOf(res3.optDouble("balance")) : null;
                        if (BgPageExecLogic.deltaCredited(beforeBal, confirmBal, null)) {
                            evidence = true;
                            deltaAmt = confirmBal.doubleValue() - beforeBal.doubleValue();
                            res.put("balance", confirmBal.doubleValue());
                            res.put("refOk", true);
                        }
                    } else if (afterBal != null && res2.optBoolean("refOk", false)) {
                        res.put("balance", afterBal.doubleValue());
                        res.put("refOk", true);
                    }
                }
            }
            if (sessionRecovery && "done".equals(stage) && identityVerified) {
                // 会话已恢复：以重登后刷新/签到结果为准，不要求进账证据。
                res.put("expired", false);
                res.put("sessionRecovered", true);
                res.put("checkinMethod", "bg_relogin_exec");
                res.put("pending", false);
                res.put("pageModePending", false);
                String ocSr = res.optString("checkinOutcome", "");
                // req2 结果已在上方合并 balance/refOk；保留 already 口径并写回 delta 进账。
                if (evidence) {
                    res.put("checkinOutcome", "already".equals(res2Outcome) ? "already" : "done");
                    res.put("reasonCode", "session_recovered");
                    res.put("skipReason", "session_recovered");
                    if (deltaAmt > 0.0001 && !res.has("deltaUsd") && !res.has("deltaCny") && !res.has("deltaPoints")) {
                        if (isPointsStation(st)) res.put("deltaPoints", deltaAmt);
                        else if (st.optBoolean("voCny", false)) res.put("deltaCny", deltaAmt);
                        else if (!isTokensStation(st)) res.put("deltaUsd", deltaAmt);
                    }
                } else if (res2PageExecTask) {
                    res.put("checkinOutcome", "manual");
                    res.put("reasonCode", "session_recovered");
                    res.put("skipReason", "session_recovered");
                } else if ("expired".equals(ocSr) || "manual".equals(ocSr) || ocSr.length() == 0) {
                    res.put("checkinOutcome", res.optBoolean("refOk", false) ? "retry" : "manual");
                    res.put("reasonCode", "session_recovered");
                    res.put("skipReason", "session_recovered");
                    res.put("pending", !res.optBoolean("refOk", false));
                }
                appendDiagLog(ctx, "bg-relogin", dispName, 0,
                        "[session_recovered] 后台自动重登已恢复会话 refOk="
                                + res.optBoolean("refOk", false) + " outcome="
                                + res.optString("checkinOutcome", ""));
                return;
            }
            // 登录算签到全覆盖：身份核实的真重登即算成功（freegg/AgentRouter
            // GitHub 等），不要求 delta/checked_in 证据，金额不编数。
            if (!sessionRecovery && "done".equals(stage) && identityVerified) evidence = true;
            boolean crossDay = !guardDayStr.equals(stationDayAt(System.currentTimeMillis(),
                    clampClockOffsetMs(st.optLong("srvClockOffsetMs", 0L)), parseTzOffsetMin(st)));
            if (evidence && !crossDay) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                res.put("checkinOutcome", "done");
                res.put("reasonCode", "relogin_bg_done");
                res.put("skipReason", "relogin_bg_done");
                res.put("pageModePending", false);
                res.put("pending", false);
                res.put("checkinMethod", "bg_relogin_exec");
                if (deltaAmt > 0.0001) {
                    if (isPointsStation(st)) res.put("deltaPoints", deltaAmt);
                    else if (st.optBoolean("voCny", false)) res.put("deltaCny", deltaAmt);
                    else if (!isTokensStation(st)) res.put("deltaUsd", deltaAmt);
                }
                nativePrefs(ctx).edit().remove("reloginNoEvidence|" + acctKey).commit();
                res.put("evidenceKind", checkedInCb ? "checked_in" : (deltaAmt > 0.0001 ? "delta" : "relogin"));
                if (!checkedInCb) res.put("deltaUncertain", true);
                appendDiagLog(ctx, "bg-relogin", dispName, 0,
                        "[relogin_bg_done] 后台重登签到完成 evidence="
                                + (checkedInCb ? "checked_in" : "delta")
                                + (baselineFromPrev ? " baseline=prevBalance" : "")
                                + (deltaAmt > 0 ? " amount=" + deltaAmt : "")
                                + (!checkedInCb ? "（余额上涨按签到进账记，如今日有充值/其他入账请核对流水）" : ""));
                return;
            }
            if ("done".equals(stage)) {
                // 已重登但无进账证据：保留守卫不重复重登，pending 明示未确认。
                // 无 checked_in 站不天天 pending 通知：连续 2 天无证据后
                // 降噪（仍不假标 done、守卫同日保留、前台可补核流水），
                // 后台仍每日真重登，只是 不再天天弹 pending。
                String noEvKey = "reloginNoEvidence|" + acctKey;
                String noEvRaw = nativePrefs(ctx).getString(noEvKey, "");
                int noEvCount = 1;
                if (noEvRaw != null && noEvRaw.contains(":")) {
                    String[] noEvParts = noEvRaw.split(":", 2);
                    if (!guardDayStr.equals(noEvParts[0])) {
                        try { noEvCount = Integer.parseInt(noEvParts[1]) + 1; } catch (Exception ignoredNoEv) {}
                    } else {
                        try { noEvCount = Integer.parseInt(noEvParts[1]); } catch (Exception ignoredNoEv2) {}
                    }
                }
                nativePrefs(ctx).edit().putString(noEvKey, guardDayStr + ":" + noEvCount).commit();
                boolean quietPending = noEvCount >= 2;
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("ckSubmittedAt", guardNow);
                res.put("reasonCode", "relogin_bg_unconfirmed");
                res.put("skipReason", "relogin_bg_unconfirmed");
                res.put("pageModePending", !quietPending);
                res.put("pageModeTerminal", true);
                res.put("pending", !quietPending);
                res.put("checkinMethod", "bg_relogin_exec");
                res.put("guardRelease", "foreground_log_or_status_or_next_station_day");
                appendDiagLog(ctx, "bg-relogin", dispName, 0,
                        "[relogin_bg_unconfirmed] 后台已重登但未核实到进账/checked_in，保留守卫不重复重登；"
                                + "守卫释放：前台补核流水/状态证实已签或未签、或跨站日过期；"
                                + "无证据连续天数=" + noEvCount + (quietPending ? "，已降噪不天天 pending（仍未标已签）" : ""));
                return;
            }
            // human：人机/2FA/密码/超时。登录未完成、签到未提交，清守卫；
            // pending 通知明示今日未签，尝试上限防空转。
            clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
            String humanReason = exec != null ? exec.optString("reason", "") : "";
            String reason = ("timeout".equals(humanReason) || "net-error".equals(humanReason)
                    || "queue_timeout".equals(humanReason))
                    ? "relogin_bg_timeout" : "relogin_bg_human";
            res.put("checkinOutcome", "manual");
            res.put("reasonCode", reason);
            res.put("skipReason", reason);
            res.put("pageModePending", true);
            res.put("pageModeTerminal", true);
            res.put("pending", true);
            res.put("checkinMethod", "bg_relogin_exec");
            appendDiagLog(ctx, "bg-relogin", dispName, 0,
                    "[" + reason + "] 后台重登未完成（" + humanReason + "），今日未签到，pending 通知明示");
        } catch (Throwable t) {
            try {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("reasonCode", "relogin_bg_unconfirmed");
                res.put("skipReason", "relogin_bg_unconfirmed");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_relogin_exec");
            } catch (Exception ignored) {}
            appendDiagLogEx(ctx, "ERR", "bg-relogin", st.optString("name", ""), 0,
                    "后台重登合并异常，标 ambiguous pending：" + formatThrowableBrief(t), false);
        }
    }

    /**
     * Phase2 TierB：后台 api 型站型包真执行。仅原生同步且验签/社区哈希
     * 通过、bgAllowed 的包；守卫 write-ahead 先落，ambiguous 不重提；
     * done 须余额 delta 独立核验（证据 App 独立裁定），already 认状态预检；
     * absent 回传 spInvalidated 失效信号。降级包后台关。
     */
    private static void mergeBgStationPackApi(Context ctx, JSONObject st, JSONObject cred,
                                              String credKey, String acctKey, long deadlineMs,
                                              JSONObject req, JSONObject res,
                                              String guardPrefKey, String guardDayStr, long guardTs,
                                              JSONObject[] expectedCredRef,
                                              RustCoreBridge.TokenPersistCallback waCb) {
        try {
            if (res == null || st == null || !req.optBoolean("doCheckin", false)) return;
            JSONObject plugin = st.optJSONObject("plugin");
            if (plugin == null) return;
            // TierB bgAllowed 判断源统一原生同步表：JS plugin 只提供 id，
            // mode/bgAllowed/downgraded 以同步条目为准（下方 entry 复核）。
            StationPackNative.applyNativeBgState(ctx, st);
            if (!"api".equals(plugin.optString("mode", ""))) return;
            if (!plugin.optBoolean("bgAllowed", false)
                    || plugin.optBoolean("downgraded", true)) return;
            String outcome0 = res.optString("checkinOutcome", "");
            if ("done".equals(outcome0) || "already".equals(outcome0) || "site_disabled".equals(outcome0)) return;
            if (res.optBoolean("ckAmbiguousManual", false)
                    || res.optBoolean("ckAbortedAmbiguous", false)) return;
            long nowMs = System.currentTimeMillis();
            if (guardTs > 0L && (nowMs - guardTs) < 26L * 60L * 60L * 1000L) return;
            String packId = plugin.optString("id", "");
            JSONObject entry = StationPackNative.findSyncedPack(ctx, packId);
            if (entry == null || !entry.optBoolean("bgAllowed", false)
                    || entry.optBoolean("downgraded", true)) return;
            JSONObject pack = entry.optJSONObject("pack");
            if (pack == null) return;
            String siteOrigin = originOfUrl(st.optString("siteUrl", st.optString("url", "")));
            if (siteOrigin.length() == 0 || !siteOrigin.startsWith("https://")) return;
            String dispName = st.optString("name", "");

            // spec 声明（与 JS spRequestSpec 同形）供原生取值
            JSONObject spec = new JSONObject();
            spec.put("packId", packId);
            spec.put("downgraded", false);
            JSONArray originsArr = new JSONArray();
            originsArr.put(siteOrigin);
            spec.put("stationOrigins", originsArr);
            JSONObject authDecl = new JSONObject();
            JSONObject vars = pack.optJSONObject("auth") != null
                    ? pack.optJSONObject("auth").optJSONObject("vars") : null;
            if (vars != null) {
                Iterator<String> vit = vars.keys();
                while (vit.hasNext()) {
                    String vn = vit.next();
                    JSONObject vd = vars.optJSONObject(vn);
                    if (vd == null) continue;
                    JSONObject decl = new JSONObject();
                    decl.put("source", vd.optString("source", ""));
                    decl.put("key", vd.optString("key", ""));
                    decl.put("optional", "session".equals(vd.optString("source", "")));
                    authDecl.put(vn, decl);
                }
            }
            spec.put("auth", authDecl);
            JSONObject authValues;
            try {
                authValues = StationPackNative.resolveAuthValues(ctx, spec, acctKey);
            } catch (StationPackNative.SpException e) {
                // 缺值 fail-closed：未提交，不落守卫
                appendDiagLog(ctx, "bg-sp", dispName, 0,
                        "站型包后台取值未过（" + e.code + "），未提交");
                return;
            }

            // write-ahead 守卫（与页面执行同口径）
            long guardNow = System.currentTimeMillis();
            boolean guardPrefOk = guardPrefKey.length() == 0
                    || nativePrefs(ctx).edit().putLong(guardPrefKey, guardNow).commit();
            boolean guardCredOk = true;
            if (credKey != null && credKey.length() > 0) {
                JSONObject guardPatch = new JSONObject();
                guardPatch.put("ckSubmittedAt", guardNow);
                guardPatch.put("ckSubmittedDay", guardDayStr);
                JSONObject committedGuard = patchStoreCredFieldsCas(
                        ctx, credKey, guardPatch, null, expectedCredRef[0]);
                if (committedGuard != null) {
                    expectedCredRef[0] = new JSONObject(committedGuard.toString());
                    if (cred != null) {
                        cred.put("ckSubmittedAt", guardNow);
                        cred.put("ckSubmittedDay", guardDayStr);
                    }
                } else {
                    guardCredOk = false;
                }
            }
            if (!guardPrefOk || !guardCredOk) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                appendDiagLogEx(ctx, "ERR", "bg-sp", dispName, 0,
                        "站型包后台守卫落盘未确认，中止执行未提交", false);
                return;
            }

            JSONObject payload = new JSONObject();
            payload.put("pack", pack);
            payload.put("origin", siteOrigin);
            JSONObject origins = new JSONObject();
            origins.put("site", siteOrigin);
            String apiOrig = originOfUrl(st.optString("apiHost", ""));
            if (apiOrig.length() > 0) origins.put("api", apiOrig);
            String webOrig = originOfUrl(st.optString("webUrl", ""));
            if (webOrig.length() > 0) origins.put("auth", webOrig);
            payload.put("origins", origins);
            payload.put("authValues", authValues);
            payload.put("cookie", StationPackNative.cookieHeader(ctx, siteOrigin, acctKey));
            payload.put("proxySpec", RustCoreBridge.resolveProxySpec(ctx, st.optString("siteUrl", siteOrigin)));
            payload.put("downgraded", false);
            String verdictJson = RustCoreBridge.invoke(
                    "stationpack_run_api", payload.toString());
            JSONObject verdict = new JSONObject(verdictJson);
            String outcome = verdict.optString("outcome", "ambiguous");
            boolean submitted = verdict.optBoolean("submitted", true);
            res.put("plugin", plugin);
            res.put("checkinMethod", "bg_stationpack_api");

            if ("already".equals(outcome)) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                res.put("checkinOutcome", "already");
                res.put("pending", false);
                res.put("pageModePending", false);
                return;
            }
            if ("absent".equals(outcome)) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                res.put("spInvalidated", true);
                JSONObject invPlugin = new JSONObject(plugin.toString());
                invPlugin.put("invalidated", true);
                res.put("plugin", invPlugin);
                appendDiagLog(ctx, "bg-sp", dispName, 0,
                        "站型包接口失效（absent），回传失效信号，未提交");
                return;
            }
            if ("expired".equals(outcome)) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                res.put("expired", true);
                return;
            }
            if ("blocked".equals(outcome) && !submitted) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                appendDiagLog(ctx, "bg-sp", dispName, 0,
                        "站型包后台被拦（" + verdict.optString("error", "blocked")
                                + "），未提交");
                return;
            }
            if ("ok".equals(outcome)) {
                // 证据独立裁定：余额 delta 核验，不过不落 done、守卫保留
                Double beforeBal = res.optBoolean("refOk", false)
                        && res.has("balance") && !res.isNull("balance")
                        ? Double.valueOf(res.optDouble("balance")) : null;
                boolean credited = false;
                double spVerifiedDelta = 0.0;
                if (beforeBal != null) {
                    JSONObject req2 = new JSONObject(req.toString());
                    req2.put("doCheckin", false);
                    req2.put("doProbeKey", false);
                    req2.put("doRefresh", true);
                    long verifyDeadline = System.currentTimeMillis() + 25000L;
                    if (deadlineMs > 0L) verifyDeadline = Math.min(verifyDeadline, deadlineMs);
                    req2.put("deadlineMs", verifyDeadline);
                    req2.put("prevBalance", beforeBal.doubleValue());
                    JSONObject res2 = RustCoreBridge.bgSyncAccount(req2, waCb);
                    if (res2 != null && res2.has("balance") && !res2.isNull("balance")) {
                        double after = res2.optDouble("balance");
                        double rawReward = verdict.optDouble("reward", 0);
                        double rewardScale = 1.0;
                        JSONObject metricsObj = pack.optJSONObject("metrics");
                        JSONObject balMeta = metricsObj != null ? metricsObj.optJSONObject("balance") : null;
                        if (balMeta != null) {
                            double sc = balMeta.optDouble("scale", 1.0);
                            if (sc > 0.0 && !Double.isNaN(sc) && !Double.isInfinite(sc)) rewardScale = sc;
                        }
                        double reward = rawReward > 0.0 ? (rawReward * rewardScale) : 0.0;
                        credited = BgPageExecLogic.deltaCredited(beforeBal,
                                Double.valueOf(after),
                                reward > 0 ? Double.valueOf(reward) : null);
                        if (credited) {
                            double d0 = after - beforeBal.doubleValue();
                            spVerifiedDelta = d0 > 0.0001 ? d0 : Math.max(0.0, reward);
                        }
                        res.put("balance", after);
                        res.put("refOk", res2.optBoolean("refOk", false));
                    }
                }
                if (credited) {
                    clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                    res.put("checkinOutcome", "done");
                    res.put("pending", false);
                    res.put("pageModePending", false);
                    double rawSpAmt = verdict.optDouble("reward", 0);
                    double spScale = 1.0;
                    JSONObject spMetrics = pack.optJSONObject("metrics");
                    JSONObject spBalMeta = spMetrics != null ? spMetrics.optJSONObject("balance") : null;
                    if (spBalMeta != null) {
                        double sc2 = spBalMeta.optDouble("scale", 1.0);
                        if (sc2 > 0.0 && !Double.isNaN(sc2) && !Double.isInfinite(sc2)) spScale = sc2;
                    }
                    double spAmt = spVerifiedDelta > 0.0001 ? spVerifiedDelta : (rawSpAmt > 0.0 ? rawSpAmt * spScale : 0.0);
                    if (spAmt > 0.0001) {
                        if (isPointsStation(st)) res.put("deltaPoints", spAmt);
                        else if (st.optBoolean("voCny", false)) res.put("deltaCny", spAmt);
                        else if (!isTokensStation(st)) res.put("deltaUsd", spAmt);
                    }
                } else {
                    res.put("checkinOutcome", "manual");
                    res.put("ckAmbiguousManual", true);
                    res.put("ckSubmittedAt", guardNow);
                    res.put("reasonCode", "sp_unverified");
                    res.put("pending", true);
                    appendDiagLog(ctx, "bg-sp", dispName, 0,
                            "站型包后台已提交但余额未核实进账，保留守卫不重提");
                }
                return;
            }
            // ambiguous：保留守卫不重提
            res.put("checkinOutcome", "manual");
            res.put("ckAmbiguousManual", true);
            res.put("ckSubmittedAt", guardNow);
            res.put("reasonCode", "sp_ambiguous");
            res.put("pending", true);
        } catch (Throwable t) {
            appendDiagLogEx(ctx, "WARN", "bg-sp", st.optString("name", ""), 0,
                    "站型包后台执行异常，结果未知保留守卫: "
                            + formatThrowableBrief(t), false);
            try {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("pending", true);
            } catch (Exception ignored) {}
        }
    }

    private static void mergeBgPageExec(Context ctx, JSONObject st, JSONObject cred,
                                        String credKey, String acctKey, boolean allowCmFallback,
                                        boolean allowApiCmFallback,
                                        long deadlineMs, JSONObject req, JSONObject res,
                                        String guardPrefKey, String guardDayStr, long guardTs,
                                        JSONObject[] expectedCredRef,
                                        RustCoreBridge.TokenPersistCallback waCb) {
        try {
            if (res == null || !res.optBoolean("pageExecTask", false)) return;
            if (!req.optBoolean("doCheckin", false)) return;
            res.remove("pageExecTask");
            // TierA bgAllowed/unsupported 判断源统一原生同步表。
            StationPackNative.applyNativeBgState(ctx, st);
            // Phase2：站型包含未支持页面原语时后台不执行点击，显式 manual 未提交。
            if (BgPageExecLogic.pluginUnsupportedBlocks(st)) {
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", "sp_unsupported_primitive");
                res.put("skipReason", "sp_unsupported_primitive");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_stationpack_page");
                JSONObject spPlugin = st.optJSONObject("plugin");
                if (spPlugin != null) res.put("plugin", spPlugin);
                appendDiagLog(ctx, "bg-sp", st.optString("name", ""), 0,
                        "站型包含未支持页面原语，后台未执行、未提交，留前台处理");
                return;
            }
            String dispName = st.optString("name", "");
            long nowMs = System.currentTimeMillis();
            // 已有未确认提交守卫：绝不重开页面重提（ambiguous 不重发）。
            if (guardTs > 0L && (nowMs - guardTs) < 26L * 60L * 60L * 1000L) {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("ckSubmittedAt", guardTs);
                res.put("reasonCode", "ambiguous_guard_pending");
                res.put("skipReason", "ambiguous_guard_pending");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_page_exec");
                appendDiagLog(ctx, "bg-page", dispName, 0, "已有未确认提交守卫，后台页面签到不重提，留待确认");
                return;
            }
            String attemptKey = "page_exec_attempt|" + acctKey + "|" + guardDayStr;
            int attempts = nativePrefs(ctx).getInt(attemptKey, 0);
            if (!BgPageExecLogic.attemptAllowed(attempts)) {
                if (tryBgApiFallback(ctx, st, cred, credKey, acctKey, allowCmFallback, allowApiCmFallback, deadlineMs, req, res,
                        "page_exec_capped", expectedCredRef, waCb)) return;
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", "page_exec_capped");
                res.put("skipReason", "page_exec_capped");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_page_exec");
                appendDiagLog(ctx, "bg-page", dispName, 0,
                        "今日后台页面真执行已达 " + attempts + " 次上限，留 pending 前台处理");
                return;
            }
            // write-ahead：点击前先落守卫（prefs + cred 同步 commit），进程被杀也不双点。
            long guardNow = System.currentTimeMillis();
            boolean guardPrefOk = guardPrefKey.length() == 0
                    || nativePrefs(ctx).edit().putLong(guardPrefKey, guardNow).commit();
            boolean guardCredOk = true;
            if (credKey != null && credKey.length() > 0) {
                JSONObject guardPatch = new JSONObject();
                guardPatch.put("ckSubmittedAt", guardNow);
                guardPatch.put("ckSubmittedDay", guardDayStr);
                JSONObject committedGuard = patchStoreCredFieldsCas(ctx, credKey, guardPatch, null, expectedCredRef[0]);
                if (committedGuard != null) {
                    expectedCredRef[0] = new JSONObject(committedGuard.toString());
                    if (cred != null) {
                        cred.put("ckSubmittedAt", guardNow);
                        cred.put("ckSubmittedDay", guardDayStr);
                    }
                } else {
                    guardCredOk = false;
                }
            }
            if (!guardPrefOk || !guardCredOk) {
                // 未实际提交：清掉已落盘的那一半守卫，绝不留盲拦残留。
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                // 守卫落盘未确认绝不点击：前台守卫看不见 = 双提交风险。
                appendDiagLogEx(ctx, "ERR", "bg-page", dispName, 0,
                        "防重守卫落盘未确认（pref=" + guardPrefOk + " cred=" + guardCredOk + "），中止后台页面执行", false);
                // 守卫落盘失败不降级接口：前台守卫看不见时接口提交同样
                // 有双提风险，排除该降级出口，只留 pending 前台处理。
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", "page_exec_session");
                res.put("skipReason", "page_exec_session");
                res.put("pageModePending", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_page_exec");
                return;
            }
            nativePrefs(ctx).edit().putInt(attemptKey, attempts + 1).commit();
            JSONObject act = BgPageActExecutor.execute(ctx, st, cred, acctKey,
                    !allowCmFallback, deadlineMs);
            String skippedReason = act != null ? act.optString("skipped", "") : "";
            if (skippedReason.length() > 0) {
                // 未真执行（前台活跃/代理/切槽未确认等）：清守卫、退次数，pending 回落通知。
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
                int curAttempts = nativePrefs(ctx).getInt(attemptKey, 0);
                if (curAttempts > 0) nativePrefs(ctx).edit().putInt(attemptKey, curAttempts - 1).commit();
                res.put("checkinOutcome", "manual");
                res.put("reasonCode", skippedReason);
                res.put("skipReason", skippedReason);
                res.put("pageModePending", true);
                if ("relogin_bg_proxy".equals(skippedReason) || "page_exec_proxy".equals(skippedReason)) res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_page_exec");
                appendDiagLog(ctx, "bg-page", dispName, 0,
                        "[" + skippedReason + "] 后台页面签到未执行，留 pending 前台处理");
                tryBgApiFallback(ctx, st, cred, credKey, acctKey, allowCmFallback, allowApiCmFallback, deadlineMs, req, res,
                        skippedReason, expectedCredRef, waCb);
                return;
            }
            JSONObject verdict = BgPageExecLogic.mapResult(act, st.optDouble("quotaPerUnit", 500000.0));
            String outcome = verdict.optString("outcome", "manual");
            String reason = verdict.optString("reasonCode", "page_exec_mismatch");
            boolean pending = verdict.optBoolean("pageModePending", true);
            boolean ambiguous = verdict.optBoolean("ambiguous", false);
            if (ambiguous && act != null && (act.optBoolean("timeout", false)
                    || act.optBoolean("cancelled", false) || act.optBoolean("aborted", false))) {
                // abort→ambiguous 标记落 res，降级决策与通知链都认。
                res.put("ckAbortedAmbiguous", true);
            }
            boolean clearGuard = verdict.optBoolean("clearGuard", false);
            double amount = verdict.optDouble("amount", 0.0);
            // 路径失效自动重学（后台）：学到的按钮失效且明确未点击时，
            // 同轮剥离 learned 配置走通用发现重试一次；成功即静默签到，
            // 前台下次打开再学回新路径。手填/点选配置不剥离。
            if ("manual".equals(outcome) && "page_exec_mismatch".equals(reason)
                    && act != null && !act.optBoolean("clicked", false)
                    && ("learned".equals(st.optString("ckBtnTextSrc", ""))
                        || "learned".equals(st.optString("ckAnchorKwSrc", "")))) {
                try {
                    JSONObject genericSt = new JSONObject(st.toString());
                    genericSt.remove("ckBtnSelector");
                    genericSt.remove("ckBtnText");
                    genericSt.remove("ckBtnTextSrc");
                    genericSt.remove("ckBtnAnchor");
                    genericSt.remove("ckAnchorKwSrc");
                    genericSt.remove("ckSteps");
                    genericSt.remove("ckFramePath");
                    JSONObject act2 = BgPageActExecutor.execute(ctx, genericSt, cred, acctKey,
                            !allowCmFallback, deadlineMs);
                    if (act2 != null && act2.optString("skipped", "").length() == 0) {
                        JSONObject verdict2 = BgPageExecLogic.mapResult(act2,
                                st.optDouble("quotaPerUnit", 500000.0));
                        String outcome2 = verdict2.optString("outcome", "manual");
                        // 重试只要已点击/ambiguous 原样采纳判定保留守卫，
                        // 绝不丢弃后回落 manual/API 双提。
                        if ("done".equals(outcome2) || "already".equals(outcome2)
                                || verdict2.optBoolean("needsBalanceVerify", false)
                                || act2.optBoolean("clicked", false)
                                || (act2.optBoolean("cancelled", false)
                                    && !act2.optBoolean("preClick", false))
                                || verdict2.optBoolean("ambiguous", false)) {
                            act = act2;
                            verdict = verdict2;
                            outcome = outcome2;
                            reason = verdict2.optString("reasonCode", reason);
                            pending = verdict2.optBoolean("pageModePending", pending);
                            ambiguous = verdict2.optBoolean("ambiguous", false);
                            clearGuard = verdict2.optBoolean("clearGuard", false);
                            amount = verdict2.optDouble("amount", 0.0);
                            appendDiagLog(ctx, "bg-page", dispName, 0,
                                    "原签到路径已失效，后台通用发现重试成功 outcome=" + outcome);
                        }
                    }
                } catch (Throwable tRelearn) {
                    // 重试异常结果未知（可能已点击）：ambiguous 保留守卫，
                    // 绝不保持原 manual 判定回落 API 双提。
                    outcome = "manual";
                    reason = "page_exec_unconfirmed";
                    pending = true;
                    ambiguous = true;
                    clearGuard = false;
                    res.put("ckAbortedAmbiguous", true);
                    appendDiagLogEx(ctx, "WARN", "bg-page", dispName, 0,
                            "后台通用发现重试异常，结果未知标 ambiguous 保留守卫不回落接口："
                                    + formatThrowableBrief(tRelearn), false);
                }
            }
            // 余额 delta 核验：基线只认本轮 refOk 新鲜余额，陈旧 prevBalance 不作基线。
            if (verdict.optBoolean("needsBalanceVerify", false)) {
                Double beforeBal = res.optBoolean("refOk", false) && res.has("balance") && !res.isNull("balance")
                        ? Double.valueOf(res.optDouble("balance")) : null;
                if (beforeBal == null && !verdict.optBoolean("netOk", false)) {
                    outcome = "manual";
                    reason = "page_exec_unconfirmed";
                    pending = true;
                    ambiguous = true;
                    clearGuard = false;
                } else if (beforeBal != null) {
                JSONObject req2 = new JSONObject(req.toString());
                req2.put("doCheckin", false);
                req2.put("doProbeKey", false);
                req2.put("doRefresh", true);
                long verifyDeadline = System.currentTimeMillis() + 25000L;
                if (deadlineMs > 0L) verifyDeadline = Math.min(verifyDeadline, deadlineMs);
                req2.put("deadlineMs", verifyDeadline);
                if (beforeBal != null) req2.put("prevBalance", beforeBal.doubleValue());
                JSONObject res2 = RustCoreBridge.bgSyncAccount(req2, waCb);
                if (res2 != null) {
                    JSONObject patch2 = res2.optJSONObject("credPatch");
                    if (patch2 != null && patch2.length() > 0) {
                        JSONObject mergedPatch = res.optJSONObject("credPatch");
                        if (mergedPatch == null) mergedPatch = new JSONObject();
                        Iterator<String> pIt = patch2.keys();
                        while (pIt.hasNext()) {
                            String k = pIt.next();
                            mergedPatch.put(k, patch2.opt(k));
                        }
                        res.put("credPatch", mergedPatch);
                    }
                    JSONArray sc2 = res2.optJSONArray("setCookies");
                    if (sc2 != null && sc2.length() > 0) {
                        JSONArray mergedSc = res.optJSONArray("setCookies");
                        if (mergedSc == null) mergedSc = new JSONArray();
                        for (int i = 0; i < sc2.length(); i++) mergedSc.put(sc2.opt(i));
                        res.put("setCookies", mergedSc);
                    }
                    Double afterBal = res2.has("balance") && !res2.isNull("balance")
                            ? Double.valueOf(res2.optDouble("balance")) : null;
                    Double expectedAmt = amount > 0 ? Double.valueOf(amount) : null;
                    boolean deltaOk = BgPageExecLogic.deltaCredited(beforeBal, afterBal, expectedAmt);
                    if (deltaOk) {
                        // 二次确认上涨持续，防瞬时错账（Rust done 路径同口径）。
                        JSONObject res3 = RustCoreBridge.bgSyncAccount(req2, waCb);
                        Double confirmBal = res3 != null && res3.has("balance") && !res3.isNull("balance")
                                ? Double.valueOf(res3.optDouble("balance")) : null;
                        if (!BgPageExecLogic.deltaCredited(beforeBal, confirmBal, expectedAmt)) {
                            deltaOk = false;
                        } else {
                            afterBal = confirmBal;
                        }
                    }
                    if (deltaOk) {
                        outcome = "done";
                        reason = "page_exec_done";
                        pending = false;
                        ambiguous = false;
                        clearGuard = true;
                        amount = afterBal.doubleValue() - beforeBal.doubleValue();
                        res.put("balance", afterBal.doubleValue());
                        res.put("refOk", true);
                    } else if (res2.optBoolean("expired", false)) {
                        outcome = "expired";
                        reason = "page_exec_relogin";
                        pending = true;
                        ambiguous = true;
                        clearGuard = false;
                        res.put("expired", true);
                    } else if (afterBal != null && res2.optBoolean("refOk", false)) {
                        res.put("balance", afterBal.doubleValue());
                        res.put("refOk", true);
                        if ("done".equals(outcome)) {
                            // successHint 金额未见 delta 进账：降 unconfirmed 不落戳。
                            outcome = "manual";
                            reason = "page_exec_unconfirmed";
                            pending = true;
                            ambiguous = true;
                            clearGuard = false;
                        }
                    } else if ("done".equals(outcome) && !verdict.optBoolean("netOk", false)) {
                        // 余额复核刷新失败/超时：不得默认落 done，降为 unconfirmed 保留守卫。
                        outcome = "manual";
                        reason = "page_exec_unconfirmed";
                        pending = true;
                        ambiguous = true;
                        clearGuard = false;
                    }
                } else if ("done".equals(outcome) && !verdict.optBoolean("netOk", false)) {
                    outcome = "manual";
                    reason = "page_exec_unconfirmed";
                    pending = true;
                    ambiguous = true;
                    clearGuard = false;
                }
                }
            }
            // LS 轮换令牌回收 -> cred CAS（防陈旧 refresh 触发令牌族吊销）。
            JSONObject cap = act != null ? act.optJSONObject("_lsCapture") : null;
            if (cap != null && cred != null) {
                String capUid = cap.optString("userId", "");
                String credUid = cred.optString("webUserId", cred.optString("userId", ""));
                if (capUid.length() > 0 && credUid.length() > 0 && !capUid.equals(credUid)) {
                    appendDiagLogEx(ctx, "WARN", "bg-page", dispName, 0,
                            "LS 回收身份与账号不一致，丢弃回收令牌防串号", false);
                    cap = null;
                }
            }
            if (cap != null && credKey != null && credKey.length() > 0) {
                JSONObject lsPatch = new JSONObject();
                String capTok = cap.optString("token", "");
                String capRef = cap.optString("refresh", "");
                String capBearer = cap.optString("bearer", "");
                String capUserRaw = cap.optString("userRaw", "");
                String capUserId = cap.optString("userId", "");
                if (capTok.length() > 0) lsPatch.put("webToken", capTok);
                if (capRef.length() > 0) lsPatch.put("webRefresh", capRef);
                if (capBearer.length() > 0) lsPatch.put("webAccessToken", capBearer);
                if (capUserRaw.length() > 0) lsPatch.put("webUserRaw", capUserRaw);
                if (capUserId.length() > 0) lsPatch.put("webUserId", capUserId);
                if (lsPatch.length() > 0) {
                    JSONObject committedLs = patchStoreCredFieldsCas(ctx, credKey, lsPatch, null, expectedCredRef[0]);
                    if (committedLs != null) {
                        expectedCredRef[0] = new JSONObject(committedLs.toString());
                        String lsOrigSync = originOfUrl(st.optString("siteUrl", st.optString("url", "")));
                        syncBgAcctLsFromCred(ctx, lsOrigSync, acctKey, committedLs);
                        if (cred != null) {
                            Iterator<String> lIt = lsPatch.keys();
                            while (lIt.hasNext()) {
                                String k = lIt.next();
                                cred.put(k, lsPatch.opt(k));
                            }
                        }
                    }
                }
            }
            // 跨站日完成：昨日奖励不记今日已签，降 unconfirmed 待核对。
            if (("done".equals(outcome) || "already".equals(outcome))
                    && !guardDayStr.equals(stationDayAt(System.currentTimeMillis(),
                            clampClockOffsetMs(st.optLong("srvClockOffsetMs", 0L)), parseTzOffsetMin(st)))) {
                outcome = "manual";
                reason = "page_exec_unconfirmed";
                pending = true;
                ambiguous = true;
                clearGuard = false;
                amount = 0;
            }
            if (clearGuard) {
                clearBgPageGuard(ctx, cred, credKey, guardPrefKey, expectedCredRef);
            }
            if (clearGuard && !ambiguous && "manual".equals(outcome)
                    && tryBgApiFallback(ctx, st, cred, credKey, acctKey, allowCmFallback, allowApiCmFallback, deadlineMs, req, res,
                            reason, expectedCredRef, waCb)) {
                return;
            }
            res.put("checkinOutcome", outcome);
            res.put("reasonCode", reason);
            res.put("skipReason", reason);
            res.put("pageModePending", pending);
            res.put("pending", pending);
            res.put("checkinMethod", "bg_page_exec");
            if (pending && ("page_exec_human".equals(reason) || "page_exec_capped".equals(reason)
                    || "page_exec_mismatch".equals(reason) || ambiguous)) {
                res.put("pageModeTerminal", true);
            }
            if (ambiguous) {
                res.put("ckAmbiguousManual", true);
                res.put("ckSubmittedAt", guardNow);
            }
            if ("expired".equals(outcome)) res.put("expired", true);
            if ("done".equals(outcome) && amount > 0.0001) {
                // delta 分账与 Rust 同口径：积分/人民币分账，token 站不记账。
                if (verdict.optBoolean("isPoints", false) || isPointsStation(st)) res.put("deltaPoints", amount);
                else if (st.optBoolean("voCny", false)) res.put("deltaCny", amount);
                else if (!isTokensStation(st)) res.put("deltaUsd", amount);
            }
            appendDiagLog(ctx, "bg-page", dispName, 0,
                    "[" + reason + "] 后台页面真执行结果 outcome=" + outcome
                            + " clicked=" + (act != null && act.optBoolean("clicked", false))
                            + " chPassed=" + (act != null && act.optBoolean("chPassed", false))
                            + " netHits=" + (act != null ? act.optInt("netHits", -1) : -1)
                            + (amount > 0 ? " amount=" + amount : "")
                            + (pending ? "，留 pending 前台处理" : ""));
        } catch (Throwable t) {
            // 执行器异常：结果未知按 ambiguous pending，绝不假标、绝不重提。
            try {
                res.put("checkinOutcome", "manual");
                res.put("ckAmbiguousManual", true);
                res.put("reasonCode", "page_exec_timeout");
                res.put("skipReason", "page_exec_timeout");
                res.put("pageModePending", true);
                res.put("pageModeTerminal", true);
                res.put("pending", true);
                res.put("checkinMethod", "bg_page_exec");
            } catch (Exception ignored) {}
            appendDiagLogEx(ctx, "ERR", "bg-page", st.optString("name", ""), 0,
                    "后台页面真执行异常，标 ambiguous pending：" + formatThrowableBrief(t), false);
        }
    }

    private static String pageExecReasonText(String code) {
        if ("page_exec_done".equals(code)) return "后台页面签到已完成";
        if ("page_exec_already".equals(code)) return "后台页面签到确认今日已签";
        if ("page_exec_human".equals(code)) return "后台页面签到遇人机验证，需打开 App 前台处理";
        if ("page_exec_relogin".equals(code)) return "后台页面签到发现登录失效，需重新登录";
        if ("page_exec_timeout".equals(code)) return "后台页面签到结果未确认，需打开 App 核对";
        if ("page_exec_unconfirmed".equals(code)) return "后台页面签到已提交待确认，需打开 App 核对";
        if ("page_exec_mismatch".equals(code)) return "后台页面签到未找到签到入口，需打开 App 前台处理";
        if ("page_exec_failed".equals(code)) return "后台页面签到被站点拒绝，将自动重试";
        if ("page_exec_proxy".equals(code)) return "本站配了站级代理，后台页面签到需打开 App 前台执行";
        if ("page_exec_session".equals(code)) return "账号会话切换未确认，后台页面签到需打开 App 前台执行";
        if ("page_exec_capped".equals(code)) return "今日后台页面签到已多次尝试，需打开 App 前台处理";
        return "页面模式签到需打开 App 前台执行";
    }

    private static void clearBgPageGuard(Context ctx, JSONObject cred, String credKey,
                                         String guardPrefKey, JSONObject[] expectedCredRef) {
        try {
            boolean credCleared = true;
            if (credKey != null && credKey.length() > 0) {
                JSONObject cleared = patchStoreCredFieldsCas(ctx, credKey, null,
                        new String[]{"ckSubmittedAt", "ckSubmittedDay"}, expectedCredRef[0]);
                if (cleared != null) expectedCredRef[0] = new JSONObject(cleared.toString());
                else credCleared = false;
            }
            if (credCleared && guardPrefKey != null && guardPrefKey.length() > 0) {
                nativePrefs(ctx).edit().remove(guardPrefKey).commit();
            }
            if (cred != null) {
                cred.remove("ckSubmittedAt");
                cred.remove("ckSubmittedDay");
            }
        } catch (Exception ignored) {}
    }
    /**
     * NoRefresh 双源下发（P1-3/P1-12 残余）：sub2 合并 cred(Rust 写) 与
     * st(前台写) 两源、时间戳成对，TTL 才接线通；web 按基址+TTL 判定，
     * 换基址后旧 404 标记不下发。返回 web 标记是否因换基址失效
     * （调用方在锁内据此清 cred 旧标记）。
     */
    private static boolean applyNoRefreshToReq(JSONObject req, JSONObject credObj,
                                               JSONObject st, String siteOrig, String apiOrig) {
        try {
            long[] sub2 = ResidualFixLogic.mergeNoRefresh(
                    credObj != null && credObj.optBoolean("sub2NoRefresh", false),
                    credObj != null ? credObj.optLong("sub2NoRefreshAt", 0L) : 0L,
                    st != null && st.optBoolean("sub2NoRefresh", false),
                    st != null ? st.optLong("sub2NoRefreshAt", 0L) : 0L);
            req.put("sub2NoRefresh", sub2[0] != 0L);
            req.put("sub2NoRefreshAt", sub2[1]);
            boolean webFlag = credObj != null && credObj.optBoolean("webNoRefresh", false);
            long webAt = credObj != null ? credObj.optLong("webNoRefreshAt", 0L) : 0L;
            String bound = credObj != null ? credObj.optString("webNoRefreshOrigin", "") : "";
            boolean active = ResidualFixLogic.webNoRefreshActive(
                    webFlag, webAt, bound, siteOrig, apiOrig, System.currentTimeMillis());
            req.put("webNoRefresh", active);
            req.put("webNoRefreshAt", active ? webAt : 0L);
            return webFlag && bound.trim().length() > 0 && !active
                    && webAt > 0L
                    && System.currentTimeMillis() - webAt < ResidualFixLogic.NO_REFRESH_TTL_MS;
        } catch (Exception ignored) {
            return false;
        }
    }

    /** credPatch/removals 落盘前统一处理 NoRefresh：
     *  web 写 true 盖基址戳、清标记连带清戳；sub2 清除转负墓碑
     *  （flag=false+now），防 st 旧标记在后台成功后继续挡刷新。
     *  返回可能新建/扩充的 patch，rems 经 holder 回传。 */
    private static JSONObject stampNoRefreshPatch(JSONObject patch, String[][] remsHolder, String origin) {
        ResidualFixLogic.stampWebNoRefreshOrigin(patch, origin);
        String[] rems = remsHolder != null ? remsHolder[0] : null;
        if (rems != null) {
            java.util.ArrayList<String> kept = new java.util.ArrayList<String>();
            boolean webCleared = false;
            boolean sub2Cleared = false;
            for (String r : rems) {
                if ("webNoRefresh".equals(r) || "webNoRefreshAt".equals(r)) webCleared = true;
                if ("sub2NoRefresh".equals(r) || "sub2NoRefreshAt".equals(r)) {
                    sub2Cleared = true;
                    continue; // 转负墓碑 patch，不真删
                }
                kept.add(r);
            }
            if (webCleared && !kept.contains("webNoRefreshOrigin")) {
                kept.add("webNoRefreshOrigin");
            }
            if (sub2Cleared) {
                try {
                    if (patch == null) patch = new JSONObject();
                    if (!patch.optBoolean("sub2NoRefresh", false)) {
                        patch.put("sub2NoRefresh", false);
                        patch.put("sub2NoRefreshAt", System.currentTimeMillis());
                    }
                } catch (Exception ignored) {}
            }
            if (remsHolder != null) remsHolder[0] = kept.toArray(new String[0]);
        }
        return patch;
    }

    public static JSONObject bgSyncAccountViaRust(Context ctx, JSONObject st, JSONObject cred,
                                                  String credKey, String acctKey, String acctId,
                                                  boolean allowCmFallback,
                                                  boolean doRefresh, boolean doProbeKey, boolean doCheckin,
                                                  Double prevBalance) {
        return bgSyncAccountViaRust(ctx, st, cred, credKey, acctKey, acctId,
                allowCmFallback, doRefresh, doProbeKey, doCheckin, prevBalance, 0L, "");
    }

    public static JSONObject bgSyncAccountViaRust(Context ctx, JSONObject st, JSONObject cred,
                                                  String credKey, String acctKey, String acctId,
                                                  boolean allowCmFallback,
                                                  boolean doRefresh, boolean doProbeKey, boolean doCheckin,
                                                  Double prevBalance, long deadlineMs, String runId) {
        return bgSyncAccountViaRust(ctx, st, cred, credKey, acctKey, acctId,
                allowCmFallback, allowCmFallback, doRefresh, doProbeKey, doCheckin, prevBalance, deadlineMs, runId);
    }

    public static JSONObject bgSyncAccountViaRust(Context ctx, JSONObject st, JSONObject cred,
                                                  String credKey, String acctKey, String acctId,
                                                  boolean allowCmFallback, boolean allowApiCmFallback,
                                                  boolean doRefresh, boolean doProbeKey, boolean doCheckin,
                                                  Double prevBalance, long deadlineMs, String runId) {
        try {
            if (!RustCoreBridge.isAvailable() || st == null) {
                return new JSONObject("{\"ok\":false,\"error\":\"rust_unavailable\"}");
            }
            String siteUrl = st.optString("siteUrl", st.optString("url", ""));
            String siteOrig = originOfUrl(siteUrl);
            String fam = st.optString("adapterResolved", "");
            if (fam.length() == 0) fam = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
            JSONObject req = new JSONObject();
            req.put("stId", st.optString("id", ""));
            req.put("stName", st.optString("name", ""));
            req.put("acctId", acctId != null && acctId.length() > 0 ? acctId : "default");
            req.put("family", fam);
            req.put("genStyle", st.optString("genStyle", ""));
            req.put("siteUrl", siteUrl);
            req.put("apiBase", st.optString("apiBase", ""));
            req.put("apiHost", st.optString("apiHost", ""));
            String apiOrigCk = originOfUrl(st.optString("apiHost", ""));
            if (apiOrigCk.length() == 0) apiOrigCk = originOfUrl(st.optString("apiBase", ""));
            String ck = readCookieHeaderForAcct(ctx, siteOrig, acctKey, allowCmFallback);
            if (ck != null && ck.length() > 0) req.put("cookie", ck);
            if (apiOrigCk.length() > 0 && !apiOrigCk.equals(siteOrig)) {
                String apiCk0 = readCookieHeaderForAcct(ctx, apiOrigCk, acctKey, allowApiCmFallback);
                if (apiCk0 != null && apiCk0.length() > 0) req.put("apiCookie", apiCk0);
            }
            String expCoolKeyInit = "bg_exp_alert|" + (acctKey != null && acctKey.length() > 0 ? acctKey : (st.optString("id", "") + "|" + (acctId != null ? acctId : "default")));
            long expCoolLastInit = nativePrefs(ctx).getLong(expCoolKeyInit, 0L);
            long expCoolUntilInit = expCoolLastInit > 0L ? (expCoolLastInit + 6L * 60L * 60L * 1000L) : 0L;
            if (cred != null) {
                req.put("webToken", cred.optString("webToken", ""));
                req.put("webTokenExp", cred.optLong("webTokenExp", 0L));
                req.put("webAccessToken", cred.optString("webAccessToken", ""));
                req.put("webAccessExp", cred.optLong("webAccessExp", 0L));
                req.put("webRefresh", cred.optString("webRefresh", ""));
                req.put("webRefreshPending", cred.optString("webRefreshPending", ""));
                req.put("webRefreshManualRequired", cred.optBoolean("webRefreshManualRequired", false));
                req.put("identityMismatchCount", cred.optLong("identityMismatchCount", 0L));
                req.put("identityMismatchSince", cred.optLong("identityMismatchSince", 0L));
                req.put("sub2RefreshFailCount", cred.optLong("sub2RefreshFailCount", 0L));
                req.put("sub2RefreshFailAt", cred.optLong("sub2RefreshFailAt", 0L));
                req.put("sessionAt", cred.optLong("sessionAt", 0L));
                req.put("ckSubmittedAtMs", cred.optLong("ckSubmittedAt", 0L));
                req.put("ckPrecheckUnknownBlockedAtMs", cred.optLong("ckPrecheckUnknownBlockedAt", 0L));
                expCoolUntilInit = Math.max(expCoolUntilInit, cred.optLong("bgExpiredAlertUntil", 0L));
                req.put("webSid", cred.optString("webSid", ""));
                applyNoRefreshToReq(req, cred, st, siteOrig, apiOrigCk);
                req.put("credGen", cred.optLong("credGen", 0L));
                JSONObject iq0 = cred.optJSONObject("identityQuarantine");
                if (iq0 != null) req.put("identityQuarantine", iq0);
                req.put("webRefreshQuarantined", cred.optString("webRefreshQuarantined", ""));
                req.put("apiToken", cred.optString("token", ""));
                String initUid = cred.optString("userId", "").trim();
                if (initUid.length() == 0) initUid = cred.optString("webUserId", "").trim();
                req.put("userId", initUid);
                String initEmail = cred.optString("email", "").trim();
                if (initEmail.length() == 0) initEmail = cred.optString("webUserEmail", "").trim();
                if (initEmail.length() == 0) initEmail = cred.optString("webEmail", "").trim();
                req.put("email", initEmail);
                req.put("primaryApiKey", pickPrimaryKeyBg(cred));
            }
            if (expCoolUntilInit > 0L) req.put("expiredCooldownUntilMs", expCoolUntilInit);
            if (cred == null) applyNoRefreshToReq(req, null, st, siteOrig, apiOrigCk);
            req.put("probeUa", st.optString("probeUa", ""));
            req.put("veloera", st.optBoolean("veloera", false));
            if (st.has("visitCk")) req.put("visitCk", st.optBoolean("visitCk", false));
            req.put("ckPage", st.optString("ckPage", ""));
            req.put("checkinPath", st.optString("checkinPath", ""));
            JSONObject ckFoundReq = st.optJSONObject("ckFound");
            if (ckFoundReq != null && "page".equals(ckFoundReq.optString("kind", ""))) {
                req.put("ckFoundUrl", ckFoundReq.optString("url", ""));
            }
            JSONObject ckApi = st.optJSONObject("ckApi");
            if (ckApi != null) req.put("ckApi", ckApi);
            JSONArray ckStepsArr = st.optJSONArray("ckSteps");
            if (ckStepsArr != null && ckStepsArr.length() > 0) req.put("ckSteps", ckStepsArr);
            req.put("ckBtnSelector", st.optString("ckBtnSelector", ""));
            req.put("ckBtnText", st.optString("ckBtnText", ""));
            JSONObject ckAnc = st.optJSONObject("ckBtnAnchor");
            if (ckAnc != null) {
                req.put("ckBtnAnchor", ckAnc);
                if (ckAnc.optString("kw", "").length() > 0) {
                    req.put("ckBtnKw", ckAnc.optString("kw", ""));
                }
            }
            req.put("ckNeedVisible", st.optBoolean("ckNeedVisible", false));
            req.put("ckApiFirst", st.optBoolean("ckApiFirst", false));
            if (deadlineMs > 0L) req.put("deadlineMs", deadlineMs);
            Integer bgExplicitTzMin = parseTzOffsetMin(st);
            req.put("tzOffsetMs", bgExplicitTzMin != null ? (bgExplicitTzMin.longValue() * 60000L) : (long) java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()));
            if (runId != null && runId.length() > 0) req.put("runId", runId);
            double ckDelay = st.optDouble("ckDelaySec", 0.0);
            // 等待秒数真等且只等一遍：Rust 为单一等待 owner（页面候选旧口径
            // 扣下 delay 指望 ACT 等，但 Rust 走接口签到时 ACT 不开页、delay
            // 被吞；后台 hint 已不再带 delayMs 防双等）。
            if (ckDelay > 0 && !Double.isNaN(ckDelay) && !Double.isInfinite(ckDelay)) {
                req.put("ckDelaySec", Math.min(30.0, ckDelay));
            }
            req.put("quotaPerUnit", st.optDouble("quotaPerUnit", 500000.0));
            if (prevBalance != null) req.put("prevBalance", prevBalance.doubleValue());
            req.put("isPoints", isPointsStation(st));
            req.put("isTokens", isTokensStation(st));
            req.put("isVoCny", st.optBoolean("voCny", false));
            String stNativeCur = st.optString("nativeCurrency", st.optString("voCurrency", "")).trim().toUpperCase(Locale.US);
            if (stNativeCur.length() > 0) req.put("nativeCurrency", stNativeCur);
            // custom + sensitive headers (probe/checkin parity)
            JSONObject customHdrs = new JSONObject();
            JSONObject rawCustom = st.optJSONObject("customHeaders");
            if (rawCustom != null) {
                Iterator<String> cIt = rawCustom.keys();
                while (cIt.hasNext()) {
                    String k = cIt.next();
                    String v = rawCustom.optString(k, "");
                    if (k != null && k.length() > 0 && v.length() > 0) customHdrs.put(k, v);
                }
            }
            try {
                String stIdForHdr = st.optString("id", "");
                if (stIdForHdr.length() > 0) {
                    String sensRaw = getStationSensitiveHeaders(ctx, stIdForHdr);
                    if (sensRaw != null && sensRaw.length() > 2) {
                        JSONObject sensObj = new JSONObject(sensRaw);
                        Iterator<String> sIt = sensObj.keys();
                        while (sIt.hasNext()) {
                            String k = sIt.next();
                            String v = sensObj.optString(k, "").trim();
                            if (k != null && k.length() > 0 && v.length() > 0) customHdrs.put(k, v);
                        }
                    }
                }
            } catch (Exception ignoredSensHdr) {}
            if (customHdrs.length() > 0) req.put("customHeaders", customHdrs);
            boolean acctUsageOff = st.optBoolean("usageDisabled", false);
            // INT-1: quarantineAction/manual from meta station/account
            String quarantineAction = st.optString("quarantineAction", "");
            boolean manualSync = st.optBoolean("manual", false);
            JSONArray bgAccts = st.optJSONArray("accounts");
            if (bgAccts != null && acctKey != null && acctKey.length() > 0) {
                for (int ai = 0; ai < bgAccts.length(); ai++) {
                    JSONObject ao = bgAccts.optJSONObject(ai);
                    if (ao != null && acctKey.equals(ao.optString("acctKey", ""))) {
                        acctUsageOff = ao.optBoolean("usageDisabled", false);
                        if (ao.optString("quarantineAction", "").length() > 0) {
                            quarantineAction = ao.optString("quarantineAction", "");
                        }
                        manualSync = manualSync || ao.optBoolean("manual", false);
                        break;
                    }
                }
            }
            req.put("quarantineAction", quarantineAction);
            req.put("manual", manualSync);
            req.put("doRefresh", doRefresh);
            req.put("doProbeKey", doProbeKey && !acctUsageOff);
            // 重登型签到由 Java 后台重登执行器真执行，Rust 只刷新不提交，
            // 防接口/页面路径与重登双提交。
            req.put("doCheckin", doCheckin && !st.optBoolean("reloginCk", false));
            req.put("reloginCkBg", doCheckin && st.optBoolean("reloginCk", false));
            req.put("allowPrivate", WorkspaceKit.isUserConfiguredStationUrl(ctx, siteUrl)
                    || WorkspaceKit.isVpnConfiguredStationAllowed(ctx, siteUrl));
            req.put("proxySpec", RustCoreBridge.resolveProxySpec(ctx, siteUrl));
            req.put("defaultUa", getWebUaForOrigin(ctx, siteOrig));
            // Participate in the shared refresh lock so foreground and
            // background never rotate the same refresh token concurrently.
            String apiOrigForLock = originOfUrl(st.optString("apiHost", ""));
            if (apiOrigForLock.length() == 0) apiOrigForLock = originOfUrl(st.optString("apiBase", ""));
            if (apiOrigForLock.length() == 0) apiOrigForLock = siteOrig;
            String refreshLockKey = apiOrigForLock + "|" + (acctKey == null ? "" : acctKey);
            String refreshLockTok = "";
            // P1-4: 合理锁 TTL (30s) + 验主心跳续租，避免 120s 僵尸锁或长任务期间锁过期
            final long LOCK_LEASE_MS = 30000L;
            long lockWaitDeadline = System.currentTimeMillis() + 8000L;
            while (System.currentTimeMillis() < lockWaitDeadline) {
                refreshLockTok = acquireRefreshLockToken(refreshLockKey, LOCK_LEASE_MS);
                if (refreshLockTok.length() > 0) break;
                try { Thread.sleep(200L); } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            if (refreshLockTok.length() == 0) { JSONObject busy=new JSONObject(); try{busy.put("ok",false);busy.put("checkinOutcome","retry");busy.put("skipReason","refresh_lock_busy");busy.put("reasonCode","refresh_lock_busy");busy.put("error","lock_busy");}catch(Exception ignoredBusy){} return busy; }
            final String ckLockKey = siteOrig + "|" + (acctKey == null ? "" : acctKey);
            String ckLockTok = "";
            if (doCheckin) {
                long ckWaitDeadline = System.currentTimeMillis() + 4000L;
                while (System.currentTimeMillis() < ckWaitDeadline) {
                    ckLockTok = acquireCheckinLockToken(ckLockKey, LOCK_LEASE_MS);
                    if (ckLockTok.length() > 0) break;
                    try { Thread.sleep(200L); } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                if (ckLockTok.length() == 0) {
                    if (!doRefresh && !doProbeKey) {
                        releaseRefreshLockToken(refreshLockKey, refreshLockTok);
                        JSONObject busy = new JSONObject();
                        try { busy.put("ok", false); busy.put("checkinOutcome", "retry"); busy.put("skipReason", "checkin_lock_busy"); busy.put("reasonCode", "checkin_lock_busy"); busy.put("error", "checkin_lock_busy"); } catch (Exception ignoredBusy2) {}
                        return busy;
                    }
                    req.put("doCheckin", false);
                    req.put("reloginCkBg", false);
                }
            }
            final String fRefLockKey = refreshLockKey;
            final String fRefLockTok = refreshLockTok;
            final String fCkLockTok = ckLockTok;
            java.util.concurrent.ScheduledFuture<?> renewFuture = null;
            try {
                renewFuture = getLockRenewExec().scheduleAtFixedRate(new Runnable() {
                    @Override public void run() {
                        if (fRefLockTok.length() > 0) renewRefreshLockToken(fRefLockKey, fRefLockTok, LOCK_LEASE_MS);
                        if (fCkLockTok.length() > 0) renewCheckinLockToken(ckLockKey, fCkLockTok, LOCK_LEASE_MS);
                    }
                }, 10000L, 10000L, java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (Throwable ignoredRenew) {}
            JSONObject res;
            try {
                // P0-3 / P1-4: 进锁后重读最新凭据；若凭据已被删除，绝不回落陈旧 cred 副本
                final JSONObject[] expectedCredRef = new JSONObject[1];
                boolean credDeletedInStore = false;
                if (credKey != null && credKey.length() > 0) {
                    String latestRaw = storeGet(ctx, credKey);
                    if (latestRaw != null && latestRaw.length() > 2) {
                        try {
                            JSONObject latestC = new JSONObject(latestRaw);
                            expectedCredRef[0] = new JSONObject(latestRaw);
                            req.put("webToken", latestC.optString("webToken", ""));
                            req.put("webTokenExp", latestC.optLong("webTokenExp", 0L));
                            req.put("webAccessToken", latestC.optString("webAccessToken", ""));
                            req.put("webAccessExp", latestC.optLong("webAccessExp", 0L));
                            req.put("webRefresh", latestC.optString("webRefresh", ""));
                            req.put("webRefreshPending", latestC.optString("webRefreshPending", ""));
                            req.put("webRefreshManualRequired", latestC.optBoolean("webRefreshManualRequired", false));
                            req.put("identityMismatchCount", latestC.optLong("identityMismatchCount", 0L));
                            req.put("identityMismatchSince", latestC.optLong("identityMismatchSince", 0L));
                            req.put("sub2RefreshFailCount", latestC.optLong("sub2RefreshFailCount", 0L));
                            req.put("sub2RefreshFailAt", latestC.optLong("sub2RefreshFailAt", 0L));
                            req.put("sessionAt", latestC.optLong("sessionAt", 0L));
                            req.put("ckSubmittedAtMs", latestC.optLong("ckSubmittedAt", 0L));
                            long expCoolLock = Math.max(expCoolUntilInit, latestC.optLong("bgExpiredAlertUntil", 0L));
                            if (expCoolLock > 0L) req.put("expiredCooldownUntilMs", expCoolLock);
                            req.put("webSid", latestC.optString("webSid", ""));
                            boolean webStaleBase = applyNoRefreshToReq(req, latestC, st, siteOrig, apiOrigCk);
                            if (webStaleBase && credKey != null && credKey.length() > 0) {
                                // 换基址后旧 webNoRefresh 标记清掉，不再靠 TTL 熬一天。
                                JSONObject staleCleared = patchStoreCredFieldsCas(ctx, credKey, null,
                                        new String[]{"webNoRefresh", "webNoRefreshAt", "webNoRefreshOrigin"},
                                        expectedCredRef[0]);
                                if (staleCleared != null) {
                                    expectedCredRef[0] = new JSONObject(staleCleared.toString());
                                }
                            }
                            req.put("credGen", latestC.optLong("credGen", 0L));
                            req.put("apiToken", latestC.optString("token", ""));
                            String freshUid = latestC.optString("userId", "").trim();
                            if (freshUid.length() == 0) freshUid = latestC.optString("webUserId", "").trim();
                            req.put("userId", freshUid);
                            String freshEmail = latestC.optString("email", "").trim();
                            if (freshEmail.length() == 0) freshEmail = latestC.optString("webUserEmail", "").trim();
                            if (freshEmail.length() == 0) freshEmail = latestC.optString("webEmail", "").trim();
                            req.put("email", freshEmail);
                            req.put("primaryApiKey", pickPrimaryKeyBg(latestC));
                            req.put("ckPrecheckUnknownBlockedAtMs", latestC.optLong("ckPrecheckUnknownBlockedAt", 0L));
                            JSONObject iqL = latestC.optJSONObject("identityQuarantine");
                            if (iqL != null) req.put("identityQuarantine", iqL);
                            else req.remove("identityQuarantine");
                            req.put("webRefreshQuarantined", latestC.optString("webRefreshQuarantined", ""));
                            if (cred != null) {
                                Iterator<String> lIt = latestC.keys();
                                while (lIt.hasNext()) { String lk = lIt.next(); cred.put(lk, latestC.opt(lk)); }
                            }
                        } catch (Exception ignoredFresh) {}
                    } else if (cred != null && cred.length() > 0) {
                        // 凭据库里已被清空/退出，不得回落陈旧内存副本
                        credDeletedInStore = true;
                        req.remove("webToken");
                        req.remove("webAccessToken");
                        req.remove("webRefresh");
                        req.remove("webRefreshPending");
                        req.remove("webSid");
                        req.remove("apiToken");
                        req.put("webNoRefresh", false);
                        req.put("webNoRefreshAt", 0L);
                        req.put("sub2NoRefresh", false);
                        req.put("sub2NoRefreshAt", 0L);
                    }
                }
                if (credDeletedInStore) {
                    JSONObject delRes = new JSONObject();
                    delRes.put("ok", true);
                    delRes.put("expired", true);
                    delRes.put("skipReason", "cred_deleted");
                    return delRes;
                }
                // P1-5: 锁内重读站点域与 API 域最新 Cookie，按同源隔离下发 Rust
                String freshCkInLock = readCookieHeaderForAcct(ctx, siteOrig, acctKey, allowCmFallback);
                if (freshCkInLock != null && freshCkInLock.length() > 0) req.put("cookie", freshCkInLock);
                else req.remove("cookie");
                if (apiOrigCk.length() > 0 && !apiOrigCk.equals(siteOrig)) {
                    String freshApiCkInLock = readCookieHeaderForAcct(ctx, apiOrigCk, acctKey, allowApiCmFallback);
                    if (freshApiCkInLock != null && freshApiCkInLock.length() > 0) req.put("apiCookie", freshApiCkInLock);
                    else req.remove("apiCookie");
                }
                // P1-6: ambiguous 守卫覆盖整个当日签到周期（非 15 分钟），仅当状态端点明确未签才解除
                long stClockOffBg = clampClockOffsetMs(st.optLong("srvClockOffsetMs", 0L));
                Integer stTzBg = parseTzOffsetMin(st);
                String guardDayStr = stationDayAt(System.currentTimeMillis(), stClockOffBg, stTzBg);
                String guardPrefKey = (acctKey != null && acctKey.length() > 0) ? ("ck_guard|" + acctKey + "|" + guardDayStr) : "";
                long guardTs = guardPrefKey.length() > 0 ? nativePrefs(ctx).getLong(guardPrefKey, 0L) : 0L;
                if (guardTs <= 0L && expectedCredRef[0] != null) {
                    long credSubAt = expectedCredRef[0].optLong("ckSubmittedAt", 0L);
                    String credSubDay = expectedCredRef[0].optString("ckSubmittedDay", "");
                    if (credSubAt > 0L && (guardDayStr.equals(credSubDay) || (credSubDay.length() == 0 && stationDayAt(credSubAt, stClockOffBg, stTzBg).equals(guardDayStr)))) {
                        guardTs = credSubAt;
                    }
                }
                if (guardTs > 0L) req.put("ckSubmittedAtMs", Math.max(req.optLong("ckSubmittedAtMs", 0L), guardTs));
                if (guardTs > 0L && (System.currentTimeMillis() - guardTs) < 26L * 60L * 60L * 1000L) {
                    req.put("ckSubmittedUnconfirmed", true);
                }
                // P0-4: write-ahead 回调——Rust 刷新轮换成功/身份不符隔离时立刻同步 commit 落盘，不等整轮结束
                final Context fCtx = ctx;
                final String fCredKey = credKey;
                final JSONObject fCred = cred;
                final String fSiteOrig = siteOrig;
                final String fAcctKey = acctKey;
                final JSONObject fSt = st;
                final boolean fAllowSiteCm = allowCmFallback;
                final boolean fAllowApiCm = allowApiCmFallback;
                RustCoreBridge.TokenPersistCallback waCb = new RustCoreBridge.TokenPersistCallback() {
                    @Override public boolean onPersist(String patchJson) {
                        if (patchJson == null || patchJson.length() < 2 || fCredKey == null || fCredKey.length() == 0) return false;
                        try {
                            JSONObject pObj = new JSONObject(patchJson);
                            JSONObject waPatch = pObj.optJSONObject("credPatch");
                            JSONArray waRemsArr = pObj.optJSONArray("credRemovals");
                            JSONArray waScArr = pObj.optJSONArray("setCookies");
                            boolean credOk = true;
                            if ((waPatch != null && waPatch.length() > 0) || (waRemsArr != null && waRemsArr.length() > 0)) {
                                // INT-2: removals CAS (patch keeps its own CAS)
                                String[] waRems = filterCredRemovalsCas(fCtx, fCredKey, waRemsArr, pObj,
                                        expectedCredRef[0], fSt != null ? fSt.optString("name", "") : "");
                                String[][] waRemsHolder = new String[][]{waRems};
                                waPatch = stampNoRefreshPatch(waPatch, waRemsHolder, fSiteOrig);
                                waRems = waRemsHolder[0];
                                JSONObject committed = patchStoreCredFieldsCas(fCtx, fCredKey, waPatch, waRems, expectedCredRef[0]);
                                if (committed == null) {
                                    credOk = false;
                                } else {
                                    expectedCredRef[0] = new JSONObject(committed.toString());
                                    if (fCred != null) {
                                        if (waPatch != null) {
                                            Iterator<String> wIt = waPatch.keys();
                                            while (wIt.hasNext()) { String wk = wIt.next(); if (committed.has(wk)) fCred.put(wk, committed.opt(wk)); else fCred.remove(wk); }
                                        }
                                        if (waRems != null) {
                                            for (String rk : waRems) fCred.remove(rk);
                                        }
                                        if (committed.has("credGen")) fCred.put("credGen", committed.optLong("credGen", 0L));
                                    }
                                    syncBgAcctLsFromCred(fCtx, fSiteOrig, fAcctKey, committed);
                                }
                            }
                            // P0-4: NewAPI 轮换响应携带的 Set-Cookie 同步 write-ahead 落盘
                            if (credOk && waScArr != null && waScArr.length() > 0 && fAcctKey != null && fAcctKey.length() > 0) {
                                credOk = persistBgSetCookies(fCtx, fSt, fSiteOrig, fAcctKey, fAllowSiteCm, fAllowApiCm, waScArr);
                            }
                            return credOk;
                        } catch (Throwable ignoredWa) {
                            return false;
                        }
                    }
                };
                boolean origDoCheckinSp = req.optBoolean("doCheckin", false);
                boolean spApiPreempt = false;
                if (origDoCheckinSp && st != null && st.optJSONObject("plugin") != null) {
                    StationPackNative.applyNativeBgState(ctx, st);
                    JSONObject plPre = st.optJSONObject("plugin");
                    JSONObject ckApiPre = st.optJSONObject("ckApi");
                    boolean hasCustomCkApiPre = ckApiPre != null && ckApiPre.optBoolean("custom", false);
                    if (plPre != null && !hasCustomCkApiPre && "api".equals(plPre.optString("mode", ""))
                            && plPre.optBoolean("bgAllowed", false) && !plPre.optBoolean("downgraded", true)) {
                        JSONObject spEntPre = StationPackNative.findSyncedPack(ctx, plPre.optString("id", ""));
                        if (spEntPre != null && spEntPre.optBoolean("bgAllowed", false)
                                && !spEntPre.optBoolean("downgraded", true)) {
                            spApiPreempt = true;
                            req.put("doCheckin", false);
                        }
                    }
                }
                res = RustCoreBridge.bgSyncAccount(req, waCb);
                if (spApiPreempt) {
                    req.put("doCheckin", true);
                    mergeBgStationPackApi(ctx, st, cred, credKey, acctKey, deadlineMs,
                            req, res, guardPrefKey, guardDayStr, guardTs, expectedCredRef, waCb);
                    String spOutAfter = res.optString("checkinOutcome", "");
                    if (res.optBoolean("spInvalidated", false)
                            || (spOutAfter.length() == 0 && !res.optBoolean("expired", false)
                                && !res.optBoolean("ckAmbiguousManual", false))) {
                        res = RustCoreBridge.bgSyncAccount(req, waCb);
                    }
                }
                if (res.optBoolean("ckGuardCleared", false) && guardPrefKey.length() > 0) {
                    nativePrefs(ctx).edit().remove(guardPrefKey).commit();
                    if (credKey != null && credKey.length() > 0) {
                        JSONObject clearedSnap = patchStoreCredFieldsCas(ctx, credKey, null,
                                new String[]{"ckSubmittedAt", "ckSubmittedDay"}, expectedCredRef[0]);
                        if (clearedSnap != null) expectedCredRef[0] = clearedSnap;
                    }
                }
                long retSubmittedAt = res.optLong("ckSubmittedAt", 0L);
                if (retSubmittedAt > 0L && guardPrefKey.length() > 0) {
                    nativePrefs(ctx).edit().putLong(guardPrefKey, retSubmittedAt).commit();
                }
                // credential patch-back (持锁完成同步 CAS 落盘，防止并发刷新竞态)
                JSONObject patch = res.optJSONObject("credPatch");
                JSONArray remsArr = res.optJSONArray("credRemovals");
                if ((patch != null && patch.length() > 0) || (remsArr != null && remsArr.length() > 0)) {
                    // INT-2: removals CAS (patch keeps its own CAS)
                    String[] rems = filterCredRemovalsCas(ctx, credKey, remsArr, res,
                            expectedCredRef[0], st.optString("name", ""));
                    String[][] remsHolder = new String[][]{rems};
                    patch = stampNoRefreshPatch(patch, remsHolder, siteOrig);
                    rems = remsHolder[0];
                    JSONObject committedEnd = patchStoreCredFieldsCas(ctx, credKey, patch, rems, expectedCredRef[0]);
                    if (committedEnd != null) {
                        expectedCredRef[0] = new JSONObject(committedEnd.toString());
                        syncBgAcctLsFromCred(ctx, siteOrig, acctKey, committedEnd);
                    }
                    if (committedEnd != null && cred != null) {
                        if (patch != null) {
                            Iterator<String> pIt = patch.keys();
                            while (pIt.hasNext()) {
                                String k = pIt.next();
                                if (committedEnd.has(k)) cred.put(k, committedEnd.opt(k));
                            }
                        }
                        if (rems != null) {
                            for (String k : rems) { if (!committedEnd.has(k)) cred.remove(k); }
                        }
                        if (committedEnd.has("credGen")) cred.put("credGen", committedEnd.optLong("credGen", 0L));
                    }
                }
                // P0-2: 终局信封 Set-Cookie 与 write-ahead 同一落盘路径
                // （origin 白名单+属性表+CM 回读校验），不再双份实现漂移。
                JSONArray scArr = res.optJSONArray("setCookies");
                if (scArr != null && scArr.length() > 0 && acctKey != null && acctKey.length() > 0) {
                    persistBgSetCookies(ctx, st, siteOrig, acctKey, allowCmFallback, allowApiCmFallback, scArr);
                }
                // R52/J-37: Rust 判定页面模式 -> 持锁真执行离屏页面签到并合并核验结果。
                // 锁覆盖执行+核验全程，防前后台双点；守卫 write-ahead 防进程被杀后重提。
                mergeBgPageExec(ctx, st, cred, credKey, acctKey, allowCmFallback, allowApiCmFallback, deadlineMs,
                        req, res, guardPrefKey, guardDayStr, guardTs, expectedCredRef, waCb);
                // 2026-12-26 三模式全自动触发：普通站（非 reloginCk）会话
                // 过期且该账号存了自动登录方式（账号密码/GitHub/L站）时，
                // 后台自动填表/点授权恢复会话，不再只标已失效等前台。
                // 使用按账号克隆的 stForRelogin，绝不原地篡改共享 st 污染同站其他子号。
                JSONObject stForRelogin = st;
                {
                    String acctMode = "";
                    boolean acctHasPw = false;
                    boolean foundAcctObj = false;
                    JSONArray bgAcctsSr = st.optJSONArray("accounts");
                    if (bgAcctsSr != null) {
                        for (int aiSr = 0; aiSr < bgAcctsSr.length(); aiSr++) {
                            JSONObject aoSr = bgAcctsSr.optJSONObject(aiSr);
                            if (aoSr != null && acctKey != null
                                    && acctKey.equals(aoSr.optString("acctKey", ""))) {
                                foundAcctObj = true;
                                acctMode = aoSr.optString("reloginMode", "");
                                acctHasPw = aoSr.optBoolean("hasPw", false);
                                break;
                            }
                        }
                    }
                    if (!foundAcctObj || (bgAcctsSr != null && bgAcctsSr.length() <= 1)) {
                        if (acctMode.length() == 0) acctMode = st.optString("reloginMode", "");
                        if (!acctHasPw) acctHasPw = st.optBoolean("hasPw", false);
                    }
                    boolean hasAutoMaterial = acctHasPw
                            || "password".equals(acctMode)
                            || "github".equals(acctMode)
                            || "linuxdo".equals(acctMode);
                    if (!hasAutoMaterial) {
                        String vaultKeySr = (acctId == null || acctId.length() == 0
                                || "default".equals(acctId))
                                ? ("pw:" + st.optString("id", ""))
                                : ("pw:" + st.optString("id", "") + "__" + acctId);
                        try {
                            String entSr = vaultRead(ctx, vaultKeySr);
                            hasAutoMaterial = entSr != null && entSr.length() > 0;
                            if (hasAutoMaterial) acctHasPw = true;
                        } catch (Throwable ignoredSr) {}
                    }
                    if (req.optBoolean("reloginCkBg", false) || (st.optBoolean("webLogin", false)
                            && (res.optBoolean("expired", false)
                                || "expired".equals(res.optString("checkinOutcome", "")))
                            && hasAutoMaterial)) {
                        stForRelogin = new JSONObject(st.toString());
                        stForRelogin.put("reloginMode", acctMode);
                        stForRelogin.put("hasPw", acctHasPw);
                        if (!req.optBoolean("reloginCkBg", false)) {
                            req.put("reloginCkBg", true);
                            req.put("sessionRecovery", true);
                            appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                                    "会话过期且存有自动登录方式，后台自动重登恢复 mode="
                                            + (acctMode.length() > 0 ? acctMode : "password"));
                        }
                    }
                }
                boolean wasSessionRecovery = req.optBoolean("sessionRecovery", false);
                mergeBgReloginExec(ctx, stForRelogin, cred, credKey, acctKey, acctId, deadlineMs,
                        req, res, guardPrefKey, guardDayStr, guardTs, expectedCredRef, waCb);
                if (wasSessionRecovery && res.optBoolean("sessionRecovered", false)
                        && res.optBoolean("pageExecTask", false)) {
                    if (cred != null) {
                        if (cred.optString("webToken", "").length() > 0) req.put("webToken", cred.optString("webToken", ""));
                        if (cred.optString("webAccessToken", "").length() > 0) req.put("webAccessToken", cred.optString("webAccessToken", ""));
                        if (cred.optString("webUserId", "").length() > 0) req.put("webUserId", cred.optString("webUserId", ""));
                    }
                    String freshCkAfterRec = readCookieHeaderForAcct(ctx, siteOrig, acctKey, allowCmFallback);
                    if (freshCkAfterRec != null && freshCkAfterRec.length() > 0) req.put("cookie", freshCkAfterRec);
                    if (apiOrigCk.length() > 0 && !apiOrigCk.equals(siteOrig)) {
                        String freshApiCkAfterRec = readCookieHeaderForAcct(ctx, apiOrigCk, acctKey, allowApiCmFallback);
                        if (freshApiCkAfterRec != null && freshApiCkAfterRec.length() > 0) req.put("apiCookie", freshApiCkAfterRec);
                    }
                    mergeBgPageExec(ctx, st, cred, credKey, acctKey, allowCmFallback, allowApiCmFallback, deadlineMs,
                            req, res, guardPrefKey, guardDayStr, guardTs, expectedCredRef, waCb);
                }
                if (!spApiPreempt) {
                    mergeBgStationPackApi(ctx, st, cred, credKey, acctKey, deadlineMs,
                            req, res, guardPrefKey, guardDayStr, guardTs, expectedCredRef, waCb);
                }
            } finally {
                if (renewFuture != null) { try { renewFuture.cancel(false); } catch (Throwable ignoredRf) {} }
                if (ckLockTok.length() > 0) releaseCheckinLockToken(ckLockKey, ckLockTok);
                if (refreshLockTok.length() > 0) releaseRefreshLockToken(refreshLockKey, refreshLockTok);
            }
            JSONArray diagArr = res.optJSONArray("diag");
            if (diagArr != null) {
                for (int i = 0; i < diagArr.length(); i++) {
                    JSONObject d = diagArr.optJSONObject(i);
                    if (d != null) appendDiagLog(ctx, d.optString("cat", "bg"), d.optString("target", ""),
                            d.optInt("status", 0), d.optString("msg", ""));
                }
            }
            return res;
        } catch (Throwable t) {
            try { return new JSONObject().put("ok", false).put("error", String.valueOf(t)); }
            catch (Exception e) { return new JSONObject(); }
        }
    }

    private static String pickPrimaryKeyBg(JSONObject cred) {
        if (cred == null) return "";
        JSONArray ks = cred.optJSONArray("keys");
        if (ks != null) {
            for (int i = 0; i < ks.length(); i++) {
                String k = ks.optString(i, "").trim();
                if (k.length() > 0) return k;
            }
        }
        return cred.optString("apiKey", "").trim();
    }

    private static boolean isPointsStation(JSONObject st) {
        if (st == null) return false;
        return st.optBoolean("points", false) || "POINTS".equalsIgnoreCase(st.optString("dispType", ""));
    }

    private static boolean isTokensStation(JSONObject st) {
        if (st == null) return false;
        return st.optBoolean("tokens", false) || "TOKENS".equalsIgnoreCase(st.optString("dispType", ""));
    }

    private static String formatWidgetVal(JSONObject st, Double curBal) {
        if (curBal == null) return "—";
        if (isPointsStation(st)) {
            return Math.round(curBal) + " 积分";
        }
        if (isTokensStation(st)) {
            double qpu = st.optDouble("quotaPerUnit", 500000.0);
            if (qpu <= 0) qpu = 500000.0;
            return Math.round(curBal * qpu) + " tok";
        }
        String sym = st.optString("sym", "$");
        double rate = st.optDouble("rate", 1.0);
        if (rate <= 0) rate = 1.0;
        return String.format(Locale.US, "%s%.2f", sym, curBal * rate);
    }

    private static JSONObject buildWidgetSnapshotFromMeta(JSONArray arr, JSONObject prevSnap, String today, double addedDeltaUsd) throws Exception {
        if (RustCoreBridge.isAvailable()) {
            try {
                JSONObject rReq = new JSONObject();
                rReq.put("stations", arr != null ? arr : new JSONArray());
                if (prevSnap != null) rReq.put("prevSnap", prevSnap);
                rReq.put("today", today == null ? "" : today);
                rReq.put("nowHm", nowHm());
                long nowMsW = System.currentTimeMillis();
                rReq.put("nowMs", nowMsW);
                rReq.put("tzOffsetMs", java.util.TimeZone.getDefault().getOffset(nowMsW));
                rReq.put("addedDeltaUsd", addedDeltaUsd);
                JSONObject rOut = RustCoreBridge.bgBuildWidgetSnapshot(rReq);
                if (rOut != null && rOut.optBoolean("ok", false) && rOut.has("items")) {
                    rOut.remove("ok");
                    return rOut;
                }
            } catch (Throwable ignoredRustWidget) {}
        }
        List<WidgetRowCand> rows = new ArrayList<WidgetRowCand>();
        int totalElig = 0, totalDone = 0, connectedN = 0, warnStN = 0, okStN = 0;
        double totalUsd = 0.0;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject st = arr.optJSONObject(i);
            if (st == null) continue;
            JSONArray accts = st.optJSONArray("accounts");
            if (accts == null) continue;
            boolean isVoCny = st.optBoolean("voCny", false);
            boolean isPts = isPointsStation(st);
            boolean isTok = isTokensStation(st);
            String activeAid = st.optString("activeAcctId", "default");
            boolean stCkDisabled = st.optBoolean("checkinDisabled", false);
            boolean stConn = false, stHasWarn = false, stPrimaryPicked = false, stAnyCkElig = false, stAnyCkTodo = false;
            String stWarnTag = "", stWarnLvl = "err";
            Double stPrimaryBal = null;
            for (int j = 0; j < accts.length(); j++) {
                JSONObject a = accts.optJSONObject(j);
                if (a == null) continue;
                String aid = a.optString("id", "default");
                boolean isPrimaryAcct = activeAid.equals(aid) || (!stPrimaryPicked && j == 0);
                Double curBal = a.has("balance") && !a.isNull("balance") ? a.optDouble("balance") : null;
                String state = a.optString("state", "");
                if (curBal != null || "ok".equals(state)) stConn = true;
                if (curBal != null && curBal >= 0 && !isPts && !isTok && !isVoCny) {
                    totalUsd += curBal; // CNY 站不折美元、不进 USD 合计（禁猜汇率）
                }
                long wClockOff = a.has("srvClockOffsetMs") ? clampClockOffsetMs(a.optLong("srvClockOffsetMs", 0L)) : clampClockOffsetMs(st.optLong("srvClockOffsetMs", 0L));
                String wToday = stationDayAt(System.currentTimeMillis(), wClockOff, parseTzOffsetMin(st));
                boolean aBannedW = a.optBoolean("banned", false);
                String wCkState = a.optString("checkin", "");
                boolean ckEligible = !aBannedW && !stCkDisabled && !"none".equals(wCkState) && ("todo".equals(wCkState) || "done".equals(wCkState));
                boolean ckDone = ckEligible && "done".equals(wCkState) && wToday.equals(a.optString("checkinDay", ""));
                if (ckEligible) {
                    totalElig++;
                    stAnyCkElig = true;
                    if (ckDone) totalDone++;
                    else stAnyCkTodo = true;
                }
                boolean usageOff = a.optBoolean("usageDisabled", false);
                String acctWarnTag = "", acctWarnLvl = "err";
                String metaConnState = a.optString("connState", "");
                if (aBannedW) { acctWarnTag = "封禁"; acctWarnLvl = "err"; }
                else if ("needlogin".equals(state)) { acctWarnTag = "掉线"; acctWarnLvl = "warn"; }
                else if (!usageOff && "fail".equals(metaConnState)) { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                else if (!usageOff && "existent".equals(metaConnState)) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                else if (!usageOff && "nokey".equals(metaConnState)) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                else if ("error".equals(state)) { acctWarnTag = "异常"; acctWarnLvl = "err"; }
                if (acctWarnTag.length() > 0 && (!stHasWarn || ("warn".equals(stWarnLvl) && "err".equals(acctWarnLvl)))) {
                    stHasWarn = true; stWarnTag = acctWarnTag; stWarnLvl = acctWarnLvl;
                }
                if (curBal != null) {
                    stPrimaryBal = (stPrimaryBal == null ? 0.0 : stPrimaryBal) + curBal;
                    stPrimaryPicked = true;
                }
            }
            if (stConn) connectedN++;
            if (stHasWarn) warnStN++;
            else if (stConn) okStN++;
            String stCkBadge = stAnyCkElig ? (stAnyCkTodo ? "todo" : "done") : "";
            JSONObject wi = new JSONObject();
            wi.put("name", st.optString("name", ""));
            wi.put("val", formatWidgetVal(st, stPrimaryBal));
            wi.put("ok", !stHasWarn);
            if (stHasWarn) { wi.put("tag", stWarnTag); wi.put("lvl", stWarnLvl); }
            wi.put("ck", stCkBadge);
            WidgetRowCand cand = new WidgetRowCand();
            cand.origIdx = i;
            cand.row = wi;
            if (stHasWarn && "err".equals(stWarnLvl)) cand.priority = 0;
            else if (stHasWarn) cand.priority = 1;
            else if ("todo".equals(stCkBadge)) cand.priority = 2;
            else if (stConn) cand.priority = 3;
            else cand.priority = 4;
            rows.add(cand);
        }
        Collections.sort(rows, new Comparator<WidgetRowCand>() {
            @Override
            public int compare(WidgetRowCand a, WidgetRowCand b) {
                if (a.priority != b.priority) return a.priority - b.priority;
                return a.origIdx - b.origIdx;
            }
        });
        JSONArray widgetItems = new JSONArray();
        for (int wiIdx = 0; wiIdx < Math.min(6, rows.size()); wiIdx++) widgetItems.put(rows.get(wiIdx).row);
        double prevIncUsd = today.equals(prevSnap.optString("todayIncomeDay", "")) ? prevSnap.optDouble("todayIncomeUsd", 0.0) : 0.0;
        double accumTodayIncUsd = prevIncUsd + addedDeltaUsd;
        int ckDenom = Math.max(totalElig, totalDone);
        int todoRem = Math.max(0, ckDenom - totalDone);
        JSONObject wSnap = new JSONObject();
        wSnap.put("time", "更新 " + nowHm());
        wSnap.put("leftK", "总余额 · 已接 " + connectedN + "/" + arr.length() + " 家");
        wSnap.put("balOnly", String.format(Locale.US, "$%.2f", totalUsd));
        wSnap.put("totalBal", String.format(Locale.US, "$%.2f · %d家", totalUsd, connectedN));
        wSnap.put("ckText", "今日已签 " + totalDone + "/" + ckDenom);
        wSnap.put("allCkDone", ckDenom > 0 && todoRem == 0);
        wSnap.put("todayIncomeUsd", accumTodayIncUsd);
        wSnap.put("todayIncomeDay", today);
        String rightValStr;
        if (accumTodayIncUsd > 0.0001) rightValStr = String.format(Locale.US, "今日进账 +$%.2f", accumTodayIncUsd);
        else if (warnStN > 0) rightValStr = "正常 " + okStN + " · 异常 " + warnStN;
        else if (todoRem > 0) rightValStr = "待签 " + todoRem + " 项";
        else rightValStr = "正常 " + okStN + " 家 · 全畅通";
        wSnap.put("rightV", rightValStr);
        wSnap.put("connCount", connectedN);
        wSnap.put("okCount", okStN);
        wSnap.put("warnCount", warnStN);
        wSnap.put("totalCount", arr.length());
        wSnap.put("items", widgetItems);
        return wSnap;
    }

    private static final class WidgetRowCand {
        int priority;
        int origIdx;
        JSONObject row;
    }

    /** Atomically commit account meta patches (checkinDay included) under
     *  META_LOCK with a synchronous commit, merging into fresh meta so a
     *  foreground edit in between is not clobbered. */
    private static void commitAcctMetaPatches(Context ctx, LinkedHashMap<String, JSONObject> patches, String today) {
        if (ctx == null || patches == null || patches.isEmpty()) return;
        synchronized (META_LOCK) {
            try {
                SharedPreferences nsp = nativePrefs(ctx);
                JSONArray freshArr = new JSONArray(readMetaPrefDecrypted(ctx, nsp, KEY_BG_META, "[]"));
                boolean patchedAny = false;
                for (int fi = 0; fi < freshArr.length(); fi++) {
                    JSONObject fst = freshArr.optJSONObject(fi);
                    if (fst == null) continue;
                    String fSid = fst.optString("id", "");
                    JSONArray faccts = fst.optJSONArray("accounts");
                    if (faccts == null) continue;
                    for (int fj = 0; fj < faccts.length(); fj++) {
                        JSONObject fa = faccts.optJSONObject(fj);
                        if (fa == null) continue;
                        JSONObject patch = patches.get(fSid + "|" + fa.optString("id", "default"));
                        if (patch == null) continue;
                        if (patch.has("balance")) fa.put("balance", patch.optDouble("balance"));
                        if (!fst.optBoolean("checkinDisabled", false) && !"none".equals(fa.optString("checkin", ""))
                                && "done".equals(patch.optString("checkin", ""))) {
                            fa.put("checkin", "done");
                            fa.put("checkinDay", patch.optString("checkinDay", today));
                        }
                        String pSt = patch.optString("state", "");
                        if ("needlogin".equals(pSt) || "ok".equals(pSt) || "error".equals(pSt)) fa.put("state", pSt);
                        if (patch.has("connState")) fa.put("connState", patch.optString("connState", ""));
                        if (patch.has("checkinPendingDay")) {
                            String ppd = patch.optString("checkinPendingDay", "");
                            if (ppd.length() > 0) fa.put("checkinPendingDay", ppd);
                            else fa.remove("checkinPendingDay");
                        }
                        if (patch.has("siteCkOffDay")) {
                            String sod = patch.optString("siteCkOffDay", "");
                            if (sod.length() > 0) fa.put("siteCkOffDay", sod);
                            else fa.remove("siteCkOffDay");
                        }
                        if (patch.optBoolean("banned", false)) fa.put("banned", true);
                        patchedAny = true;
                    }
                }
                if (patchedAny) {
                    long curVer = nsp.getLong(KEY_BG_META_VER, 0L);
                    nsp.edit()
                            .putString(KEY_BG_META, encryptPrefValue(ctx, freshArr.toString()))
                            .putLong(KEY_BG_META_VER, curVer + 1L)
                            .putString(KEY_BG_META_HASH, metaPayloadHash(freshArr.toString(),
                                    readMetaPrefDecrypted(ctx, nsp, KEY_WIDGET_SNAP, "{}")))
                            .commit();
                }
            } catch (Exception ignored) {}
        }
    }

    /** CR-4a: monotonic background-run generation. Every bg update record
     *  carries it as "gen"; JS rejects whole records older than the last
     *  applied gen, so a stale run can never overwrite newer state. */
    private static long nextBgGen(Context ctx) {
        synchronized (UPDATES_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            long gen = sp.getLong(KEY_BG_GEN, 0L) + 1L;
            sp.edit().putLong(KEY_BG_GEN, gen).commit();
            return gen;
        }
    }

    public static JSONObject runBackgroundSyncAndCheckin(Context ctx, boolean doCheckin,
                                                         boolean doRefresh, boolean notifyUser) {
        long defaultDeadline = System.currentTimeMillis() + 8L * 60L * 1000L;
        String defaultRunId = "bg-" + System.currentTimeMillis() + "-" + java.util.UUID.randomUUID().toString().substring(0, 8);
        return runBackgroundSyncAndCheckin(ctx, doCheckin, doRefresh, notifyUser, defaultDeadline, defaultRunId);
    }

    public static JSONObject runBackgroundSyncAndCheckin(Context ctx, boolean doCheckin,
                                                         boolean doRefresh, boolean notifyUser,
                                                         long deadlineMs, String runId) {
        synchronized (BG_SYNC_LOCK) {
            JSONObject summary = new JSONObject();
            int okCk = 0, alreadyCk = 0, manualCk = 0, retryableCk = 0, windowDeferredCk = 0, expiredN = 0, expiredTotal = 0, lowBalN = 0, refOk = 0, pageModePendingN = 0, pageModeTerminalN = 0, skippedManualN = 0, reloginCkN = 0;
            final long bgGen = nextBgGen(ctx);
            StringBuilder pageModeNames = new StringBuilder();
            StringBuilder pageModeReasons = new StringBuilder();
            double totalDeltaUsd = 0.0;
            StringBuilder alertNames = new StringBuilder();
            String today = todayStr();

            try {
                final String metaRaw;
                final long startMetaVer;
                final JSONObject prevSnap;
                synchronized (META_LOCK) {
                    SharedPreferences nsp = nativePrefs(ctx);
                    metaRaw = readMetaPrefDecrypted(ctx, nsp, KEY_BG_META, "[]");
                    startMetaVer = nsp.getLong(KEY_BG_META_VER, 0L);
                    JSONObject ps;
                    try { ps = new JSONObject(readMetaPrefDecrypted(ctx, nsp, KEY_WIDGET_SNAP, "{}")); }
                    catch (Exception ignored) { ps = new JSONObject(); }
                    prevSnap = ps;
                }
                JSONArray stArr = new JSONArray(metaRaw);
                if (stArr.length() == 0) {
                    JSONArray dbStArr = MirrorDbHelper.getInstance(ctx).loadStationsMetaForBg();
                    if (dbStArr != null && dbStArr.length() > 0) stArr = dbStArr;
                }
                boolean metaEmpty = (stArr.length() == 0);
                JSONObject cfg = new JSONObject(getBgScheduleConfigJson(ctx));
                double lowThresh = cfg.optDouble("lowBalanceThreshold", 0.0);

                LinkedHashMap<String, JSONObject> newUpdates = new LinkedHashMap<String, JSONObject>();
                LinkedHashMap<String, JSONObject> acctMetaPatches = new LinkedHashMap<String, JSONObject>();

                List<WidgetRowCand> allWidgetRows = new ArrayList<WidgetRowCand>();
                int totalElig = 0, totalDone = 0, connectedN = 0, warnStN = 0, okStN = 0;
                double totalUsd = 0.0;
                boolean metaMutated = false;
                boolean interrupted = false;

                // Opt-6 (Plan B): 后台多站点 4 路同源互斥并发预执行（同源多账号仍严格串行，
                // 不并发修改 stArr / newUpdates / allWidgetRows，Phase 2 按原顺序原子落盘）。
                final Map<String, Integer> siteOrigAcctCount = new LinkedHashMap<String, Integer>();
                final Map<String, Integer> apiOrigAcctCount = new LinkedHashMap<String, Integer>();
                for (int si = 0; si < stArr.length(); si++) {
                    JSONObject sOther = stArr.optJSONObject(si);
                    if (sOther == null) continue;
                    JSONArray oa = sOther.optJSONArray("accounts");
                    int acCnt = (oa != null ? oa.length() : 1);
                    String oSite = originOfUrl(sOther.optString("siteUrl", ""));
                    String oApi = originOfUrl(sOther.optString("apiHost", ""));
                    if (oApi.length() == 0) oApi = originOfUrl(sOther.optString("apiBase", ""));
                    if (oSite.length() > 0) {
                        Integer prev = siteOrigAcctCount.get(oSite);
                        siteOrigAcctCount.put(oSite, (prev == null ? 0 : prev.intValue()) + acCnt);
                        Integer prevA = apiOrigAcctCount.get(oSite);
                        apiOrigAcctCount.put(oSite, (prevA == null ? 0 : prevA.intValue()) + acCnt);
                    }
                    if (oApi.length() > 0 && !oApi.equals(oSite)) {
                        Integer prevA2 = apiOrigAcctCount.get(oApi);
                        apiOrigAcctCount.put(oApi, (prevA2 == null ? 0 : prevA2.intValue()) + acCnt);
                    }
                }
                final ConcurrentHashMap<String, Object[]> bgPrefetchMap = new ConcurrentHashMap<String, Object[]>();
                final java.util.HashSet<String> bgScheduledKeys = new java.util.HashSet<String>();
                final Map<String, List<Object[]>> bgOriginGroups = new LinkedHashMap<String, List<Object[]>>();
                final Map<String, String> bgOriginAlias = new LinkedHashMap<String, String>();
                int bgTotalTasks = 0;
                for (int pi = 0; pi < stArr.length(); pi++) {
                    JSONObject pst = stArr.optJSONObject(pi);
                    if (pst == null) continue;
                    JSONArray paccts = pst.optJSONArray("accounts");
                    if (paccts == null) continue;
                    String pOrig = originOfUrl(pst.optString("siteUrl", ""));
                    String pApiOrig = originOfUrl(pst.optString("apiHost", ""));
                    if (pApiOrig.length() == 0) pApiOrig = originOfUrl(pst.optString("apiBase", ""));
                    Integer cSite = pOrig.length() > 0 ? siteOrigAcctCount.get(pOrig) : null;
                    Integer cApi = pApiOrig.length() > 0 ? apiOrigAcctCount.get(pApiOrig) : null;
                    boolean pAllowCm = (cSite == null ? 0 : cSite.intValue()) <= 1;
                    boolean pAllowApiCm = (pApiOrig.length() == 0 || pApiOrig.equals(pOrig))
                            ? pAllowCm : ((cApi == null ? 0 : cApi.intValue()) <= 1);
                    boolean pStCkDis = pst.optBoolean("checkinDisabled", false);
                    long pStClockOff = clampClockOffsetMs(pst.optLong("srvClockOffsetMs", 0L));
                    Integer pStTzMin = parseTzOffsetMin(pst);
                    String pStCkWinStart = pst.optString("ckWindowStart", "");
                    String pStCkWinEnd = pst.optString("ckWindowEnd", "");
                    String gKey1 = pOrig.length() > 0 ? bgOriginAlias.get(pOrig) : null;
                    String gKey2 = pApiOrig.length() > 0 ? bgOriginAlias.get(pApiOrig) : null;
                    String gKey;
                    if (gKey1 != null && gKey2 != null && !gKey1.equals(gKey2)) {
                        gKey = gKey1;
                        List<Object[]> movedGrp = bgOriginGroups.remove(gKey2);
                        if (movedGrp != null && !movedGrp.isEmpty()) {
                            List<Object[]> dstGrp = bgOriginGroups.get(gKey1);
                            if (dstGrp == null) {
                                dstGrp = new ArrayList<Object[]>();
                                bgOriginGroups.put(gKey1, dstGrp);
                            }
                            dstGrp.addAll(movedGrp);
                        }
                        for (Map.Entry<String, String> ae : bgOriginAlias.entrySet()) {
                            if (gKey2.equals(ae.getValue())) ae.setValue(gKey1);
                        }
                    } else if (gKey1 != null) {
                        gKey = gKey1;
                    } else if (gKey2 != null) {
                        gKey = gKey2;
                    } else {
                        gKey = pOrig.length() > 0 ? pOrig : (pApiOrig.length() > 0 ? pApiOrig : ("st#" + pi));
                    }
                    if (pOrig.length() > 0) bgOriginAlias.put(pOrig, gKey);
                    if (pApiOrig.length() > 0) bgOriginAlias.put(pApiOrig, gKey);
                    for (int pj = 0; pj < paccts.length(); pj++) {
                        JSONObject pa = paccts.optJSONObject(pj);
                        if (pa == null) continue;
                        if (pa.optBoolean("banned", false)) continue;
                        boolean pBgSkip = pa.optBoolean("manualReloginRequired", false)
                                || (pa.has("bgEligible") && !pa.optBoolean("bgEligible", true));
                        if (pBgSkip) continue;
                        String pAid = pa.optString("id", "default");
                        String pCredKey = pa.optString("credKey", "");
                        String pAcctKey = pa.optString("acctKey", "");
                        String pCredRaw = storeGet(ctx, pCredKey);
                        JSONObject pCred = null;
                        if (pCredRaw != null && pCredRaw.length() > 2) {
                            try { pCred = new JSONObject(pCredRaw); } catch (Exception ignoredP) {}
                        }
                        boolean pHasKey = pickPrimaryKeyBg(pCred).length() > 0;
                        String pCk = pOrig.length() > 0 ? readCookieHeaderForAcct(ctx, pOrig, pAcctKey, pAllowCm) : null;
                        if (!hasSessionCookieInHeader(pCk) && pApiOrig.length() > 0 && !pApiOrig.equals(pOrig)) {
                            String pCkApi = readCookieHeaderForAcct(ctx, pApiOrig, pAcctKey, pAllowApiCm);
                            if (hasSessionCookieInHeader(pCkApi)) pCk = pCkApi;
                        }
                        boolean pHasStoredCk = hasSessionCookieInHeader(pCk);
                        boolean pHasAuth = pHasStoredCk || (pCred != null && (pCred.optBoolean("sessionOk", false)
                                || pCred.optString("webToken", "").length() > 0
                                || pCred.optString("webAccessToken", "").length() > 0
                                || pCred.optString("webRefresh", "").length() > 0
                                || pCred.optString("webRefreshPending", "").length() > 0
                                || (pCred.optString("token", "").length() > 0 && (pCred.optString("userId", "").trim().length() > 0 || pCred.optString("webUserId", "").trim().length() > 0))));
                        boolean pHasAutoMat = pa.optBoolean("hasPw", false)
                                || "password".equals(pa.optString("reloginMode", ""))
                                || "github".equals(pa.optString("reloginMode", ""))
                                || "linuxdo".equals(pa.optString("reloginMode", ""))
                                || pst.optBoolean("hasPw", false)
                                || "password".equals(pst.optString("reloginMode", ""))
                                || "github".equals(pst.optString("reloginMode", ""))
                                || "linuxdo".equals(pst.optString("reloginMode", ""));
                        JSONObject pCs = pCred != null ? pCred.optJSONObject("connSummary") : null;
                        boolean pHasCs = pCs != null;
                        boolean pCsOk = pHasCs && pCs.optBoolean("ok", false);
                        boolean pCsBgOnly = pHasCs && pCs.optBoolean("bg", false);
                        boolean pUsageDis = pa.optBoolean("usageDisabled", false);
                        long pClockOff = pa.has("srvClockOffsetMs") ? clampClockOffsetMs(pa.optLong("srvClockOffsetMs", pStClockOff)) : pStClockOff;
                        long pNowMs = System.currentTimeMillis();
                        String pToday = stationDayAt(pNowMs, pClockOff, pStTzMin);
                        boolean pInCkWin = isWithinCheckinWindow(pNowMs, pClockOff, pStTzMin, pStCkWinStart, pStCkWinEnd);
                        String pCkState = pa.optString("checkin", "");
                        boolean pCkElig = !pStCkDis && !"none".equals(pCkState) && ("todo".equals(pCkState) || "done".equals(pCkState));
                        boolean pCkDone = pCkElig && "done".equals(pCkState) && pToday.equals(pa.optString("checkinDay", ""));
                        boolean pCkPend = pToday.equals(pa.optString("checkinPendingDay", ""));
                        boolean pSiteOffToday = pToday.equals(pa.optString("siteCkOffDay", ""));
                        boolean pWantRef = doRefresh && (pHasAuth || pHasAutoMat);
                        boolean pWantProbe = doRefresh && pHasKey && !pUsageDis && (!pHasCs || pCsOk || pCsBgOnly);
                        boolean pWantCk = doCheckin && pCkElig && (pHasAuth || pHasAutoMat) && !pCkDone && !pCkPend && !pSiteOffToday && pInCkWin;
                        if (!pWantRef && !pWantProbe && !pWantCk) continue;
                        Double pBal = pa.has("balance") && !pa.isNull("balance") ? pa.optDouble("balance") : null;
                        List<Object[]> grp = bgOriginGroups.get(gKey);
                        if (grp == null) {
                            grp = new ArrayList<Object[]>();
                            bgOriginGroups.put(gKey, grp);
                        }
                        String pTaskKey = pi + "|" + pj;
                        bgScheduledKeys.add(pTaskKey);
                        grp.add(new Object[]{
                                pTaskKey, pst, pCred, pCredKey, pAcctKey, pAid,
                                Boolean.valueOf(pAllowCm), Boolean.valueOf(pAllowApiCm),
                                Boolean.valueOf(pWantRef), Boolean.valueOf(pWantProbe), Boolean.valueOf(pWantCk), pBal
                        });
                        bgTotalTasks++;
                    }
                }
                final boolean usedParallelPrefetch = bgOriginGroups.size() > 1 && bgTotalTasks > 1;
                if (usedParallelPrefetch) {
                    int nThreads = Math.min(4, bgOriginGroups.size());
                    final java.util.concurrent.atomic.AtomicBoolean bgPoolAborted = new java.util.concurrent.atomic.AtomicBoolean(false);
                    final CountDownLatch bgLatch = new CountDownLatch(bgOriginGroups.size());
                    ThreadPoolExecutor bgPool = new ThreadPoolExecutor(
                            nThreads, nThreads, 15L, TimeUnit.SECONDS,
                            new ArrayBlockingQueue<Runnable>(Math.max(8, bgOriginGroups.size() + 2)),
                            new ThreadFactory() {
                                private int seq = 0;
                                @Override public Thread newThread(Runnable r) {
                                    Thread t = new Thread(r, "mirror-bg-sync-" + (++seq));
                                    t.setDaemon(true);
                                    return t;
                                }
                            });
                    try {
                        for (final List<Object[]> grpTasks : bgOriginGroups.values()) {
                            bgPool.execute(new Runnable() {
                                @Override public void run() {
                                    try {
                                        for (Object[] tk : grpTasks) {
                                            if (bgPoolAborted.get() || Thread.currentThread().isInterrupted()
                                                    || (deadlineMs > 0L && System.currentTimeMillis() >= deadlineMs)) {
                                                bgPoolAborted.set(true);
                                                if (runId != null && runId.length() > 0) RustCoreBridge.bgCancelRun(runId);
                                                break;
                                            }
                                            String tkKey = (String) tk[0];
                                            JSONObject tkSt = (JSONObject) tk[1];
                                            JSONObject tkCred = (JSONObject) tk[2];
                                            JSONObject tkRs = bgSyncAccountViaRust(ctx, tkSt, tkCred,
                                                    (String) tk[3], (String) tk[4], (String) tk[5],
                                                    ((Boolean) tk[6]).booleanValue(), ((Boolean) tk[7]).booleanValue(),
                                                    ((Boolean) tk[8]).booleanValue(), ((Boolean) tk[9]).booleanValue(),
                                                    ((Boolean) tk[10]).booleanValue(), (Double) tk[11], deadlineMs, runId);
                                            bgPrefetchMap.put(tkKey, new Object[]{tkRs, tkCred});
                                        }
                                    } finally {
                                        bgLatch.countDown();
                                    }
                                }
                            });
                        }
                        long waitMs = deadlineMs > 0L ? Math.max(500L, (deadlineMs - System.currentTimeMillis()) + 3000L) : 180000L;
                        boolean doneAll = bgLatch.await(waitMs, TimeUnit.MILLISECONDS);
                        if (!doneAll || bgPoolAborted.get()) {
                            interrupted = true;
                            bgPoolAborted.set(true);
                            if (runId != null && runId.length() > 0) RustCoreBridge.bgCancelRun(runId);
                        }
                    } catch (InterruptedException ieBg) {
                        interrupted = true;
                        bgPoolAborted.set(true);
                        if (runId != null && runId.length() > 0) RustCoreBridge.bgCancelRun(runId);
                        Thread.currentThread().interrupt();
                    } finally {
                        bgPool.shutdownNow();
                    }
                }

                for (int i = 0; i < stArr.length(); i++) {
                    if (!usedParallelPrefetch && (Thread.currentThread().isInterrupted() || (deadlineMs > 0L && System.currentTimeMillis() >= deadlineMs))) {
                        interrupted = true;
                        if (runId != null && runId.length() > 0) RustCoreBridge.bgCancelRun(runId);
                        break;
                    }
                    JSONObject st = stArr.optJSONObject(i);
                    if (st == null) continue;
                    JSONArray accts = st.optJSONArray("accounts");
                    if (accts == null) continue;
                    String stId = st.optString("id", "");
                    String stOrigin = originOfUrl(st.optString("siteUrl", ""));
                    String stApiOrigin = originOfUrl(st.optString("apiHost", ""));
                    if (stApiOrigin.length() == 0) stApiOrigin = originOfUrl(st.optString("apiBase", ""));
                    int sameOrigCount = 0;
                    int sameApiOrigCount = 0;
                    for (int si = 0; si < stArr.length(); si++) {
                        JSONObject sOther = stArr.optJSONObject(si);
                        if (sOther == null) continue;
                        JSONArray oa = sOther.optJSONArray("accounts");
                        int acCnt = (oa != null ? oa.length() : 1);
                        if (stOrigin.length() > 0 && stOrigin.equals(originOfUrl(sOther.optString("siteUrl", "")))) {
                            sameOrigCount += acCnt;
                        }
                        if (stApiOrigin.length() > 0) {
                            String oApi = originOfUrl(sOther.optString("apiHost", ""));
                            if (oApi.length() == 0) oApi = originOfUrl(sOther.optString("apiBase", ""));
                            String oSite = originOfUrl(sOther.optString("siteUrl", ""));
                            if (stApiOrigin.equals(oApi) || stApiOrigin.equals(oSite)) {
                                sameApiOrigCount += acCnt;
                            }
                        }
                    }
                    boolean allowCmFallback = sameOrigCount <= 1;
                    boolean allowApiCmFallback = (stApiOrigin.length() == 0 || stApiOrigin.equals(stOrigin))
                            ? allowCmFallback : (sameApiOrigCount <= 1);
                    boolean isVoCny = st.optBoolean("voCny", false);
                    boolean isPts = isPointsStation(st);
                    boolean isTok = isTokensStation(st);
                    String activeAid = st.optString("activeAcctId", "default");
                    boolean stCkDisabled = st.optBoolean("checkinDisabled", false);
                    long stClockOffMs = clampClockOffsetMs(st.optLong("srvClockOffsetMs", 0L));
                    boolean stConn = false;
                    boolean stHasWarn = false;
                    String stWarnTag = "";
                    String stWarnLvl = "err";
                    Double stPrimaryBal = null;
                    boolean stPrimaryPicked = false;
                    boolean stAnyCkElig = false;
                    boolean stAnyCkTodo = false;

                    for (int j = 0; j < accts.length(); j++) {
                        if (!usedParallelPrefetch && (Thread.currentThread().isInterrupted() || (deadlineMs > 0L && System.currentTimeMillis() >= deadlineMs))) {
                            interrupted = true;
                            if (runId != null && runId.length() > 0) RustCoreBridge.bgCancelRun(runId);
                            break;
                        }
                        JSONObject a = accts.optJSONObject(j);
                        if (a == null) continue;
                        try {
                            boolean acctMutated = false;
                            String aid = a.optString("id", "default");
                            boolean isPrimaryAcct = activeAid.equals(aid) || (!stPrimaryPicked && j == 0);
                            String credKey = a.optString("credKey", "");
                            String acctKey = a.optString("acctKey", "");
                            String dispName = a.optString("dispName", st.optString("name", ""));
                            String credRaw = storeGet(ctx, credKey);
                            JSONObject cred = null;
                            if (credRaw != null && credRaw.length() > 2) {
                                try { cred = new JSONObject(credRaw); } catch (Exception ignored) {}
                            }

                            boolean hasKey = pickPrimaryKeyBg(cred).length() > 0;
                            String storedCk = (stOrigin != null && stOrigin.length() > 0)
                                    ? readCookieHeaderForAcct(ctx, stOrigin, acctKey, allowCmFallback) : null;
                            if (!hasSessionCookieInHeader(storedCk)) {
                                String apiOrigCk = originOfUrl(st.optString("apiHost", ""));
                                if (apiOrigCk.length() == 0) apiOrigCk = originOfUrl(st.optString("apiBase", ""));
                                if (apiOrigCk.length() > 0 && !apiOrigCk.equals(stOrigin)) {
                                    storedCk = readCookieHeaderForAcct(ctx, apiOrigCk, acctKey, allowApiCmFallback);
                                }
                            }
                            boolean hasStoredCk = hasSessionCookieInHeader(storedCk);
                            // J-33/W13: token-only account act evidence. If the
                            // live slot is unclaimed, claim it for this account
                            // (commit) so live reads are provably ours; if it
                            // belongs to another account, degrade explicitly
                            // (diag + authDegraded) and never read live.
                            String authDegraded = "";
                            boolean hasCredUid = cred != null && (cred.optString("userId", "").trim().length() > 0 || cred.optString("webUserId", "").trim().length() > 0);
                            boolean tokenOnlyAuth = !hasStoredCk && cred != null
                                    && cred.optString("token", "").length() > 0
                                    && hasCredUid;
                            if (tokenOnlyAuth && stOrigin.length() > 0 && isValidAcctKey(acctKey)) {
                                try {
                                    SharedPreferences ckSpAct = ctx.getApplicationContext()
                                            .getSharedPreferences(PREF_ACCT_COOKIES, Context.MODE_PRIVATE);
                                    String curAct = ckSpAct.getString("act|" + stOrigin, null);
                                    if (curAct == null || curAct.length() == 0) {
                                        if (ckSpAct.edit().putString("act|" + stOrigin, acctKey).commit()) {
                                            appendDiagLog(ctx, "bg-auth", dispName, 0,
                                                    "token-only 账号已写入 act 标志接通 live 槽");
                                        } else {
                                            authDegraded = "act_write_failed";
                                        }
                                    } else if (!curAct.equals(acctKey)) {
                                        authDegraded = "act_other_account";
                                        appendDiagLog(ctx, "bg-auth", dispName, 0,
                                                "live 槽属于其他账号，token-only 降级为仅凭据模式，不读 live");
                                    }
                                } catch (Exception ignoredAct) { authDegraded = "act_check_failed"; }
                            } else if (!hasStoredCk && cred != null && cred.optBoolean("sessionOk", false)
                                    && stOrigin.length() > 0 && isValidAcctKey(acctKey)) {
                                try {
                                    SharedPreferences ckSpAct2 = ctx.getApplicationContext()
                                            .getSharedPreferences(PREF_ACCT_COOKIES, Context.MODE_PRIVATE);
                                    String curAct2 = ckSpAct2.getString("act|" + stOrigin, null);
                                    if (curAct2 == null || curAct2.length() == 0) {
                                        authDegraded = "no_act";
                                        appendDiagLog(ctx, "bg-auth", dispName, 0,
                                                "无 act 标志，降级为快照/凭据模式，不读 live");
                                    }
                                } catch (Exception ignoredAct2) {}
                            }
                            boolean hasAuth = hasStoredCk || (cred != null && (cred.optBoolean("sessionOk", false)
                                    || cred.optString("webToken", "").length() > 0
                                    || cred.optString("webAccessToken", "").length() > 0
                                    || cred.optString("webRefresh", "").length() > 0
                                    || cred.optString("webRefreshPending", "").length() > 0
                                    || (cred.optString("token", "").length() > 0 && hasCredUid)));
                            Double beforeBal = a.has("balance") && !a.isNull("balance") ? a.optDouble("balance") : null;
                            Double curBal = beforeBal;
                            if (hasAuth || hasKey || beforeBal != null) stConn = true;

                            boolean aBanned = a.optBoolean("banned", false);
                            boolean isExpired = false;
                            boolean isWaf = false;
                            boolean isNetErr = false;
                            boolean refSucceeded = false;

                            JSONObject cs = cred != null ? cred.optJSONObject("connSummary") : null;
                            boolean hasCs = cs != null;
                            boolean csOk = hasCs && cs.optBoolean("ok", false);
                            boolean csBgOnly = hasCs && cs.optBoolean("bg", false);
                            boolean csNoKey = hasCs && cs.optBoolean("noKey", false);
                            boolean csExistent = hasCs && cs.optBoolean("existent", false);
                            String metaConnState = a.optString("connState", "");
                            boolean aUsageDisabled = a.optBoolean("usageDisabled", false);
                            long acctClockOffMs = a.has("srvClockOffsetMs") ? clampClockOffsetMs(a.optLong("srvClockOffsetMs", stClockOffMs)) : stClockOffMs;
                            Integer stTzMin = parseTzOffsetMin(st);
                            String stCkWinStart = st.optString("ckWindowStart", "");
                            String stCkWinEnd = st.optString("ckWindowEnd", "");
                            long acctNowMs = System.currentTimeMillis();
                            String stToday = stationDayAt(acctNowMs, acctClockOffMs, stTzMin);
                            boolean inCkWindowBg = isWithinCheckinWindow(acctNowMs, acctClockOffMs, stTzMin, stCkWinStart, stCkWinEnd);
                            String aCkState = a.optString("checkin", "");
                            boolean ckEligible = !aBanned && !stCkDisabled && !"none".equals(aCkState) && ("todo".equals(aCkState) || "done".equals(aCkState));
                            boolean ckDone = ckEligible && "done".equals(aCkState) && stToday.equals(a.optString("checkinDay", ""));
                            if (ckEligible) { totalElig++; stAnyCkElig = true; }
                            String apiProbe = "skip";
                            String ckOutcome = null; long ckOccurredAt = 0L; double deltaUsd = 0.0, deltaPts = 0.0, deltaCny = 0.0, deltaNative = 0.0;
                                String deltaCurIso = "";
                            boolean ckPendingManual = stToday.equals(a.optString("checkinPendingDay", ""));
                            boolean ckSiteOffToday = stToday.equals(a.optString("siteCkOffDay", ""));
                            boolean hasCustomCkApi = st.optJSONObject("ckApi") != null
                                    && st.optJSONObject("ckApi").optString("url", "").trim().length() > 0;
                            String stFamBg = st.optString("adapterResolved", "");
                            if (stFamBg.length() == 0) stFamBg = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
                            boolean isStdApiFamBg = "newapi".equals(stFamBg) || "sub2".equals(stFamBg) || "voapi".equals(stFamBg)
                                    || ("generic".equals(stFamBg) && "chatgpt2api".equals(st.optString("genStyle", "")));
                            JSONObject ckAnchorBg = st.optJSONObject("ckBtnAnchor");
                            boolean hasPageOnlyCfgBg = (st.optJSONArray("ckSteps") != null && st.optJSONArray("ckSteps").length() > 0)
                                    || st.optString("ckBtnSelector", "").trim().length() > 0
                                    || st.optString("ckBtnText", "").trim().length() > 0
                                    || (ckAnchorBg != null && ckAnchorBg.length() > 0)
                                    || st.optString("ckPage", "").trim().length() > 0;
                            // P1-8: needVisible 仅拦截纯页面型站点，不阻断标准接口站后台签到
                            boolean isNeedVisibleBg = st.optBoolean("ckNeedVisible", false) && !hasCustomCkApi && (!isStdApiFamBg || hasPageOnlyCfgBg);
                            boolean isReloginCkBg = st.optBoolean("reloginCk", false);
                            // CR-4b/W39: bgEligible=false / manualReloginRequired
                            // accounts are skipped entirely in background (no
                            // refresh/probe/check-in spin); foreground manual
                            // login clears the flag and re-enables them.
                            boolean metaManualRelogin = a.optBoolean("manualReloginRequired", false);
                            boolean bgSkipManual = metaManualRelogin
                                    || (a.has("bgEligible") && !a.optBoolean("bgEligible", true));
                            if (bgSkipManual && !aBanned && (doRefresh || doCheckin)) skippedManualN++;
                            boolean hasAutoMatBg = a.optBoolean("hasPw", false)
                                    || "password".equals(a.optString("reloginMode", ""))
                                    || "github".equals(a.optString("reloginMode", ""))
                                    || "linuxdo".equals(a.optString("reloginMode", ""))
                                    || st.optBoolean("hasPw", false)
                                    || "password".equals(st.optString("reloginMode", ""))
                                    || "github".equals(st.optString("reloginMode", ""))
                                    || "linuxdo".equals(st.optString("reloginMode", ""));
                            boolean wantRefresh = doRefresh && (hasAuth || hasAutoMatBg) && !aBanned && !bgSkipManual;
                            boolean wantProbe = doRefresh && hasKey && !aBanned && !aUsageDisabled && !bgSkipManual && (!hasCs || csOk || csBgOnly);
                            // R52/J-37: needVisible 纯页面站也进 Rust 判定，pageExecTask 由后台离屏执行器真执行。
                            boolean wantCheckin = doCheckin && ckEligible && (hasAuth || hasAutoMatBg) && !ckDone && !ckPendingManual && !ckSiteOffToday && !bgSkipManual && inCkWindowBg;
                            // P1-8: 后台三道门拦截写明结构化原因码并回传 UI/日志，禁止静默不签
                            String ckSkipReason = "";
                            String ckSkipText = "";
                            String ckMethodUsed = "";
                            boolean manualReloginReq = false;
                            String bgReasonCode = "";
                            boolean pageModePending = false;
                            boolean bgConfirmPending = false;
                            String bgServerDateUntrusted = "";
                            JSONObject bgQuarantineSummary = null;
                            boolean bgBannedNow = false;
                            String bgBanReason = "";
                            boolean bgSpInvalidated = false;
                            JSONObject bgPluginMeta = null;
                            long credGenBg = cred != null ? cred.optLong("credGen", 0L) : 0L;
                            if (doCheckin && !ckDone) {
                                if (bgSkipManual && ckEligible) {
                                    ckSkipReason = "manual_relogin_required";
                                    ckSkipText = "需手动重新登录，后台已停止重试";
                                } else if (!ckEligible) {
                                    ckSkipReason = aBanned ? "account_banned" : (stCkDisabled ? "checkin_disabled" : "ck_ineligible");
                                    ckSkipText = aBanned ? "账号已封禁" : (stCkDisabled ? "已关闭签到" : "当前账号未开启签到");
                                } else if (ckSiteOffToday) {
                                    ckSkipReason = "checkin_disabled_by_site";
                                    ckSkipText = "站方今日已关闭签到，自动跳过";
                                } else if (!hasAuth && !hasAutoMatBg) {
                                    ckSkipReason = "no_auth";
                                    ckSkipText = "缺少有效登录凭据/会话 Cookie";
                                    manualCk++;
                                } else if (!inCkWindowBg) {
                                    ckSkipReason = "outside_checkin_window";
                                    ckSkipText = "分站签到时间窗外（" + stCkWinStart + "–" + stCkWinEnd + "），本次后台安全跳过";
                                    windowDeferredCk++;
                                } else if (ckPendingManual) {
                                    ckSkipReason = "ambiguous_guard_pending";
                                    ckSkipText = "当日存在未确认签到提交，已防重跳过";
                                }
                                if (ckSkipReason.length() > 0 && ckEligible && !ckPendingManual) {
                                    appendDiagLog(ctx, "bg-ck-gate", dispName, 0, "[" + ckSkipReason + "] " + ckSkipText);
                                }
                            }
                            String curTaskKey = i + "|" + j;
                            Object[] pfHit = usedParallelPrefetch ? bgPrefetchMap.remove(curTaskKey) : null;
                            if (wantRefresh || wantProbe || wantCheckin) {
                                JSONObject rs;
                                if (pfHit != null && pfHit[0] instanceof JSONObject) {
                                    rs = (JSONObject) pfHit[0];
                                    if (pfHit[1] instanceof JSONObject) cred = (JSONObject) pfHit[1];
                                } else if (usedParallelPrefetch && bgScheduledKeys.contains(curTaskKey)) {
                                    interrupted = true;
                                    rs = null;
                                } else {
                                    rs = bgSyncAccountViaRust(ctx, st, cred, credKey, acctKey, aid,
                                            allowCmFallback, allowApiCmFallback, wantRefresh, wantProbe, wantCheckin, curBal, deadlineMs, runId);
                                }
                                if (rs != null) {
                                manualReloginReq = rs.optBoolean("manualReloginRequired", false);
                                bgConfirmPending = rs.optBoolean("checkinConfirmPending", false);
                                bgServerDateUntrusted = rs.optString("serverDateUntrusted", "");
                                bgQuarantineSummary = rs.optJSONObject("identityQuarantine");
                                bgReasonCode = rs.optString("reasonCode", "");
                                if (rs.optBoolean("pageModeTerminal", false)) pageModeTerminalN++;
                                if (rs.optBoolean("pageModePending", false)) {
                                    // J-37/R52: 后台已真执行页面签到仍未完成
                                    // （人机/页面不符/未确认等）才 pending+通知，
                                    // 绝不标 done、绝不假装。
                                    pageModePending = true;
                                    pageModePendingN++;
                                    ckSkipReason = bgReasonCode.length() > 0 ? bgReasonCode
                                            : "page_mode_foreground_required";
                                    ckSkipText = ckSkipReason.startsWith("relogin_bg_")
                                            ? reloginReasonText(ckSkipReason)
                                            : pageExecReasonText(ckSkipReason);
                                    if (pageModeNames.length() > 0) pageModeNames.append("、");
                                    pageModeNames.append(dispName);
                                    if (ckSkipText.length() > 0) {
                                        if (pageModeReasons.length() > 0) pageModeReasons.append("\n");
                                        pageModeReasons.append(dispName).append("：").append(ckSkipText);
                                    }
                                    appendDiagLog(ctx, "bg-ck-gate", dispName, 0,
                                            "[" + ckSkipReason + "] 后台页面真执行未完成，已标 pending 并通知，未标完成");
                                } else if (bgReasonCode.startsWith("page_exec_") || bgReasonCode.startsWith("relogin_bg_")) {
                                    ckSkipReason = bgReasonCode;
                                    ckSkipText = bgReasonCode.startsWith("relogin_bg_")
                                            ? reloginReasonText(bgReasonCode)
                                            : pageExecReasonText(bgReasonCode);
                                    if (bgReasonCode.startsWith("relogin_bg_") && !"relogin_bg_done".equals(bgReasonCode)) reloginCkN++;
                                }
                                if (rs.optString("skipReason", "").length() > 0 && ckSkipReason.length() == 0) {
                                    ckSkipReason = rs.optString("skipReason", "");
                                }
                                if (rs.optString("checkinMethod", "").length() > 0) {
                                    ckMethodUsed = rs.optString("checkinMethod", "");
                                }
                                // Process the returned outcome even if interrupted:
                                // Rust may already have POSTed check-in / rotated
                                // credentials; discarding it loses checkinDay and
                                // the catch-up run would re-POST. Loop tops stop
                                // further accounts.
                                // INT-6/R43: upstream HTTP Date is untrusted and
                                // must not set the ledger day/clock offset. Rust
                                // no longer emits `date` (serverDateUntrusted is
                                // display-only); day derives from local tz +
                                // business date fields already in meta.
                                ckOutcome = rs.has("checkinOutcome") ? rs.optString("checkinOutcome", null) : null;
                                if (ckOutcome != null) ckOccurredAt = System.currentTimeMillis();
                                if (rs.optBoolean("spInvalidated", false)) bgSpInvalidated = true;
                                if (rs.optJSONObject("plugin") != null) bgPluginMeta = rs.optJSONObject("plugin");
                                if (rs.optBoolean("banned", false) || "banned".equals(ckOutcome)) {
                                    bgBannedNow = true;
                                    aBanned = true;
                                    bgBanReason = rs.optString("banReason", "账号已被封禁");
                                    a.put("banned", true);
                                    a.put("state", "banned");
                                    acctMutated = true;
                                    metaMutated = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, 403, "后台检测到账号封禁：" + bgBanReason);
                                }
                                if (rs.optBoolean("wafBlocked", false)) {
                                    isWaf = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, rs.optInt("refStatus", 0), "后台刷新命中人机盾/HTML页，保留登录态");
                                }
                                if (rs.optBoolean("expired", false)) {
                                    isExpired = true;
                                    expiredTotal++;
                                    String famBg = st.optString("adapterResolved", "");
                                    if (famBg.length() == 0) famBg = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
                                    markBgSessionExpired(ctx, cred, credKey, "sub2".equals(famBg) || "voapi".equals(famBg));
                                    a.put("state", "needlogin");
                                    acctMutated = true;
                                    metaMutated = true;
                                    // P1-8: expired 后台告警冷却（6 小时内不重复上报同一账号）
                                    String expCoolKey = "bg_exp_alert|" + (acctKey != null && acctKey.length() > 0 ? acctKey : (stId + "|" + aid));
                                    long nowExpMs = System.currentTimeMillis();
                                    long lastExpAlert = nativePrefs(ctx).getLong(expCoolKey, 0L);
                                    if (!rs.optBoolean("expiredSuppressed", false) && (nowExpMs - lastExpAlert >= 6L * 60L * 60L * 1000L)) {
                                        expiredN++;
                                        nativePrefs(ctx).edit().putLong(expCoolKey, nowExpMs).commit();
                                        if (alertNames.length() > 0) alertNames.append("、");
                                        alertNames.append(dispName).append("(掉线)");
                                        if (!"expired".equals(ckOutcome)) {
                                            appendDiagLog(ctx, "bg-ref", dispName,
                                                    rs.optInt("refStatus", 0) > 0 ? rs.optInt("refStatus", 0) : 401,
                                                    "后台刷新 401/403 登录失效");
                                        }
                                    }
                                } else if (rs.optBoolean("refOk", false) && rs.has("balance") && !rs.isNull("balance")) {
                                    String expCoolClrKey = "bg_exp_alert|" + (acctKey != null && acctKey.length() > 0 ? acctKey : (stId + "|" + aid));
                                    if (nativePrefs(ctx).contains(expCoolClrKey)) {
                                        nativePrefs(ctx).edit().remove(expCoolClrKey).commit();
                                    }
                                    curBal = rs.optDouble("balance");
                                    a.put("balance", curBal);
                                    a.put("state", "ok");
                                    acctMutated = true;
                                    metaMutated = true;
                                    refSucceeded = true;
                                    refOk++;
                                } else if (rs.optBoolean("netError", false)) {
                                    isNetErr = true;
                                    a.put("state", "error");
                                    acctMutated = true;
                                    metaMutated = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, rs.optInt("refStatus", 0), "后台刷新网络或服务端异常");
                                }
                                if (rs.has("apiProbe")) {
                                    apiProbe = rs.optString("apiProbe", "skip");
                                    if ("ok".equals(apiProbe) && csBgOnly && !csOk) {
                                        a.put("connState", "ok");
                                        acctMutated = true;
                                        metaMutated = true;
                                        csOk = true;
                                    }
                                }
                                if ("done".equals(ckOutcome) || "already".equals(ckOutcome)) {
                                    stToday = stationDayAt(ckOccurredAt, acctClockOffMs, stTzMin);
                                    ckDone = true;
                                    a.put("checkin", "done");
                                    a.put("checkinDay", stToday);
                                    a.remove("checkinPendingDay");
                                    acctMutated = true;
                                    metaMutated = true;
                                    if ("done".equals(ckOutcome)) okCk++; else alreadyCk++;
                                    deltaUsd = rs.optDouble("deltaUsd", 0.0);
                                    deltaPts = rs.optDouble("deltaPoints", 0.0);
                                    deltaCny = rs.optDouble("deltaCny", 0.0);
                                    deltaNative = rs.optDouble("deltaNative", 0.0);
                                    deltaCurIso = rs.optString("deltaCurrency", "").trim().toUpperCase(Locale.US);
                                    if (deltaUsd > 0.0001) totalDeltaUsd += deltaUsd;
                                } else if ("site_disabled".equals(ckOutcome)) {
                                    stToday = stationDayAt(ckOccurredAt, acctClockOffMs, stTzMin);
                                    a.put("siteCkOffDay", stToday);
                                    a.remove("checkinPendingDay");
                                    acctMutated = true;
                                    metaMutated = true;
                                    if (ckSkipReason.length() == 0) ckSkipReason = "checkin_disabled_by_site";
                                    if (ckSkipText.length() == 0) ckSkipText = "站方已关闭签到（今日自动跳过）";
                                    appendDiagLog(ctx, "bg-ck", dispName, 200, "[" + ckSkipReason + "] " + ckSkipText);
                                } else if ("banned".equals(ckOutcome) || bgBannedNow) {
                                    // 封禁为后台终局，绝不计入 manualCk 触发全天 8 次无效重试
                                    if (ckSkipReason.length() == 0) ckSkipReason = "account_banned";
                                    if (ckSkipText.length() == 0) ckSkipText = bgBanReason.length() > 0 ? bgBanReason : "账号已封禁";
                                } else if ("retry".equals(ckOutcome)) {
                                    manualCk++;
                                    retryableCk++;
                                } else if (ckOutcome != null && !"expired".equals(ckOutcome)) {
                                    if ("manual".equals(ckOutcome) && rs.optBoolean("ckAmbiguousManual", false)) {
                                        stToday = stationDayAt(ckOccurredAt, acctClockOffMs, stTzMin);
                                        a.put("checkinPendingDay", stToday);
                                        acctMutated = true;
                                        metaMutated = true;
                                    }
                                    manualCk++;
                                } else if (pageModePending && !"done".equals(ckOutcome) && !"already".equals(ckOutcome)) {
                                    manualCk++;
                                } else if (ckOutcome == null && !ckDone && !isExpired && ckEligible && !isReloginCkBg && rs.optBoolean("checkedInHint", false)) {
                                    // 后台静默刷新收到服务端明确的今日已签信号（如官网手动签到）：同步原生元数据、小组件与前台
                                    ckOccurredAt = System.currentTimeMillis();
                                    stToday = stationDayAt(ckOccurredAt, acctClockOffMs, stTzMin);
                                    ckDone = true;
                                    ckOutcome = "already";
                                    pageModePending = false;
                                    ckSkipReason = "";
                                    ckSkipText = "";
                                    a.put("checkin", "done");
                                    a.put("checkinDay", stToday);
                                    a.remove("checkinPendingDay");
                                    acctMutated = true;
                                    metaMutated = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, 200, "后台刷新同步到官网今日已签到状态");
                                } else if (wantCheckin && !isExpired && (rs.optBoolean("persistFailed", false) || !rs.optBoolean("ok", true))) {
                                    // write-ahead 落盘失败或同步未成功时跳过签到，不得把当日标 done，计入可重试
                                    manualCk++;
                                    retryableCk++;
                                }
                                }
                            }
                            if (doCheckin && ckEligible && ckPendingManual && !ckDone && !pageModePending) {
                                manualCk++;
                                pageModePending = true;
                                pageModePendingN++;
                                pageModeTerminalN++;
                                if (pageModeNames.length() > 0) pageModeNames.append("、");
                                pageModeNames.append(dispName);
                                if (ckSkipText.length() > 0) {
                                    if (pageModeReasons.length() > 0) pageModeReasons.append("\n");
                                    pageModeReasons.append(dispName).append("：").append(ckSkipText);
                                }
                                appendDiagLog(ctx, "bg-ck-gate", dispName, 0, "[" + ckSkipReason + "] " + ckSkipText);
                            }

                            if (ckEligible && !"site_disabled".equals(ckOutcome)) {
                                if (ckDone) totalDone++;
                                else stAnyCkTodo = true;
                            }
                            double effLowTh = st.optDouble("lowBalThreshold", 0.0);
                            if (Double.isNaN(effLowTh) || Double.isInfinite(effLowTh) || effLowTh <= 0.0) effLowTh = lowThresh;
                            if (curBal != null && curBal >= 0 && !isPts && !isTok) {
                                if (!isVoCny) totalUsd += curBal; // CNY 不折美元、不进 USD 合计
                                if (effLowTh > 0 && curBal < effLowTh) {
                                    lowBalN++;
                                    if (alertNames.length() > 0) alertNames.append("、");
                                    alertNames.append(dispName).append("(").append(formatWidgetVal(st, curBal)).append(")");
                                }
                            }
                            if (j == 0 && "subscription".equalsIgnoreCase(st.optString("billingMode", ""))) {
                                String subExpStr = st.optString("subExpireAt", "").trim();
                                if (subExpStr.length() >= 10) {
                                    try {
                                        java.text.SimpleDateFormat sdfExp = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US);
                                        sdfExp.setLenient(false);
                                        java.text.ParsePosition ppExp = new java.text.ParsePosition(0);
                                        java.util.Date expD = sdfExp.parse(subExpStr.substring(0, 10), ppExp);
                                        if (ppExp.getIndex() != 10) expD = null;
                                        if (expD != null) {
                                            long daysLeft = (long) Math.ceil((expD.getTime() - System.currentTimeMillis()) / 86400000.0);
                                            st.put("subDaysLeft", daysLeft);
                                            if (daysLeft <= 3) {
                                                lowBalN++;
                                                if (alertNames.length() > 0) alertNames.append("、");
                                                alertNames.append(dispName).append(daysLeft <= 0 ? "(套餐已到期)" : ("(套餐剩" + daysLeft + "天)"));
                                            }
                                        }
                                    } catch (Exception ignoredExp) {}
                                }
                            }

                            String acctWarnTag = "";
                            String acctWarnLvl = "err";
                            String prevState = a.optString("state", "");
                            if (aBanned) {
                                acctWarnTag = "封禁";
                                acctWarnLvl = "err";
                            } else if (isExpired || (!hasAuth && "needlogin".equals(prevState))) {
                                acctWarnTag = "掉线";
                                acctWarnLvl = "warn";
                            } else if (!aUsageDisabled && hasCs && !csOk) {
                                if (csNoKey) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                                else if (csExistent) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                                else { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                            } else if (!aUsageDisabled && !hasCs && ("fail".equals(metaConnState) || "existent".equals(metaConnState) || "nokey".equals(metaConnState))) {
                                if ("nokey".equals(metaConnState)) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                                else if ("existent".equals(metaConnState)) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                                else { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                            } else if (!aUsageDisabled && ("fail".equals(apiProbe) || "net_err".equals(apiProbe))) {
                                acctWarnTag = "不通";
                                acctWarnLvl = "err";
                            } else if (isNetErr) {
                                acctWarnTag = "异常";
                                acctWarnLvl = "err";
                            } else if (isWaf) {
                                acctWarnTag = "盾拦";
                                acctWarnLvl = "warn";
                            } else if ("error".equals(prevState) && !refSucceeded) {
                                acctWarnTag = "异常";
                                acctWarnLvl = "err";
                            }

                            if (acctWarnTag.length() > 0) {
                                if (!stHasWarn || ("warn".equals(stWarnLvl) && "err".equals(acctWarnLvl))) {
                                    stHasWarn = true;
                                    stWarnTag = acctWarnTag;
                                    stWarnLvl = acctWarnLvl;
                                }
                            }

                            if (curBal != null) {
                                stPrimaryBal = (stPrimaryBal == null ? 0.0 : stPrimaryBal) + curBal;
                                stPrimaryPicked = true;
                            }

                            String uk = stId + "|" + aid;
                            if (acctMutated) {
                                JSONObject mp = new JSONObject();
                                if (a.has("balance") && !a.isNull("balance")) mp.put("balance", a.optDouble("balance"));
                                mp.put("state", a.optString("state", ""));
                                mp.put("checkin", a.optString("checkin", ""));
                                mp.put("checkinDay", a.optString("checkinDay", ""));
                                mp.put("checkinPendingDay", a.optString("checkinPendingDay", ""));
                                mp.put("siteCkOffDay", a.optString("siteCkOffDay", ""));
                                if (a.optBoolean("banned", false)) mp.put("banned", true);
                                if (a.has("connState")) mp.put("connState", a.optString("connState", ""));
                                acctMetaPatches.put(uk, mp);
                                // Atomic per-account commit: process death or
                                // interruption after this point cannot lose
                                // checkinDay and cause a duplicate POST.
                                LinkedHashMap<String, JSONObject> singlePatch =
                                        new LinkedHashMap<String, JSONObject>();
                                singlePatch.put(uk, mp);
                                commitAcctMetaPatches(ctx, singlePatch, today);
                            }

                            boolean apiProbeBad = "fail".equals(apiProbe) || "net_err".equals(apiProbe);
                            boolean apiProbeRecovered = "ok".equals(apiProbe) && csBgOnly && !hasCs;
                            if (refSucceeded || ckOutcome != null || isExpired || isNetErr || apiProbeBad || "ok".equals(apiProbe) || (ckSkipReason.length() > 0 && ckEligible) || pageModePending || manualReloginReq || bgSkipManual || bgReasonCode.length() > 0 || authDegraded.length() > 0 || bgConfirmPending || bgQuarantineSummary != null || bgBannedNow || bgSpInvalidated) {
                                long nowTs = System.currentTimeMillis();
                                JSONObject up = new JSONObject();
                                up.put("stId", stId);
                                up.put("acctId", aid);
                                up.put("at", nowTs);
                                if (refSucceeded && curBal != null && curBal >= 0) {
                                    up.put("balance", curBal);
                                    up.put("balFresh", true);
                                    up.put("balAt", nowTs);
                                }
                                long effCkAt = ckOccurredAt > 0L ? ckOccurredAt : nowTs;
                                String effBizDay = stationDayAt(effCkAt, acctClockOffMs, stTzMin);
                                if (acctClockOffMs != 0L) up.put("srvClockOffsetMs", acctClockOffMs);
                                if ("site_disabled".equals(ckOutcome)) { up.put("siteDisabledToday", true); up.put("siteDisabledDay", effBizDay); up.put("siteDisabledReason", ckSkipText.length() > 0 ? ckSkipText : "站方已关闭签到"); }
                                if ("done".equals(ckOutcome) || "already".equals(ckOutcome)) { up.put("checkinDone", true); up.put("siteEnabled", true); up.put("checkinDay", effBizDay); up.put("checkinAt", effCkAt); }
                                if (deltaUsd > 0.0001) { up.put("deltaUsd", deltaUsd); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("usd", deltaUsd).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                else if (deltaPts > 0.0001) { up.put("deltaPoints", deltaPts); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("points", deltaPts).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                else if (deltaCny > 0.0001) { up.put("deltaCny", deltaCny); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("cny", deltaCny).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                else if (deltaNative > 0.0001 && deltaCurIso.length() > 0) { up.put("deltaNative", deltaNative); up.put("deltaCurrency", deltaCurIso); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("nativeAmt", deltaNative).put("currency", deltaCurIso).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                if (isExpired) {
                                    up.put("expired", true);
                                    up.put("expiredAt", nowTs);
                                    if (manualReloginReq || (cred != null && cred.optBoolean("webRefreshManualRequired", false))) {
                                        up.put("manualReloginRequired", true);
                                    }
                                } else if (refSucceeded) up.put("expired", false);
                                // J-40/J-44/W16: reason code + generation always
                                // written back when present, not only on expiry.
                                String effReason = bgReasonCode.length() > 0 ? bgReasonCode : ckSkipReason;
                                if (effReason.length() > 0) {
                                    up.put("reasonCode", effReason);
                                    up.put("reasonDay", effBizDay);
                                }
                                if (bgBannedNow) {
                                    up.put("banned", true);
                                    if (bgBanReason.length() > 0) up.put("banReason", bgBanReason);
                                }
                                if (bgSpInvalidated) up.put("spInvalidated", true);
                                if (bgPluginMeta != null) up.put("plugin", bgPluginMeta);
                                if (manualReloginReq || bgSkipManual) up.put("manualReloginRequired", true);
                                // CR-4c: manual flag is cleared by JS producers
                                // (login proven valid / checkinDone in
                                // bgReasonApply); background never runs a
                                // manual-flagged account, so no false write
                                // is produced here (dead branch removed).
                                up.put("gen", bgGen);
                                long credGenNow = cred != null ? cred.optLong("credGen", credGenBg) : credGenBg;
                                if (credGenNow > 0L) up.put("credGen", credGenNow);
                                if (pageModePending) up.put("checkinPending", true);
                                // INT-5 + R52: pending 显式真/假回写，JS 据 false 清旧 pending。
                                if (pageModePending || bgReasonCode.startsWith("page_exec_")
                                        || "done".equals(ckOutcome) || "already".equals(ckOutcome)) {
                                    up.put("pageModePending", pageModePending);
                                }
                                if (bgConfirmPending) up.put("checkinConfirmPending", true);
                                if (bgServerDateUntrusted.length() > 0) {
                                    up.put("serverDateUntrusted", bgServerDateUntrusted);
                                }
                                JSONObject iqSum = bgQuarantineSummary;
                                if (iqSum != null) up.put("identityQuarantine", iqSum);
                                else if (cred != null && cred.optJSONObject("identityQuarantine") == null
                                        && cred.optString("webRefreshQuarantined", "").length() == 0) {
                                    // explicitly cleared (adopt/discard/expired): JS drops summary+action
                                    up.put("identityQuarantine", JSONObject.NULL);
                                }
                                if (authDegraded.length() > 0) up.put("authDegraded", authDegraded);
                                if (isNetErr) up.put("netError", true);
                                else if (refSucceeded) up.put("netError", false);
                                up.put("wafBlocked", isWaf);
                                if (apiProbeBad || "ok".equals(apiProbe)) {
                                    up.put("apiProbe", apiProbe);
                                }
                                if (ckSkipReason.length() > 0) {
                                    up.put("ckSkipReason", ckSkipReason);
                                    if (ckSkipText.length() > 0) up.put("ckSkipText", ckSkipText);
                                }
                                if (ckMethodUsed.length() > 0) {
                                    up.put("checkinMethod", ckMethodUsed);
                                }
                                newUpdates.put(uk, up);
                            }
                        } catch (Exception acctEx) {
                            appendDiagLogEx(ctx, "WARN", "bg-acct", st.optString("name", ""), 0,
                                    "单账号后台同步跳过: " + formatThrowableBrief(acctEx), false);
                        }
                    }

                    if (stConn) connectedN++;
                    if (stHasWarn) warnStN++;
                    else if (stConn) okStN++;

                    String stCkBadge = stAnyCkElig ? (stAnyCkTodo ? "todo" : "done") : "";
                    JSONObject wi = new JSONObject();
                    wi.put("name", st.optString("name", ""));
                    wi.put("val", formatWidgetVal(st, stPrimaryBal));
                    wi.put("ok", !stHasWarn);
                    if (stHasWarn) {
                        wi.put("tag", stWarnTag);
                        wi.put("lvl", stWarnLvl);
                    }
                    wi.put("ck", stCkBadge);

                    WidgetRowCand cand = new WidgetRowCand();
                    cand.origIdx = i;
                    cand.row = wi;
                    if (stHasWarn && "err".equals(stWarnLvl)) cand.priority = 0;
                    else if (stHasWarn) cand.priority = 1;
                    else if ("todo".equals(stCkBadge)) cand.priority = 2;
                    else if (stConn) cand.priority = 3;
                    else cand.priority = 4;
                    allWidgetRows.add(cand);
                }

                // Mirror background updates directly into SQLite (accounts + checkin_ledger) for instant durability
                try {
                    if (!newUpdates.isEmpty()) {
                        JSONArray dbBgUps = new JSONArray();
                        for (JSONObject nuObj : newUpdates.values()) dbBgUps.put(nuObj);
                        MirrorDbHelper.getInstance(ctx).applyBackgroundUpdates(dbBgUps);
                    }
                } catch (Throwable ignoredBgDb) {}

                // Merge pending updates safely under UPDATES_LOCK without discarding prior unconsumed valid data
                synchronized (UPDATES_LOCK) {
                    LinkedHashMap<String, JSONObject> upMap = new LinkedHashMap<String, JSONObject>();
                    try {
                        JSONArray oldUps = new JSONArray(nativePrefs(ctx).getString(KEY_BG_UPDATES, "[]"));
                        for (int u = 0; u < oldUps.length(); u++) {
                            JSONObject o = oldUps.optJSONObject(u);
                            if (o == null) continue;
                            String uk = o.optString("stId", "") + "|" + o.optString("acctId", "default");
                            upMap.put(uk, o);
                        }
                    } catch (Exception ignored) {}
                    for (Map.Entry<String, JSONObject> ent : newUpdates.entrySet()) {
                        String uk = ent.getKey();
                        JSONObject nu = ent.getValue();
                        JSONObject prev = upMap.get(uk);
                        if (prev == null) {
                            upMap.put(uk, nu);
                        } else {
                            /* v4.0.27 B1：余额采样时间 balAt 与状态时间 at 独立维护，网络失败绝不推进 balAt */
                            long nuAt = nu.optLong("at", System.currentTimeMillis());
                            if (!prev.has("balAt") && prev.optBoolean("balFresh", false)) {
                                prev.put("balAt", prev.optLong("at", 0L));
                            }
                            prev.put("at", Math.max(prev.optLong("at", 0L), nuAt));
                            if (nu.optBoolean("balFresh", false) && nu.has("balance")) {
                                long nuBalAt = nu.optLong("balAt", nuAt);
                                if (nuBalAt >= prev.optLong("balAt", 0L)) {
                                    prev.put("balance", nu.optDouble("balance"));
                                    prev.put("balFresh", true);
                                    prev.put("balAt", nuBalAt);
                                }
                            }
                            String prevCkDay = prev.optString("checkinDay", "");
                            if (nu.optBoolean("checkinDone", false)) {
                                String nuDay = nu.optString("checkinDay", today);
                                if (prevCkDay.length() == 0 || nuDay.compareTo(prevCkDay) >= 0) {
                                    prev.put("checkinDone", true);
                                    prev.put("checkinDay", nuDay);
                                    if (nu.has("checkinAt")) prev.put("checkinAt", nu.optLong("checkinAt", nuAt));
                                }
                            }
                            /* v4.0.27 B3：多日未读签到进账按业务日期累积保留在 deltaLedger，绝不丢前一日收益 */
                            LinkedHashMap<String, double[]> ledgerByDay = new LinkedHashMap<String, double[]>();
                            LinkedHashMap<String, String> nativeCurByDay = new LinkedHashMap<String, String>();
                            JSONArray prevLedger = prev.optJSONArray("deltaLedger");
                            if (prevLedger != null && prevLedger.length() > 0) {
                                for (int li = 0; li < prevLedger.length(); li++) {
                                    JSONObject lo = prevLedger.optJSONObject(li);
                                    if (lo == null) continue;
                                    String ld = lo.optString("day", "");
                                    if (ld.length() == 0) continue;
                                    double[] acc = ledgerByDay.get(ld);
                                    if (acc == null) { acc = new double[]{0.0, 0.0, 0.0, 0.0}; ledgerByDay.put(ld, acc); }
                                    acc[0] += lo.optDouble("usd", 0.0);
                                    acc[1] += lo.optDouble("points", 0.0);
                                    acc[2] += lo.optDouble("cny", 0.0);
                                    acc[3] += lo.optDouble("nativeAmt", 0.0);
                                    String lc = lo.optString("currency", "").trim().toUpperCase(Locale.US);
                                    if (lc.length() > 0) nativeCurByDay.put(ld, lc);
                                }
                            } else {
                                double pUsd = prev.optDouble("deltaUsd", 0.0);
                                double pPts = prev.optDouble("deltaPoints", 0.0);
                                double pCny = prev.optDouble("deltaCny", 0.0);
                                double pNat = prev.optDouble("deltaNative", 0.0);
                                String pCur = prev.optString("deltaCurrency", "").trim().toUpperCase(Locale.US);
                                String pDay = prev.optString("deltaDay", prevCkDay);
                                if ((pUsd > 0.0001 || pPts > 0.0001 || pCny > 0.0001 || pNat > 0.0001) && pDay.length() > 0) {
                                    ledgerByDay.put(pDay, new double[]{pUsd, pPts, pCny, pNat});
                                    if (pCur.length() > 0) nativeCurByDay.put(pDay, pCur);
                                }
                            }
                            JSONArray nuLedger = nu.optJSONArray("deltaLedger");
                            if (nuLedger != null && nuLedger.length() > 0) {
                                for (int li = 0; li < nuLedger.length(); li++) {
                                    JSONObject lo = nuLedger.optJSONObject(li);
                                    if (lo == null) continue;
                                    String ld = lo.optString("day", today);
                                    double[] acc = ledgerByDay.get(ld);
                                    if (acc == null) { acc = new double[]{0.0, 0.0, 0.0, 0.0}; ledgerByDay.put(ld, acc); }
                                    boolean sameGrant = prev.optBoolean("checkinDone", false)
                                            && nu.optBoolean("checkinDone", false)
                                            && ld.equals(prevCkDay);
                                    if (sameGrant) {
                                        acc[0] = Math.max(acc[0], lo.optDouble("usd", 0.0));
                                        acc[1] = Math.max(acc[1], lo.optDouble("points", 0.0));
                                        acc[2] = Math.max(acc[2], lo.optDouble("cny", 0.0));
                                        acc[3] = Math.max(acc[3], lo.optDouble("nativeAmt", 0.0));
                                    } else {
                                        acc[0] += lo.optDouble("usd", 0.0);
                                        acc[1] += lo.optDouble("points", 0.0);
                                        acc[2] += lo.optDouble("cny", 0.0);
                                        acc[3] += lo.optDouble("nativeAmt", 0.0);
                                    }
                                    String lc = lo.optString("currency", "").trim().toUpperCase(Locale.US);
                                    if (lc.length() > 0) nativeCurByDay.put(ld, lc);
                                }
                            } else {
                                double nUsd = nu.optDouble("deltaUsd", 0.0);
                                double nPts = nu.optDouble("deltaPoints", 0.0);
                                double nCny = nu.optDouble("deltaCny", 0.0);
                                double nNat = nu.optDouble("deltaNative", 0.0);
                                String nCur = nu.optString("deltaCurrency", "").trim().toUpperCase(Locale.US);
                                String nDay = nu.optString("deltaDay", today);
                                if ((nUsd > 0.0001 || nPts > 0.0001 || nCny > 0.0001 || nNat > 0.0001) && nDay.length() > 0) {
                                    double[] acc = ledgerByDay.get(nDay);
                                    if (acc == null) { acc = new double[]{0.0, 0.0, 0.0, 0.0}; ledgerByDay.put(nDay, acc); }
                                    acc[0] += nUsd;
                                    acc[1] += nPts;
                                    acc[2] += nCny;
                                    acc[3] += nNat;
                                    if (nCur.length() > 0) nativeCurByDay.put(nDay, nCur);
                                }
                            }
                            if (!ledgerByDay.isEmpty()) {
                                JSONArray mergedLedger = new JSONArray();
                                String latestDay = "";
                                double totalLedgerUsd = 0.0;
                                double totalLedgerPts = 0.0;
                                double totalLedgerCny = 0.0;
                                double totalLedgerNat = 0.0;
                                String latestNatCur = "";
                                for (Map.Entry<String, double[]> le : ledgerByDay.entrySet()) {
                                    JSONObject item = new JSONObject();
                                    item.put("day", le.getKey());
                                    if (le.getValue()[0] > 0.0001) { item.put("usd", le.getValue()[0]); totalLedgerUsd += le.getValue()[0]; }
                                    if (le.getValue()[1] > 0.0001) { item.put("points", le.getValue()[1]); totalLedgerPts += le.getValue()[1]; }
                                    if (le.getValue()[2] > 0.0001) { item.put("cny", le.getValue()[2]); totalLedgerCny += le.getValue()[2]; }
                                    if (le.getValue()[3] > 0.0001) {
                                        item.put("nativeAmt", le.getValue()[3]);
                                        String nc = nativeCurByDay.get(le.getKey());
                                        if (nc != null && nc.length() > 0) { item.put("currency", nc); latestNatCur = nc; }
                                        totalLedgerNat += le.getValue()[3];
                                    }
                                    mergedLedger.put(item);
                                    if (latestDay.length() == 0 || le.getKey().compareTo(latestDay) >= 0) {
                                        latestDay = le.getKey();
                                    }
                                }
                                prev.put("deltaLedger", mergedLedger);
                                if (totalLedgerUsd > 0.0001) prev.put("deltaUsd", totalLedgerUsd);
                                if (totalLedgerPts > 0.0001) prev.put("deltaPoints", totalLedgerPts);
                                if (totalLedgerCny > 0.0001) prev.put("deltaCny", totalLedgerCny);
                                if (totalLedgerNat > 0.0001 && latestNatCur.length() > 0) {
                                    prev.put("deltaNative", totalLedgerNat);
                                    prev.put("deltaCurrency", latestNatCur);
                                }
                                prev.put("deltaDay", latestDay);
                            }
                            if (nu.has("expired")) {
                                if (nu.optBoolean("expired", false)) prev.put("expired", true);
                                else if (nu.optBoolean("balFresh", false)) prev.put("expired", false);
                            }
                            if (nu.has("netError")) {
                                prev.put("netError", nu.optBoolean("netError", false));
                            }
                            prev.put("wafBlocked", nu.optBoolean("wafBlocked", false));
                            if (nu.has("apiProbe")) {
                                prev.put("apiProbe", nu.optString("apiProbe", ""));
                            }
                            if (nu.has("ckSkipReason")) {
                                prev.put("ckSkipReason", nu.optString("ckSkipReason", ""));
                                if (nu.has("ckSkipText")) prev.put("ckSkipText", nu.optString("ckSkipText", ""));
                            } else if (nu.optBoolean("checkinDone", false)) {
                                prev.remove("ckSkipReason");
                                prev.remove("ckSkipText");
                            }
                            if (nu.has("checkinMethod")) {
                                prev.put("checkinMethod", nu.optString("checkinMethod", ""));
                            }
                            if (nu.optBoolean("siteDisabledToday", false)) {
                                prev.put("siteDisabledToday", true);
                                if (nu.has("siteDisabledDay")) prev.put("siteDisabledDay", nu.optString("siteDisabledDay", ""));
                                if (nu.has("siteDisabledReason")) prev.put("siteDisabledReason", nu.optString("siteDisabledReason", ""));
                                prev.remove("siteEnabled");
                            } else if (nu.optBoolean("checkinDone", false) || nu.optBoolean("siteEnabled", false)) {
                                prev.remove("siteDisabledToday");
                                prev.remove("siteDisabledDay");
                                prev.remove("siteDisabledReason");
                                prev.put("siteEnabled", true);
                            }
                            if (nu.optBoolean("banned", false)) {
                                prev.put("banned", true);
                                if (nu.has("banReason")) prev.put("banReason", nu.optString("banReason", ""));
                            }
                            if (nu.optBoolean("spInvalidated", false)) prev.put("spInvalidated", true);
                            if (nu.optJSONObject("plugin") != null) prev.put("plugin", nu.optJSONObject("plugin"));
                            // J-40/J-44: cross-day clears stale reason codes;
                            // an older credGen never overwrites newer reason
                            // state; checkinDone clears pending/manual/reason.
                            String prevReasonDay = prev.optString("reasonDay", "");
                            boolean crossDay = prevReasonDay.length() > 0 && !today.equals(prevReasonDay);
                            long nuGen = nu.optLong("credGen", 0L);
                            long prevGen = prev.optLong("credGen", 0L);
                            long nuBgGen = nu.optLong("gen", 0L);
                            long prevBgGen = prev.optLong("gen", 0L);
                            boolean genStale = (nuGen > 0L && prevGen > 0L && nuGen < prevGen)
                                    || (nuBgGen > 0L && prevBgGen > nuBgGen);
                            if (nu.optBoolean("checkinDone", false)) {
                                prev.remove("reasonCode"); prev.remove("reasonDay");
                                prev.remove("manualReloginRequired");
                                prev.remove("expiredAt"); prev.remove("checkinPending");
                                prev.remove("pageModePending"); prev.remove("checkinConfirmPending");
                            } else if (!genStale) {
                                if (nu.has("reasonCode")) {
                                    prev.put("reasonCode", nu.optString("reasonCode", ""));
                                    prev.put("reasonDay", nu.optString("reasonDay", today));
                                } else if (crossDay) {
                                    prev.remove("reasonCode"); prev.remove("reasonDay");
                                    prev.remove("manualReloginRequired");
                                    prev.remove("expiredAt"); prev.remove("checkinPending");
                                    prev.remove("ckSkipReason"); prev.remove("ckSkipText");
                                }
                                if (nu.has("manualReloginRequired")) {
                                    prev.put("manualReloginRequired", nu.optBoolean("manualReloginRequired", false));
                                }
                                if (nu.has("expiredAt")) prev.put("expiredAt", nu.optLong("expiredAt", 0L));
                                if (nu.has("checkinPending")) prev.put("checkinPending", nu.optBoolean("checkinPending", false));
                                if (nu.has("authDegraded")) prev.put("authDegraded", nu.optString("authDegraded", ""));
                                // INT-5 merge: pending/quarantine fields
                                if (nu.has("pageModePending")) prev.put("pageModePending", nu.optBoolean("pageModePending", false));
                                if (nu.has("checkinConfirmPending")) prev.put("checkinConfirmPending", nu.optBoolean("checkinConfirmPending", false));
                                if (nu.has("serverDateUntrusted")) prev.put("serverDateUntrusted", nu.optString("serverDateUntrusted", ""));
                                if (nu.has("identityQuarantine")) {
                                    JSONObject nuIq = nu.optJSONObject("identityQuarantine");
                                    if (nuIq != null) prev.put("identityQuarantine", nuIq);
                                    else prev.put("identityQuarantine", JSONObject.NULL);
                                }
                            }
                            if (nuGen > prevGen) prev.put("credGen", nuGen);
                            if (nuBgGen > prevBgGen) prev.put("gen", nuBgGen);
                            upMap.put(uk, prev);
                        }
                    }
                    JSONArray dedupUps = new JSONArray();
                    for (JSONObject uObj : upMap.values()) { if (uObj != null) dedupUps.put(uObj); }
                    nativePrefs(ctx).edit().putString(KEY_BG_UPDATES, dedupUps.toString()).commit();
                }

                if (interrupted || Thread.currentThread().isInterrupted()) {
                    commitAcctMetaPatches(ctx, acctMetaPatches, today);
                    summary.put("ok", false);
                    summary.put("interrupted", true);
                    return summary;
                }

                // Sort widget rows by health priority, then original order
                Collections.sort(allWidgetRows, new Comparator<WidgetRowCand>() {
                    @Override
                    public int compare(WidgetRowCand a, WidgetRowCand b) {
                        if (a.priority != b.priority) return a.priority - b.priority;
                        return a.origIdx - b.origIdx;
                    }
                });
                JSONArray widgetItems = new JSONArray();
                for (int wiIdx = 0; wiIdx < Math.min(6, allWidgetRows.size()); wiIdx++) {
                    widgetItems.put(allWidgetRows.get(wiIdx).row);
                }

                double prevIncUsd = today.equals(prevSnap.optString("todayIncomeDay", ""))
                        ? prevSnap.optDouble("todayIncomeUsd", 0.0) : 0.0;
                double accumTodayIncUsd = prevIncUsd + totalDeltaUsd;

                int ckDenom = Math.max(totalElig, totalDone);
                int todoRem = Math.max(0, ckDenom - totalDone);
                JSONObject wSnap = new JSONObject();
                wSnap.put("time", "更新 " + nowHm());
                wSnap.put("leftK", "总余额 · 已接 " + connectedN + "/" + stArr.length() + " 家");
                wSnap.put("balOnly", String.format(Locale.US, "$%.2f", totalUsd));
                wSnap.put("totalBal", String.format(Locale.US, "$%.2f · %d家", totalUsd, connectedN));
                wSnap.put("ckText", "今日已签 " + totalDone + "/" + ckDenom);
                wSnap.put("allCkDone", ckDenom > 0 && todoRem == 0);
                wSnap.put("todayIncomeUsd", accumTodayIncUsd);
                wSnap.put("todayIncomeDay", today);
                String rightValStr;
                if (accumTodayIncUsd > 0.0001) {
                    rightValStr = String.format(Locale.US, "今日进账 +$%.2f", accumTodayIncUsd);
                } else if (warnStN > 0) {
                    rightValStr = "正常 " + okStN + " · 异常 " + warnStN;
                } else if (todoRem > 0) {
                    rightValStr = "待签 " + todoRem + " 项";
                } else {
                    rightValStr = "正常 " + okStN + " 家 · 全畅通";
                }
                wSnap.put("rightV", rightValStr);
                wSnap.put("connCount", connectedN);
                wSnap.put("okCount", okStN);
                wSnap.put("warnCount", warnStN);
                wSnap.put("totalCount", stArr.length());
                wSnap.put("items", widgetItems);

                // Commit KEY_BG_META and KEY_WIDGET_SNAP safely under META_LOCK without clobbering concurrent foreground edits
                synchronized (META_LOCK) {
                    SharedPreferences nsp = nativePrefs(ctx);
                    long curVer = nsp.getLong(KEY_BG_META_VER, 0L);
                    SharedPreferences.Editor ed = nsp.edit();
                    if (curVer == startMetaVer) {
                        boolean metaEncOk = !metaMutated;
                        boolean widgetEncOk = stArr.length() == 0;
                        if (metaMutated) {
                            try {
                                ed.putString(KEY_BG_META, encryptPrefValue(ctx, stArr.toString()));
                                ed.putLong(KEY_BG_META_VER, curVer + 1L);
                                metaEncOk = true;
                            } catch (Exception ignoredEnc1) {}
                        }
                        if (stArr.length() > 0) {
                            try {
                                ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, wSnap.toString()));
                                widgetEncOk = true;
                            } catch (Exception ignoredEnc2) {}
                        }
                        // 哈希随 widget 分支同步维护：meta 未变只写 widget
                        // 时哈希按磁盘现 meta + 新 widget 重算同 commit，
                        // 不留旧哈希与磁盘对脱节（混合期残余见报告）。
                        if (metaEncOk && widgetEncOk && (metaMutated || stArr.length() > 0)) {
                            String finalMeta = metaMutated ? stArr.toString()
                                    : readMetaPrefDecrypted(ctx, nsp, KEY_BG_META, "[]");
                            ed.putString(KEY_BG_META_HASH, metaPayloadHash(finalMeta, wSnap.toString()));
                        }
                    } else if (metaMutated && !acctMetaPatches.isEmpty()) {
                        try {
                            JSONArray freshArr = new JSONArray(readMetaPrefDecrypted(ctx, nsp, KEY_BG_META, "[]"));
                            boolean patchedAny = false;
                            for (int fi = 0; fi < freshArr.length(); fi++) {
                                JSONObject fst = freshArr.optJSONObject(fi);
                                if (fst == null) continue;
                                String fSid = fst.optString("id", "");
                                JSONArray faccts = fst.optJSONArray("accounts");
                                if (faccts == null) continue;
                                for (int fj = 0; fj < faccts.length(); fj++) {
                                    JSONObject fa = faccts.optJSONObject(fj);
                                    if (fa == null) continue;
                                    JSONObject patch = acctMetaPatches.get(fSid + "|" + fa.optString("id", "default"));
                                    if (patch != null) {
                                        if (patch.has("balance")) fa.put("balance", patch.optDouble("balance"));
                                        if (!fst.optBoolean("checkinDisabled", false) && !"none".equals(fa.optString("checkin", "")) && patch.optString("checkin", "").equals("done")) {
                                            fa.put("checkin", "done");
                                            fa.put("checkinDay", patch.optString("checkinDay", today));
                                        }
                                        String pSt = patch.optString("state", "");
                                        if ("needlogin".equals(pSt) || "ok".equals(pSt) || "error".equals(pSt)) {
                                            fa.put("state", pSt);
                                        }
                                        if (patch.has("connState")) {
                                            fa.put("connState", patch.optString("connState", ""));
                                        }
                                        if (patch.has("checkinPendingDay")) {
                                            String ppd2 = patch.optString("checkinPendingDay", "");
                                            if (ppd2.length() > 0) fa.put("checkinPendingDay", ppd2);
                                            else fa.remove("checkinPendingDay");
                                        }
                                        if (patch.has("siteCkOffDay")) {
                                            String sod2 = patch.optString("siteCkOffDay", "");
                                            if (sod2.length() > 0) fa.put("siteCkOffDay", sod2);
                                            else fa.remove("siteCkOffDay");
                                        }
                                        if (patch.optBoolean("banned", false)) fa.put("banned", true);
                                        patchedAny = true;
                                    }
                                }
                            }
                            if (patchedAny) {
                                try {
                                    ed.putString(KEY_BG_META, encryptPrefValue(ctx, freshArr.toString()));
                                    ed.putLong(KEY_BG_META_VER, curVer + 1L);
                                    ed.putString(KEY_BG_META_HASH, metaPayloadHash(freshArr.toString(),
                                            readMetaPrefDecrypted(ctx, nsp, KEY_WIDGET_SNAP, "{}")));
                                } catch (Exception ignoredEnc3) {}
                                /* v4.0.27 B9：版本冲突合并后基于最新元数据重算小组件快照，保留前台编辑且立即反映新余额 */
                                try {
                                    JSONObject recomputedSnap = buildWidgetSnapshotFromMeta(freshArr, prevSnap, today, totalDeltaUsd);
                                    if (freshArr.length() > 0) {
                                        ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, recomputedSnap.toString()));
                                        ed.putString(KEY_BG_META_HASH, metaPayloadHash(freshArr.toString(), recomputedSnap.toString()));
                                    }
                                } catch (Exception ignoredSnap) {}
                            }
                        } catch (Exception ignored) {}
                    }
                    if (doCheckin) {
                        if (totalElig == 0) {
                            // J-39: empty run is NOT today-done. Mark
                            // no_eligible so a later run (next day or after
                            // adding a station) can still check in.
                            ed.putString("bg_last_daily_state",
                                    "no_eligible|" + today + "|" + stArr.length());
                        } else if (windowDeferredCk > 0) {
                            ed.putString("bg_last_daily_state",
                                    "window_deferred|" + today + "|" + windowDeferredCk);
                        } else {
                            ed.putString(KEY_LAST_DAILY_RUN_DAY, today);
                            ed.putString("bg_last_daily_state",
                                    "ran|" + today + "|" + stArr.length());
                        }
                    }
                    ed.commit();
                }
                requestWidgetRefreshUI(ctx);

                boolean effNotify = notifyUser && cfg.optBoolean("notify", true);
                if (effNotify) {
                    if (doCheckin && (okCk > 0 || alreadyCk > 0 || manualCk > 0 || totalDeltaUsd > 0.0001)) {
                        StringBuilder sb = new StringBuilder();
                        sb.append("成功 ").append(okCk).append(" 项");
                        if (alreadyCk > 0) sb.append(" · 已签 ").append(alreadyCk);
                        if (manualCk > 0) sb.append(" · 需页面处理 ").append(manualCk);
                        if (totalDeltaUsd > 0.0001) {
                            sb.append(String.format(Locale.US, " · 进账 +$%.2f", totalDeltaUsd));
                        }
                        postNotification(ctx, CHANNEL_CHECKIN, 5001, "镜站 · 后台签到完成", sb.toString());
                    }
                    if (expiredN > 0 || lowBalN > 0) {
                        postNotification(ctx, CHANNEL_ALERT, 5002,
                                "镜站 · 异常与低余额提醒",
                                alertNames.length() > 0 ? alertNames.toString() : "部分站点需要重新登录或余额偏低");
                    }
                }

                if (doCheckin && notifyUser && pageModePendingN == 0 && !interrupted && totalElig > 0) {
                    // 后台真执行已全部完成：撤掉旧的待前台处理通知并清去重签名。
                    try {
                        NotificationManager nm5003 = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                        if (nm5003 != null) nm5003.cancel(5003);
                        nativePrefs(ctx).edit().remove("notify5003Sig").commit();
                    } catch (Exception ignored5003) {}
                }
                if (notifyUser && pageModePendingN > 0) {
                    // Minor-3: same pending set notified once per day,
                    // periodic catch-up must not spam 5003.
                    String sig5003 = today + "|" + pageModeNames.toString() + "|" + pageModeReasons.toString();
                    SharedPreferences nsp = nativePrefs(ctx);
                    if (!sig5003.equals(nsp.getString("notify5003Sig", ""))) {
                        nsp.edit().putString("notify5003Sig", sig5003).commit();
                        String reasons5003 = pageModeReasons.toString();
                        if (reasons5003.length() > 2000) reasons5003 = reasons5003.substring(0, 2000) + "…";
                        postNotification(ctx, CHANNEL_CHECKIN, 5003, "镜站 · 签到待前台处理",
                                pageModeNames.toString()
                                        + (reasons5003.length() > 0
                                                ? "\n签到失败：\n" + reasons5003
                                                : " 需打开 App 完成页面模式签到"));
                    }
                }
                // J-40/J-44: summary ok is false whenever manual/expired/
                // retryable/page-mode/skipped-manual work remains; never a
                // blanket true. skippedManual is terminal-for-background
                // (needs foreground login), not retryable spin.
                summary.put("ok", manualCk == 0 && expiredTotal == 0 && retryableCk == 0 && windowDeferredCk == 0
                        && pageModePendingN == 0 && skippedManualN == 0 && reloginCkN == 0);
                summary.put("windowDeferredCk", windowDeferredCk);
                summary.put("reloginCk", reloginCkN);
                summary.put("pageModePending", pageModePendingN);
                summary.put("pageModeTerminal", pageModeTerminalN);
                summary.put("skippedManual", skippedManualN);
                summary.put("gen", bgGen);
                summary.put("noEligible", doCheckin && totalElig == 0);
                summary.put("refOk", refOk);
                summary.put("okCk", okCk);
                summary.put("alreadyCk", alreadyCk);
                summary.put("manualCk", manualCk);
                summary.put("expiredTotal", expiredTotal);
            summary.put("retryableCk", retryableCk);
                summary.put("expired", expiredN);
                summary.put("lowBal", lowBalN);
                summary.put("deltaUsd", totalDeltaUsd);
                summary.put("totalElig", totalElig);
                summary.put("metaEmpty", metaEmpty);
                // v10-B01: preserve start-of-run business day so cross-midnight completion
                // never marks the next calendar day as done.
                summary.put("businessDay", today);
            } catch (Exception e) {
                appendDiagLog(ctx, "bg", "run", 0, String.valueOf(e));
                try {
                    summary.put("ok", false);
                    summary.put("error", String.valueOf(e));
                } catch (Exception ignored) {}
            }
            return summary;
        }
    }

    public static String peekBgUpdatesJson(Context ctx) { synchronized (UPDATES_LOCK) { return nativePrefs(ctx).getString(KEY_BG_UPDATES, "[]"); } }
    public static String peekBgUpdatesBatchJson(Context ctx, int limit) {
        synchronized (UPDATES_LOCK) {
            int effLimit = limit <= 0 ? 200 : Math.min(limit, 500); JSONObject out = new JSONObject();
            try {
                JSONArray all = new JSONArray(nativePrefs(ctx).getString(KEY_BG_UPDATES, "[]"));
                int total = all.length(), take = Math.min(total, effLimit); JSONArray batch = new JSONArray();
                for (int i = 0; i < take; i++) { JSONObject item = all.optJSONObject(i); if (item != null) batch.put(item); }
                int remaining = Math.max(0, total - take);
                out.put("items", batch); out.put("totalPending", total); out.put("remaining", remaining); out.put("hasMore", remaining > 0);
            } catch (Exception e) { try { out.put("items", new JSONArray()); out.put("totalPending", 0); out.put("remaining", 0); out.put("hasMore", false); } catch (Exception ignored) {} }
            return out.toString();
        }
    }

    public static void ackBgUpdates(Context ctx, long maxAt) {
        synchronized (UPDATES_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            String raw = sp.getString(KEY_BG_UPDATES, "[]");
            if ("[]".equals(raw)) return;
            try {
                JSONArray arr = new JSONArray(raw);
                JSONArray remain = new JSONArray();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null && o.optLong("at", 0L) > maxAt) {
                        remain.put(o);
                    }
                }
                sp.edit().putString(KEY_BG_UPDATES, remain.toString()).commit();
            } catch (Exception e) {
                sp.edit().putString(KEY_BG_UPDATES, "[]").commit();
            }
        }
    }

    public static void ackBgUpdatesSelective(Context ctx, String ackKeysJson) {
        if (ackKeysJson == null || ackKeysJson.length() < 2) return;
        synchronized (UPDATES_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            String raw = sp.getString(KEY_BG_UPDATES, "[]");
            if ("[]".equals(raw)) return;
            try {
                JSONArray acks = new JSONArray(ackKeysJson);
                java.util.HashMap<String, Long> ackMap = new java.util.HashMap<String, Long>();
                for (int i = 0; i < acks.length(); i++) {
                    JSONObject a = acks.optJSONObject(i);
                    if (a == null) continue;
                    String k = a.optString("stId", "") + "|" + a.optString("acctId", "default");
                    long at = a.optLong("at", 0L);
                    Long prev = ackMap.get(k);
                    if (prev == null || at > prev.longValue()) ackMap.put(k, at);
                }
                if (ackMap.isEmpty()) return;
                JSONArray arr = new JSONArray(raw);
                JSONArray remain = new JSONArray();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    String k = o.optString("stId", "") + "|" + o.optString("acctId", "default");
                    Long ackAt = ackMap.get(k);
                    if (ackAt == null || o.optLong("at", 0L) > ackAt.longValue()) {
                        remain.put(o);
                    }
                }
                sp.edit().putString(KEY_BG_UPDATES, remain.toString()).commit();
            } catch (Exception ignored) {}
        }
    }

    public static String consumeBgUpdatesJson(Context ctx) {
        synchronized (UPDATES_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            String raw = sp.getString(KEY_BG_UPDATES, "[]");
            if (!"[]".equals(raw)) {
                sp.edit().putString(KEY_BG_UPDATES, "[]").commit();
            }
            return raw;
        }
    }
}
