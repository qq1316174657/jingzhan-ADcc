package com.adcc.relaypreview;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.appwidget.AppWidgetManager;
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

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.net.URL;
import java.net.URLEncoder;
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
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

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
            new ThreadPoolExecutor.CallerRunsPolicy());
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
        return false;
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
    private static final String KEY_BG_SCHEDULE = "bg_schedule_cfg";
    private static final String KEY_BG_UPDATES = "bg_pending_updates";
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

    private MirrorNativeKit() {}

    public static SharedPreferences nativePrefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF_NATIVE, Context.MODE_PRIVATE);
    }

    public static void setWebUa(Context ctx, String ua) {
        if (ctx == null || ua == null || ua.trim().length() < 12) return;
        nativePrefs(ctx).edit().putString(KEY_WEB_UA, ua.trim()).apply();
    }

    public static String getWebUa(Context ctx) {
        if (ctx == null) return DEFAULT_WEB_UA;
        String ua = nativePrefs(ctx).getString(KEY_WEB_UA, "");
        return (ua != null && ua.length() >= 12) ? ua : DEFAULT_WEB_UA;
    }

    public static void setShellPolicy(Context ctx, boolean enable, boolean allowRoot) {
        if (ctx == null) return;
        nativePrefs(ctx).edit().putBoolean(KEY_SHELL_ENABLED, enable).putBoolean(KEY_SHELL_ROOT, enable && allowRoot).apply();
    }
    public static boolean isShellEnabled(Context ctx) {
        return ctx != null && nativePrefs(ctx).getBoolean(KEY_SHELL_ENABLED, false);
    }
    public static boolean isShellRootEnabled(Context ctx) {
        return ctx != null && nativePrefs(ctx).getBoolean(KEY_SHELL_ENABLED, false) && nativePrefs(ctx).getBoolean(KEY_SHELL_ROOT, false);
    }
    public static void setPhoneControlPolicy(Context ctx, boolean enable) {
        if (ctx == null) return;
        nativePrefs(ctx).edit().putBoolean(KEY_PHONE_CTRL, enable).apply();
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
    }

    public static boolean isAppLockedRuntime(Context ctx) {
        if (APP_LOCKED_RUNTIME) return true;
        if (ctx != null && "launch".equals(getLockMode(ctx)) && LAST_UNLOCK_MS == 0L) {
            return true;
        }
        return false;
    }

    public static boolean isSensitiveActionBlockedByLock(Context ctx) {
        if (APP_LOCKED_RUNTIME) return true;
        if (ctx == null) return false;
        String mode = getLockMode(ctx);
        if ("launch".equals(mode) && LAST_UNLOCK_MS == 0L) return true;
        return false;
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
        String v = vaultRead(ctx, "hdr:" + stationId.trim());
        return (v != null && v.trim().startsWith("{")) ? v : "{}";
    }

    public static void deleteStationSensitiveHeaders(Context ctx, String stationId) {
        if (ctx == null || stationId == null || stationId.trim().length() == 0) return;
        vaultRemove(ctx, "hdr:" + stationId.trim());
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

    public static String nowHm() {
        return new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
    }

    public static boolean isHapticsEnabled(Context ctx) {
        return nativePrefs(ctx).getBoolean(KEY_HAPTICS, true);
    }

    public static void setHapticsEnabled(Context ctx, boolean on) {
        nativePrefs(ctx).edit().putBoolean(KEY_HAPTICS, on).apply();
    }

    @SuppressWarnings("deprecation")
    public static void haptic(Context ctx, String kind) {
        if (ctx == null || !isHapticsEnabled(ctx)) return;
        try {
            Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            String k = kind == null ? "tap" : kind;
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

    private static volatile SecretKey cachedVaultKey = null;
    private static volatile SecretKey cachedSwKey = null;
    private static final SecureRandom SW_GCM_RNG = new SecureRandom();

    private static void resetVaultKey() {
        cachedVaultKey = null;
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(VAULT_KEY_ALIAS)) {
                ks.deleteEntry(VAULT_KEY_ALIAS);
            }
        } catch (Throwable ignored) {}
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
                try { ks.deleteEntry(VAULT_KEY_ALIAS); } catch (Throwable ignored) {}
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
    private static SecretKey softwareFallbackKey(Context ctx) throws Exception {
        SecretKey k = cachedSwKey;
        if (k != null) return k;
        if (ctx == null) throw new IllegalStateException("Context required for app-private AES key");
        synchronized (VAULT_LOCK) {
            if (cachedSwKey != null) return cachedSwKey;
            SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(PREF_SW_KEY_FILE, Context.MODE_PRIVATE);
            String b64 = sp.getString(KEY_SW_AES, null);
            byte[] raw = null;
            if (b64 != null && b64.length() > 0) {
                try {
                    byte[] dec = Base64.decode(b64, Base64.NO_WRAP);
                    if (dec != null && dec.length == 32) raw = dec;
                } catch (Throwable ignored) {}
            }
            if (raw == null) {
                raw = new byte[32];
                SW_GCM_RNG.nextBytes(raw);
                sp.edit().putString(KEY_SW_AES, Base64.encodeToString(raw, Base64.NO_WRAP)).apply();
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

    public static String encryptPrefValue(Context ctx, String plain) {
        if (plain == null) return null;
        if (plain.length() == 0) return "";
        synchronized (VAULT_LOCK) {
            Exception lastKsErr = null;
            if (!shouldSkipKeystore()) {
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                        c.init(Cipher.ENCRYPT_MODE, vaultKey());
                        byte[] iv = c.getIV();
                        byte[] ct = c.doFinal(plain.getBytes("UTF-8"));
                        String out = ENC_PREFIX + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                        if (vaultEncBrokenDiagLogged) {
                            vaultEncBrokenDiagLogged = false;
                            vaultKeystoreSkipUntilMs = 0L;
                            if (ctx != null) {
                                appendDiagLogEx(ctx, "INFO", "vault", "pref-enc", 0, "Keystore 存储加密已恢复", false);
                            }
                        }
                        return out;
                    } catch (Exception e) {
                        lastKsErr = e;
                        if (attempt == 0) {
                            resetVaultKey();
                        } else {
                            cachedVaultKey = null;
                        }
                    }
                }
                vaultKeystoreSkipUntilMs = System.currentTimeMillis() + 2L * 60L * 1000L;
                if (ctx != null && !vaultEncBrokenDiagLogged) {
                    vaultEncBrokenDiagLogged = true;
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

    public static String decryptPrefValue(Context ctx, String stored) {
        if (stored == null) return null;
        boolean isSw = stored.startsWith(ENC_SW_PREFIX);
        boolean isKs = !isSw && stored.startsWith(ENC_PREFIX);
        if (!isSw && !isKs) return stored;
        synchronized (VAULT_LOCK) {
            try {
                String body = stored.substring(isSw ? ENC_SW_PREFIX.length() : ENC_PREFIX.length());
                int idx = body.indexOf(':');
                if (idx < 0) return null;
                byte[] iv = Base64.decode(body.substring(0, idx), Base64.NO_WRAP);
                byte[] ct = Base64.decode(body.substring(idx + 1), Base64.NO_WRAP);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                SecretKey key = isSw ? softwareFallbackKey(ctx) : vaultKey();
                c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                return new String(c.doFinal(ct), "UTF-8");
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
                && !raw.startsWith(ENC_PREFIX) && !raw.startsWith(ENC_SW_PREFIX)) {
            try {
                sp.edit().putString(key, encryptPrefValue(ctx, plain)).apply();
            } catch (Exception ignoredMig) {}
        }
        return plain;
    }

    private static final String STORE_NULL_SENTINEL = "\0__STORE_NULL__";
    private static final ConcurrentHashMap<String, String> STORE_MEM_CACHE =
            new ConcurrentHashMap<String, String>();

    public static boolean storePut(Context ctx, String key, String value) {
        if (ctx == null || key == null) return false;
        synchronized (STORE_LOCK) {
            try {
                String enc = value == null ? null : encryptPrefValue(ctx, value);
                ctx.getApplicationContext().getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE)
                        .edit().putString(key, enc).apply();
                STORE_MEM_CACHE.put(key, value == null ? STORE_NULL_SENTINEL : value);
                return true;
            } catch (Exception e) {
                appendDiagLogEx(ctx, "ERR", "vault", "storePut:" + key, 0, formatThrowableBrief(e), false);
                return false;
            }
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

    public static void storeDel(Context ctx, String key) {
        if (ctx == null || key == null) return;
        synchronized (STORE_LOCK) {
            ctx.getApplicationContext().getSharedPreferences(PREF_STORE, Context.MODE_PRIVATE)
                    .edit().remove(key).apply();
            STORE_MEM_CACHE.put(key, STORE_NULL_SENTINEL);
        }
    }

    public static void patchStoreCredFields(Context ctx, String credKey, JSONObject updates, String[] removals) {
        if (ctx == null || credKey == null || credKey.length() == 0) return;
        synchronized (STORE_LOCK) {
            try {
                String curRaw = storeGet(ctx, credKey);
                JSONObject cur = (curRaw != null && curRaw.length() > 2) ? new JSONObject(curRaw) : new JSONObject();
                if (updates != null) {
                    Iterator<String> it = updates.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        cur.put(k, updates.get(k));
                    }
                }
                if (removals != null) {
                    for (String rk : removals) {
                        if (rk != null) cur.remove(rk);
                    }
                }
                storePut(ctx, credKey, cur.toString());
            } catch (Exception ignored) {}
        }
    }

    public static boolean vaultWrite(Context ctx, String key, String plain) {
        if (ctx == null || key == null || plain == null) return false;
        synchronized (VAULT_LOCK) {
            String aad = "vault:" + key;
            if (!shouldSkipKeystore()) {
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                        c.init(Cipher.ENCRYPT_MODE, vaultKey());
                        c.updateAAD(aad.getBytes("UTF-8"));
                        byte[] iv = c.getIV();
                        byte[] ct = c.doFinal(plain.getBytes("UTF-8"));
                        String stored = "v2:" + Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                        ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                                .edit().putString(key, stored).apply();
                        return true;
                    } catch (Exception e) {
                        if (attempt == 0) {
                            resetVaultKey();
                        } else {
                            cachedVaultKey = null;
                            vaultKeystoreSkipUntilMs = System.currentTimeMillis() + 2L * 60L * 1000L;
                            appendDiagLogEx(ctx, "WARN", "vault", key, 0, "Keystore 写入异常，降级应用私有 AES-GCM: " + formatThrowableBrief(e), false);
                        }
                    }
                }
            }
            try {
                String stored = encryptWithSoftwareKey(ctx, plain, "v2sw:", aad);
                ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                        .edit().putString(key, stored).apply();
                return true;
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
                int idx = payload.indexOf(':');
                if (idx < 0) return null;
                byte[] iv = Base64.decode(payload.substring(0, idx), Base64.NO_WRAP);
                byte[] ct = Base64.decode(payload.substring(idx + 1), Base64.NO_WRAP);
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                SecretKey sk = isSw ? softwareFallbackKey(ctx) : vaultKey();
                c.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(128, iv));
                if (hasAad) {
                    c.updateAAD(("vault:" + key).getBytes("UTF-8"));
                }
                return new String(c.doFinal(ct), "UTF-8");
            } catch (Exception e) {
                cachedVaultKey = null;
                appendDiagLogEx(ctx, "ERR", "vault", key, 0, "加密存储解密失败: " + formatThrowableBrief(e), false);
                return null;
            }
        }
    }

    public static void vaultRemove(Context ctx, String key) {
        if (ctx == null || key == null) return;
        synchronized (VAULT_LOCK) {
            ctx.getApplicationContext().getSharedPreferences(PREF_VAULT, Context.MODE_PRIVATE)
                    .edit().remove(key).apply();
        }
    }

    private static byte[] pbkdf2HmacSha256(char[] password, byte[] salt, int iterations, int keyLenBytes) throws Exception {
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
                return skf.generateSecret(new PBEKeySpec(password, salt, iterations, keyLenBytes * 8)).getEncoded();
            } catch (Exception ignored) {}
        }
        byte[] pwBytes = new String(password).getBytes("UTF-8");
        byte[] dk = null;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(pwBytes, "HmacSHA256"));
            int hLen = mac.getMacLength();
            int blocks = (keyLenBytes + hLen - 1) / hLen;
            dk = new byte[blocks * hLen];
            byte[] intBuf = new byte[4];
            for (int i = 1; i <= blocks; i++) {
                intBuf[0] = (byte) (i >>> 24);
                intBuf[1] = (byte) (i >>> 16);
                intBuf[2] = (byte) (i >>> 8);
                intBuf[3] = (byte) i;
                mac.reset();
                mac.update(salt);
                mac.update(intBuf);
                byte[] u = mac.doFinal();
                byte[] t = new byte[hLen];
                System.arraycopy(u, 0, t, 0, hLen);
                for (int c = 1; c < iterations; c++) {
                    mac.reset();
                    u = mac.doFinal(u);
                    for (int j = 0; j < hLen; j++) t[j] ^= u[j];
                }
                System.arraycopy(t, 0, dk, (i - 1) * hLen, hLen);
            }
            byte[] out = new byte[keyLenBytes];
            System.arraycopy(dk, 0, out, 0, keyLenBytes);
            return out;
        } finally {
            java.util.Arrays.fill(pwBytes, (byte) 0);
            if (dk != null) java.util.Arrays.fill(dk, (byte) 0);
        }
    }

    public static String encryptWithPassword(String plaintext, String password) throws Exception {
        if (password == null || password.length() == 0) {
            throw new IllegalArgumentException("加密口令不能为空");
        }
        SecureRandom rng = new SecureRandom();
        byte[] salt = new byte[16];
        byte[] iv = new byte[12];
        rng.nextBytes(salt);
        rng.nextBytes(iv);
        int iter = 120000;
        String alg = "PBKDF2-SHA256-AES256-GCM";
        char[] pwChars = password.toCharArray();
        byte[] keyBytes = null;
        try {
            keyBytes = pbkdf2HmacSha256(pwChars, salt, iter, 32);
            SecretKeySpec keySpec = new SecretKeySpec(keyBytes, "AES");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, keySpec, new GCMParameterSpec(128, iv));
            cipher.updateAAD(("jingzhan-encrypted-v1|" + alg + "|" + iter).getBytes("UTF-8"));
            byte[] ct = cipher.doFinal(plaintext.getBytes("UTF-8"));
            JSONObject env = new JSONObject();
            env.put("schema", "jingzhan-encrypted-v1");
            env.put("alg", alg);
            env.put("iter", iter);
            env.put("aad", true);
            env.put("salt", Base64.encodeToString(salt, Base64.NO_WRAP));
            env.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP));
            env.put("ct", Base64.encodeToString(ct, Base64.NO_WRAP));
            return env.toString(2);
        } finally {
            java.util.Arrays.fill(pwChars, '\0');
            if (keyBytes != null) java.util.Arrays.fill(keyBytes, (byte) 0);
        }
    }

    public static String decryptWithPassword(String envelopeJson, String password) throws Exception {
        JSONObject env = new JSONObject(envelopeJson);
        if (!"jingzhan-encrypted-v1".equals(env.optString("schema", ""))) {
            throw new Exception("不是有效的加密备份格式");
        }
        String alg = env.optString("alg", "");
        if (alg.length() > 0 && !"PBKDF2-SHA256-AES256-GCM".equals(alg)) {
            throw new Exception("不支持的加密算法: " + alg);
        }
        int iter = env.optInt("iter", 120000);
        if (iter < 100000 || iter > 500000) {
            throw new Exception("加密迭代次数超出安全范围: " + iter);
        }
        byte[] salt = Base64.decode(env.getString("salt"), Base64.NO_WRAP);
        byte[] iv = Base64.decode(env.getString("iv"), Base64.NO_WRAP);
        byte[] ct = Base64.decode(env.getString("ct"), Base64.NO_WRAP);
        char[] pwChars = (password == null ? "" : password).toCharArray();
        byte[] keyBytes = null;
        try {
            keyBytes = pbkdf2HmacSha256(pwChars, salt, iter, 32);
            SecretKeySpec keySpec = new SecretKeySpec(keyBytes, "AES");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, keySpec, new GCMParameterSpec(128, iv));
            if (env.optBoolean("aad", false)) {
                String effAlg = alg.length() > 0 ? alg : "PBKDF2-SHA256-AES256-GCM";
                cipher.updateAAD(("jingzhan-encrypted-v1|" + effAlg + "|" + iter).getBytes("UTF-8"));
            }
            byte[] plain = cipher.doFinal(ct);
            return new String(plain, "UTF-8");
        } finally {
            java.util.Arrays.fill(pwChars, '\0');
            if (keyBytes != null) java.util.Arrays.fill(keyBytes, (byte) 0);
        }
    }

    private static volatile String proxyMapCache = null;

    public static void setProxyMapJson(final Context ctx, String json) {
        final String plain = json == null ? "{}" : json;
        proxyMapCache = plain;
        // v4.0.67: persist on the background FIFO executor; the bridge
        // thread returns immediately. Cache above is already authoritative
        // for readers in this process.
        enqueuePersist(new Runnable() {
            @Override public void run() {
                if (vaultEncBroken()) {
                    appendDiagLogEx(ctx, "WARN", "vault", "proxy-map-enc", 0,
                            "Keystore 熔断期，代理表仅保留内存缓存，拒绝明文落盘", false);
                    return;
                }
                try {
                    nativePrefs(ctx).edit()
                            .putString(KEY_PROXY_MAP, encryptPrefValue(ctx, plain))
                            .apply();
                } catch (Exception e) {
                    appendDiagLogEx(ctx, "ERR", "vault", "proxy-map-enc", 0,
                            "代理表加密失败，已拒绝明文落盘: " + formatThrowableBrief(e), false);
                }
            }
        });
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

    public static HttpURLConnection openConnection(Context ctx, String urlStr) throws Exception {
        String safeUrl = normalizeHttpUrl(urlStr);
        URL u = new URL(safeUrl);
        if (ctx != null) {
            JSONObject cfg = null;
            try {
                String origin = originOfUrl(safeUrl);
                String raw = getProxyMapJson(ctx);
                if (raw != null && raw.length() > 2) {
                    JSONObject map = new JSONObject(raw);
                    cfg = map.optJSONObject(origin);
                    if (cfg == null) cfg = map.optJSONObject("_default_");
                }
            } catch (Exception ignored) {}
            if (cfg != null) {
                String mode = cfg.optString("mode", "system");
                if ("direct".equals(mode)) {
                    return (HttpURLConnection) u.openConnection(Proxy.NO_PROXY);
                } else if ("http".equals(mode) || "socks".equals(mode)) {
                    String host = cfg.optString("host", "").trim();
                    int port = cfg.optInt("port", 0);
                    if (host.length() == 0 || port <= 0 || port > 65535) {
                        throw new Exception("代理配置无效 (" + mode + ")");
                    }
                    Proxy.Type pt = "socks".equals(mode) ? Proxy.Type.SOCKS : Proxy.Type.HTTP;
                    return (HttpURLConnection) u.openConnection(new Proxy(pt, new InetSocketAddress(host, port)));
                }
            }
        }
        return (HttpURLConnection) u.openConnection();
    }

    public static void saveAcctLs(Context ctx, String origin, String acctKey, String pairsJson) {
        if (ctx == null || origin == null || acctKey == null || pairsJson == null) return;
        String normOrigin = originOfUrl(origin);
        if (normOrigin.length() == 0) normOrigin = origin;
        try {
            nativePrefs(ctx).edit().putString("ls|" + normOrigin + "|" + acctKey, encryptPrefValue(ctx, pairsJson)).apply();
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "vault", "saveAcctLs", 0, formatThrowableBrief(e), false);
        }
    }

    public static String getAcctLs(Context ctx, String origin, String acctKey) {
        if (ctx == null || origin == null || acctKey == null) return "";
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

    public static void clearAcctLs(Context ctx, String origin, String acctKey) {
        if (ctx == null || origin == null || acctKey == null) return;
        String normOrigin = originOfUrl(origin);
        SharedPreferences.Editor ed = nativePrefs(ctx).edit().remove("ls|" + origin + "|" + acctKey);
        if (normOrigin.length() > 0 && !normOrigin.equals(origin)) {
            ed.remove("ls|" + normOrigin + "|" + acctKey);
        }
        ed.apply();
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
        return "4.1.8";
    }

    public static String getDeviceDiagInfoJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            o.put("versionName", "4.1.8");
            o.put("versionCode", 4108);
            o.put("apiLevel", 4108);
            o.put("sdkInt", Build.VERSION.SDK_INT);
            o.put("release", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
            o.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
            o.put("model", Build.MODEL == null ? "" : Build.MODEL);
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

    public static void setLockMode(Context ctx, String mode) {
        String m = ("sensitive".equals(mode) || "launch".equals(mode)) ? mode : "off";
        nativePrefs(ctx).edit().putString(KEY_LOCK_MODE, m).apply();
    }

    public static String getThemeMode(Context ctx) {
        if (ctx == null) return "auto";
        String m = nativePrefs(ctx).getString(KEY_THEME_MODE, "auto");
        return ("light".equals(m) || "dark".equals(m)) ? m : "auto";
    }

    public static void setThemeMode(Context ctx, String mode) {
        if (ctx == null) return;
        String m = ("light".equals(mode) || "dark".equals(mode)) ? mode : "auto";
        nativePrefs(ctx).edit().putString(KEY_THEME_MODE, m).apply();
    }

    public static void saveWebDavConfig(Context ctx, String url, String user, String pass,
                                        String remoteFile, boolean autoDaily,
                                        String encPass, boolean clearEncPass) {
        try {
            String cleanUrl = url == null ? "" : url.trim();
            if (cleanUrl.length() > 0 && !cleanUrl.contains("://")) cleanUrl = "https://" + cleanUrl;
            JSONObject o = new JSONObject();
            o.put("url", cleanUrl);
            o.put("user", user == null ? "" : user.trim());
            o.put("remoteFile", (remoteFile == null || remoteFile.trim().length() == 0)
                    ? "jingzhan-backup.json" : remoteFile.trim());
            o.put("autoDaily", autoDaily);
            nativePrefs(ctx).edit().putString(KEY_WEBDAV_CFG, encryptPrefValue(ctx, o.toString())).apply();
            if (pass != null && pass.length() > 0) vaultWrite(ctx, "sys:webdav_pass", pass);
            if (clearEncPass) {
                vaultRemove(ctx, "sys:webdav_enc");
            } else if (encPass != null && encPass.length() > 0) {
                vaultWrite(ctx, "sys:webdav_enc", encPass);
            }
        } catch (Exception ignored) {}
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

    private static String encodePathSegments(String path) {
        if (path == null || path.length() == 0) return "";
        String[] segs = path.split("/");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < segs.length; i++) {
            if (i > 0) sb.append("/");
            String seg = segs[i];
            if (seg.length() == 0) continue;
            try {
                sb.append(URLEncoder.encode(seg, "UTF-8").replace("+", "%20"));
            } catch (Exception e) {
                sb.append(seg);
            }
        }
        return sb.toString();
    }

    private static String joinWebDavUrl(String base, String file) throws Exception {
        String b = normalizeHttpUrl(base);
        String f = (file == null || file.trim().length() == 0) ? "jingzhan-backup.json" : file.trim();
        if (b.endsWith(".json")) return b;
        if (!b.endsWith("/")) b = b + "/";
        while (f.startsWith("/")) f = f.substring(1);
        return b + encodePathSegments(f);
    }

    private static String parentDirUrl(String fileUrl) {
        if (fileUrl == null) return "";
        int schemeIdx = fileUrl.indexOf("://");
        int lastSlash = fileUrl.lastIndexOf('/');
        if (lastSlash <= schemeIdx + 3) return "";
        return fileUrl.substring(0, lastSlash + 1);
    }

    private static String basicAuthHeader(String user, String pass) {
        try {
            String raw = (user == null ? "" : user) + ":" + (pass == null ? "" : pass);
            return "Basic " + Base64.encodeToString(raw.getBytes("UTF-8"), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    private static HttpURLConnection executeWebDavReq(Context ctx, String startUrl, String method,
                                                      String user, String pass,
                                                      byte[] bodyBytes, String contentType) throws Exception {
        String curUrl = normalizeHttpUrl(startUrl);
        String origOrigin = originOfUrl(curUrl);
        if (origOrigin.length() == 0) throw new Exception("WebDAV 地址无效");
        for (int hop = 0; hop < 4; hop++) {
            HttpURLConnection conn = WorkspaceKit.openPublicHttpConnection(ctx, curUrl, 12000, 20000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(method);
            if (user != null && user.length() > 0 && origOrigin.equals(originOfUrl(curUrl))) {
                conn.setRequestProperty("Authorization", basicAuthHeader(user, pass));
            }
            if (contentType != null && contentType.length() > 0) {
                conn.setRequestProperty("Content-Type", contentType);
            }
            if (bodyBytes != null) {
                conn.setDoOutput(true);
                OutputStream os = conn.getOutputStream();
                try {
                    os.write(bodyBytes);
                    os.flush();
                } finally {
                    try { os.close(); } catch (Exception ignored) {}
                }
            }
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                try { conn.disconnect(); } catch (Exception ignored) {}
                if (loc == null || loc.length() == 0) {
                    throw new Exception("重定向缺少目标地址 (HTTP " + code + ")");
                }
                URL resolved = new URL(new URL(curUrl), loc);
                String nextUrl = resolved.toString();
                if (!isHttpOrHttpsUrl(nextUrl) || !origOrigin.equals(originOfUrl(nextUrl))) {
                    throw new Exception("已拦截跨源或协议降级重定向 (" + originOfUrl(nextUrl) + ")");
                }
                curUrl = nextUrl;
                continue;
            }
            return conn;
        }
        throw new Exception("WebDAV 重定向次数过多");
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

    private static void sendRawMkcol(Context ctx, String dirUrl, String user, String pass) {
        Socket sock = null;
        try {
            java.net.InetAddress pinnedIp = WorkspaceKit.validatePublicUrl(ctx, dirUrl);
            URL u = new URL(dirUrl);
            boolean isHttps = "https".equalsIgnoreCase(u.getProtocol());
            String host = u.getHost();
            int port = u.getPort() > 0 ? u.getPort() : (isHttps ? 443 : 80);
            String path = (u.getPath() == null || u.getPath().length() == 0) ? "/" : u.getPath();
            if (host == null || host.length() == 0
                    || host.indexOf('\r') >= 0 || host.indexOf('\n') >= 0 || host.indexOf('\0') >= 0
                    || path.indexOf('\r') >= 0 || path.indexOf('\n') >= 0 || path.indexOf('\0') >= 0
                    || dirUrl.indexOf('\r') >= 0 || dirUrl.indexOf('\n') >= 0 || dirUrl.indexOf('\0') >= 0) {
                return;
            }
            Proxy px = resolveProxyForUrl(ctx, dirUrl);
            Socket raw;
            if (px != null && px.type() == Proxy.Type.SOCKS) {
                raw = new Socket(px);
                raw.connect(new InetSocketAddress(host, port), 10000);
            } else if (px != null && px.type() == Proxy.Type.HTTP && px.address() instanceof InetSocketAddress) {
                raw = new Socket();
                raw.connect(px.address(), 10000);
                raw.setSoTimeout(12000);
                if (isHttps) {
                    String connectReq = "CONNECT " + host + ":" + port + " HTTP/1.1\r\nHost: " + host + ":" + port + "\r\n\r\n";
                    OutputStream pos = raw.getOutputStream();
                    pos.write(connectReq.getBytes("UTF-8"));
                    pos.flush();
                    BufferedReader pbr = new BufferedReader(new InputStreamReader(raw.getInputStream(), "UTF-8"));
                    String statusLn = pbr.readLine();
                    if (statusLn == null || !statusLn.contains(" 200")) { raw.close(); return; }
                    String hLn;
                    while ((hLn = pbr.readLine()) != null && hLn.length() > 0) {}
                } else {
                    path = dirUrl;
                }
            } else {
                raw = new Socket();
                if (pinnedIp != null) {
                    raw.connect(new InetSocketAddress(pinnedIp, port), 10000);
                } else {
                    raw.connect(new InetSocketAddress(host, port), 10000);
                }
            }
            raw.setSoTimeout(12000);
            if (isHttps) {
                SSLSocketFactory sf = HttpsURLConnection.getDefaultSSLSocketFactory();
                SSLSocket ssl = (SSLSocket) sf.createSocket(raw, host, port, true);
                ssl.startHandshake();
                HostnameVerifier hv = HttpsURLConnection.getDefaultHostnameVerifier();
                if (!hv.verify(host, ssl.getSession())) {
                    ssl.close();
                    return;
                }
                sock = ssl;
            } else {
                sock = raw;
            }
            String hostHdr = ((isHttps && port == 443) || (!isHttps && port == 80)) ? host : (host + ":" + port);
            StringBuilder req = new StringBuilder();
            req.append("MKCOL ").append(path).append(" HTTP/1.1\r\n");
            req.append("Host: ").append(hostHdr).append("\r\n");
            req.append("User-Agent: MirrorStation/4.1.8\r\n");
            if (user != null && user.length() > 0) {
                String authHdr = basicAuthHeader(user, pass);
                if (authHdr.indexOf('\r') >= 0 || authHdr.indexOf('\n') >= 0) return;
                req.append("Authorization: ").append(authHdr).append("\r\n");
            }
            req.append("Content-Length: 0\r\n");
            req.append("Connection: close\r\n\r\n");
            OutputStream os = sock.getOutputStream();
            os.write(req.toString().getBytes("UTF-8"));
            os.flush();
            BufferedReader br = new BufferedReader(new InputStreamReader(sock.getInputStream(), "UTF-8"));
            br.readLine();
        } catch (Exception ignored) {
        } finally {
            if (sock != null) try { sock.close(); } catch (Exception ignored) {}
        }
    }

    private static void tryMkcolParent(Context ctx, String targetFileUrl, String user, String pass) {
        String parent = parentDirUrl(targetFileUrl);
        if (parent.length() == 0) return;
        sendRawMkcol(ctx, parent, user, pass);
    }

    public static JSONObject webdavTest(Context ctx, String url, String user, String pass) {
        JSONObject res = new JSONObject();
        HttpURLConnection conn = null;
        try {
            String safeUrl = normalizeHttpUrl(url);
            String actualPass = pass;
            if (actualPass == null || actualPass.length() == 0) {
                JSONObject savedCfg = new JSONObject(readWebDavCfgRaw(ctx));
                String savedBase = savedCfg.optString("url", "");
                if (savedBase.length() > 0 && originOfUrl(safeUrl).equals(originOfUrl(savedBase))) {
                    actualPass = vaultRead(ctx, "sys:webdav_pass");
                }
            }
            conn = executeWebDavReq(ctx, safeUrl, "OPTIONS", user, actualPass, null, null);
            int code = conn.getResponseCode();
            boolean ok = (code >= 200 && code < 300) || code == 405;
            if (!ok) {
                appendDiagLogEx(ctx, code >= 500 ? "ERR" : "WARN", "webdav", url, code, "OPTIONS 失败 HTTP " + code, false);
            }
            res.put("ok", ok);
            res.put("status", code);
            res.put("message", ok ? ("连接成功 (HTTP " + code + ")") : ("认证或路径错误 (HTTP " + code + ")"));
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", url, 0, "OPTIONS 异常: " + formatThrowableBrief(e), false);
            try {
                res.put("ok", false);
                res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return res;
    }

    public static JSONObject webdavUpload(Context ctx, String content) {
        JSONObject res = new JSONObject();
        HttpURLConnection conn = null;
        try {
            JSONObject cfg = new JSONObject(readWebDavCfgRaw(ctx));
            String base = cfg.optString("url", "");
            String user = cfg.optString("user", "");
            String rfile = cfg.optString("remoteFile", "jingzhan-backup.json");
            String pass = vaultRead(ctx, "sys:webdav_pass");
            String encPass = vaultRead(ctx, "sys:webdav_enc");
            if (base.length() == 0) throw new Exception("请先配置 WebDAV 地址");
            String payload = (encPass != null && encPass.length() > 0)
                    ? encryptWithPassword(content, encPass) : content;
            String targetUrl = joinWebDavUrl(base, rfile);
            byte[] bytes = payload.getBytes("UTF-8");
            conn = executeWebDavReq(ctx, targetUrl, "PUT", user, pass, bytes, "application/json; charset=utf-8");
            int code = conn.getResponseCode();
            if (code == 404 || code == 409) {
                try { conn.disconnect(); } catch (Exception ignored) {}
                conn = null;
                tryMkcolParent(ctx, targetUrl, user, pass);
                conn = executeWebDavReq(ctx, targetUrl, "PUT", user, pass, bytes, "application/json; charset=utf-8");
                code = conn.getResponseCode();
            }
            boolean ok = code >= 200 && code < 300;
            if (ok) {
                nativePrefs(ctx).edit().putString(KEY_WEBDAV_LAST_DAY, todayStr()).apply();
            } else {
                appendDiagLogEx(ctx, code >= 500 ? "ERR" : "WARN", "webdav", targetUrl, code, "PUT 上传失败 HTTP " + code, false);
            }
            res.put("ok", ok);
            res.put("status", code);
            res.put("encrypted", encPass != null && encPass.length() > 0);
            res.put("message", ok ? ("上传成功 (" + rfile + ")") : ("上传失败 HTTP " + code));
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", "upload", 0, formatThrowableBrief(e), false);
            try {
                res.put("ok", false);
                res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return res;
    }

    public static JSONObject webdavDownload(Context ctx, String overrideEncPass) {
        JSONObject res = new JSONObject();
        HttpURLConnection conn = null;
        try {
            JSONObject cfg = new JSONObject(readWebDavCfgRaw(ctx));
            String base = cfg.optString("url", "");
            String user = cfg.optString("user", "");
            String rfile = cfg.optString("remoteFile", "jingzhan-backup.json");
            String pass = vaultRead(ctx, "sys:webdav_pass");
            String encPass = (overrideEncPass != null && overrideEncPass.length() > 0)
                    ? overrideEncPass : vaultRead(ctx, "sys:webdav_enc");
            if (base.length() == 0) throw new Exception("请先配置 WebDAV 地址");
            String targetUrl = joinWebDavUrl(base, rfile);
            conn = executeWebDavReq(ctx, targetUrl, "GET", user, pass, null, null);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                appendDiagLogEx(ctx, code >= 500 ? "ERR" : "WARN", "webdav", targetUrl, code, "GET 拉取失败 HTTP " + code, false);
                res.put("ok", false);
                res.put("status", code);
                res.put("message", code == 404 ? "云端暂无备份文件 (404)" : ("拉取失败 HTTP " + code));
                return res;
            }
            InputStream is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try {
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > 12 * 1024 * 1024) {
                        throw new Exception("云端文件超过 12MB 上限");
                    }
                    bos.write(buf, 0, n);
                }
            } finally {
                try { is.close(); } catch (Exception ignored) {}
            }
            String raw = new String(bos.toByteArray(), "UTF-8").trim();
            JSONObject probe;
            try {
                probe = new JSONObject(raw);
            } catch (Exception jsonEx) {
                res.put("ok", false);
                res.put("status", code);
                res.put("message", "云端返回非 JSON 内容，请检查 WebDAV 地址或文件名");
                return res;
            }
            if ("jingzhan-encrypted-v1".equals(probe.optString("schema", ""))) {
                if (encPass == null || encPass.length() == 0) {
                    res.put("ok", false);
                    res.put("needPassword", true);
                    res.put("message", "云端备份已加密，请在上方填入加密口令后重试");
                    return res;
                }
                try {
                    raw = decryptWithPassword(raw, encPass);
                } catch (Exception decEx) {
                    res.put("ok", false);
                    res.put("needPassword", true);
                    res.put("message", "解密失败，请核对云端加密口令是否正确");
                    return res;
                }
            }
            res.put("ok", true);
            res.put("status", code);
            res.put("name", rfile);
            res.put("content", raw);
        } catch (Exception e) {
            appendDiagLogEx(ctx, "ERR", "webdav", "download", 0, formatThrowableBrief(e), false);
            try {
                res.put("ok", false);
                res.put("status", 0);
                res.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return res;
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

    public static void syncNativeMeta(final Context ctx, final String bgMetaJson,
                                      final String widgetSnapJson) {
        // v4.0.67: two large-JSON encryptions move off the bridge thread
        // onto the same FIFO persist executor as the proxy map.
        enqueuePersist(new Runnable() {
            @Override public void run() { syncNativeMetaNow(ctx, bgMetaJson, widgetSnapJson); }
        });
    }

    private static void syncNativeMetaNow(Context ctx, String bgMetaJson, String widgetSnapJson) {
        synchronized (META_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            long nextVer = sp.getLong(KEY_BG_META_VER, 0L) + 1L;
            SharedPreferences.Editor ed = sp.edit();
            if (bgMetaJson != null && bgMetaJson.length() > 1) {
                try {
                    ed.putString(KEY_BG_META, encryptPrefValue(ctx, bgMetaJson));
                    ed.putLong(KEY_BG_META_VER, nextVer);
                } catch (Exception encEx) {
                    appendDiagLogEx(ctx, "ERR", "vault", "bgMeta-enc", 0, formatThrowableBrief(encEx), false);
                }
            }
            if (widgetSnapJson != null && widgetSnapJson.length() > 1) {
                try {
                    ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, widgetSnapJson));
                } catch (Exception encSnapEx) {
                    appendDiagLogEx(ctx, "ERR", "vault", "widgetSnap-enc", 0, formatThrowableBrief(encSnapEx), false);
                }
            }
            ed.apply();
        }
        requestWidgetRefreshUI(ctx);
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

    public static void saveBgScheduleConfig(Context ctx, String cfgJson) {
        nativePrefs(ctx).edit().putString(KEY_BG_SCHEDULE, cfgJson == null ? "{}" : cfgJson).apply();
        scheduleBgTasks(ctx);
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
                    boolean ranToday = todayStr().equals(nativePrefs(ctx).getString(KEY_LAST_DAILY_RUN_DAY, ""));
                    boolean targetPassed = cal.getTimeInMillis() <= nowMs + 60000L;
                    if (targetPassed || ranToday) {
                        cal.add(Calendar.DAY_OF_MONTH, 1);
                    }
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(), pi);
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

    public static void scheduleBgTasks(Context ctx) {
        try {
            scheduleDailyAlarmOnly(ctx);
            JSONObject cfg = new JSONObject(getBgScheduleConfigJson(ctx));
            boolean bgRefresh = cfg.optBoolean("bgRefresh", false);
            int wantNotify = cfg.optBoolean("notify", true) ? 1 : 0;

            JobScheduler js = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (js != null) {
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
                        js.schedule(ji);
                    }
                } else {
                    js.cancel(JOB_ID_PERIODIC);
                }
            }
        } catch (Exception e) {
            appendDiagLog(ctx, "bg", "schedule", 0, String.valueOf(e));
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

    private static String readCookieHeaderForAcct(Context ctx, String origin, String acctKey, boolean allowCmFallback) {
        synchronized (COOKIE_VAULT_LOCK) {
            try {
                String normOrig = originOfUrl(origin);
                if (normOrig.length() == 0) normOrig = origin;
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(PREF_ACCT_COOKIES, Context.MODE_PRIVATE);
                String targetKey = "ck|" + normOrig + "|" + acctKey;
                String matchedKey = targetKey;
                String raw = sp.getString(targetKey, null);
                if (raw == null && origin != null && !normOrig.equals(origin)) {
                    matchedKey = "ck|" + origin + "|" + acctKey;
                    raw = sp.getString(matchedKey, null);
                }
                raw = decryptAndMigratePref(ctx, sp, matchedKey, raw);
                if (raw != null && raw.length() > 2) {
                    JSONObject obj = new JSONObject(raw);
                    StringBuilder sb = new StringBuilder();
                    Iterator<String> it = obj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = obj.optString(k, "");
                        if (k != null && k.length() > 0) {
                            if (sb.length() > 0) sb.append("; ");
                            sb.append(k).append("=").append(v);
                        }
                    }
                    if (sb.length() > 0) return sb.toString();
                }
                if (allowCmFallback && normOrig != null && normOrig.length() > 0) {
                    boolean hasSibling = false;
                    String pfx = "ck|" + normOrig + "|";
                    Map<String, ?> all = sp.getAll();
                    if (all != null) {
                        for (Map.Entry<String, ?> ent : all.entrySet()) {
                            String ek = ent.getKey();
                            if (ek != null && ek.startsWith(pfx) && !ek.equals(targetKey)) {
                                Object ev = ent.getValue();
                                if (ev instanceof String && ((String) ev).length() > 2) {
                                    hasSibling = true;
                                    break;
                                }
                            }
                        }
                    }
                    if (!hasSibling) {
                        try {
                            CookieManager cmInst = CookieManager.getInstance();
                            java.util.LinkedHashMap<String, String> cMap = new java.util.LinkedHashMap<String, String>();
                            String[] cPaths = new String[]{"", "/api/user/auth", "/api/user/auth/refresh", "/auth/status"};
                            for (String cp : cPaths) {
                                String cs = cmInst.getCookie(normOrig + cp);
                                if (cs != null && cs.length() > 0) {
                                    for (String p : cs.split(";")) {
                                        String tr = p.trim();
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
                }
                return null;
            } catch (Exception e) {
                return null;
            }
        }
    }

    private static boolean looksLikeHtml(String text) {
        if (text == null) return false;
        String t = text.trim().toLowerCase(Locale.US);
        return t.startsWith("<!doctype") || t.startsWith("<html") || t.startsWith("<head") || t.startsWith("<body");
    }

    private static boolean isWafShielded(int status, String text) {
        if (looksLikeHtml(text)) return true;
        if (text == null || text.length() == 0) return false;
        if (status == 403 || status == 503 || status == 429) {
            String low = text.length() > 1600 ? text.substring(0, 1600).toLowerCase(Locale.US) : text.toLowerCase(Locale.US);
            return low.contains("just a moment")
                    || low.contains("cf-browser-verification")
                    || low.contains("challenges.cloudflare")
                    || low.contains("_cf_chl_opt")
                    || low.contains("attention required")
                    || low.contains("ddos-guard")
                    || low.contains("enable javascript and cookies");
        }
        return false;
    }

    private static JSONObject simpleHttp(Context ctx, String urlStr, String method,
                                         JSONObject headers, String body) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        try {
            String curUrl = normalizeHttpUrl(urlStr);
            String origOrigin = originOfUrl(curUrl);
            String curMethod = (method == null || method.trim().length() == 0) ? "GET" : method.trim().toUpperCase(Locale.US);
            String curBody = body;
            int code = 0;
            for (int hop = 0; hop < 4; hop++) {
                boolean allowLanBg = (hop == 0 && WorkspaceKit.isUserConfiguredStationUrl(ctx, curUrl));
                conn = WorkspaceKit.openHttpConnectionWithPolicy(ctx, curUrl, 9000, 12000, allowLanBg);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(curMethod);
                conn.setRequestProperty("User-Agent", getWebUa(ctx));
                if (headers != null) {
                    Iterator<String> it = headers.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        conn.setRequestProperty(k, headers.optString(k, ""));
                    }
                }
                if (!"GET".equals(curMethod) && !"HEAD".equals(curMethod) && origOrigin.length() > 0) {
                    if (conn.getRequestProperty("Origin") == null) conn.setRequestProperty("Origin", origOrigin);
                    if (conn.getRequestProperty("Referer") == null) conn.setRequestProperty("Referer", origOrigin + "/");
                    if (conn.getRequestProperty("X-CSRF-Token") == null) {
                        String ckHdr = conn.getRequestProperty("Cookie");
                        if (ckHdr != null && ckHdr.contains("chatgpt2api_csrf=")) {
                            for (String cp : ckHdr.split(";")) {
                                String tr = cp.trim();
                                if (tr.startsWith("chatgpt2api_csrf=")) {
                                    try {
                                        String csrfV = java.net.URLDecoder.decode(tr.substring(17), "UTF-8");
                                        if (csrfV.length() > 0) conn.setRequestProperty("X-CSRF-Token", csrfV);
                                    } catch (Exception ignored) {}
                                    break;
                                }
                            }
                        }
                    }
                }
                if (curBody != null && curBody.length() > 0 && !"GET".equals(curMethod) && !"HEAD".equals(curMethod)) {
                    conn.setDoOutput(true);
                    OutputStream os = conn.getOutputStream();
                    try {
                        os.write(curBody.getBytes("UTF-8"));
                        os.flush();
                    } finally {
                        try { os.close(); } catch (Exception ignored) {}
                    }
                }
                code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) break;
                    URL resolved = new URL(new URL(curUrl), loc);
                    String nextUrl = resolved.toString();
                    if (!isHttpOrHttpsUrl(nextUrl) || !origOrigin.equals(originOfUrl(nextUrl))) {
                        out.put("status", 0);
                        out.put("ok", false);
                        out.put("error", "blocked cross-origin redirect");
                        return out;
                    }
                    curUrl = nextUrl;
                    if (code == 303 || ((code == 301 || code == 302) && "POST".equals(curMethod))) {
                        curMethod = "GET";
                        curBody = null;
                    }
                    continue;
                }
                break;
            }
            if (conn == null) {
                out.put("status", code);
                out.put("ok", false);
                out.put("error", "too many redirects");
                return out;
            }
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[4096];
                    int n;
                    int total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > 512 * 1024) break;
                        bos.write(buf, 0, n);
                    }
                } finally {
                    try { is.close(); } catch (Exception ignored) {}
                }
                text = new String(bos.toByteArray(), "UTF-8");
            }
            out.put("status", code);
            out.put("ok", code >= 200 && code < 300);
            out.put("text", text);
            String dateHdr = conn.getHeaderField("Date");
            if (dateHdr != null && dateHdr.length() > 0) out.put("date", dateHdr);
        } catch (Exception e) {
            try {
                out.put("status", 0);
                out.put("ok", false);
                out.put("error", String.valueOf(e));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return out;
    }

    private static boolean refreshNewApiTokenBg(Context ctx, JSONObject st, JSONObject cred,
                                                String credKey, String siteOrig, String ck, String uid) {
        if (cred.optBoolean("webNoRefresh", false)) return false;
        try {
            JSONObject hd = new JSONObject();
            hd.put("Origin", siteOrig);
            hd.put("Referer", siteOrig + "/");
            if (ck != null && ck.length() > 0) hd.put("Cookie", ck);
            if (uid != null && uid.length() > 0) {
                hd.put("New-Api-User", uid);
                if (st.optBoolean("veloera", false)) hd.put("Veloera-User", uid);
            }
            String sid = cred.optString("webSid", "");
            if (sid.length() > 0) hd.put("X-Auth-Session", sid);
            JSONObject r = simpleHttp(ctx, siteOrig + "/api/user/auth/refresh", "POST", hd, null);
            int rCode = r.optInt("status", 0);
            if (rCode == 404 || rCode == 405) {
                cred.put("webNoRefresh", true);
                JSONObject patch = new JSONObject();
                patch.put("webNoRefresh", true);
                patchStoreCredFields(ctx, credKey, patch, null);
                return false;
            }
            if (!r.optBoolean("ok")) return false;
            JSONObject j = new JSONObject(r.optString("text", "{}"));
            JSONObject bundle = j.optJSONObject("data") != null ? j.optJSONObject("data") : j;
            String tok = bundle != null ? bundle.optString("access_token", "") : "";
            if (tok.length() == 0) return false;
            cred.put("webAccessToken", tok);
            long exp = bundle.optLong("access_expires_at", 0L);
            long expMs = exp > 1000000000000L ? exp : (exp > 0L ? exp * 1000L : System.currentTimeMillis() + 600000L);
            cred.put("webAccessExp", expMs);
            JSONObject patch = new JSONObject();
            patch.put("webAccessToken", tok);
            patch.put("webAccessExp", expMs);
            patchStoreCredFields(ctx, credKey, patch, null);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean refreshSub2TokenBg(Context ctx, JSONObject st, JSONObject cred,
                                              String credKey, String apiOrig, String ck) {
        if (st.optBoolean("sub2NoRefresh", false)) return false;
        String rt = cred.optString("webRefresh", "");
        if (rt.length() == 0) return false;
        try {
            JSONObject hd = new JSONObject();
            hd.put("Content-Type", "application/json");
            if (ck != null && ck.length() > 0) hd.put("Cookie", ck);
            JSONObject reqBody = new JSONObject();
            reqBody.put("refresh_token", rt);
            JSONObject r = simpleHttp(ctx, apiOrig + "/api/v1/auth/refresh", "POST", hd, reqBody.toString());
            int rCode = r.optInt("status", 0);
            String rTxt = r.optString("text", "");
            if (rCode == 401 && !isWafShielded(rCode, rTxt)) {
                cred.remove("webRefresh");
                patchStoreCredFields(ctx, credKey, null, new String[]{"webRefresh"});
                return false;
            }
            if (rCode == 403 && !isWafShielded(rCode, rTxt)) {
                String low = rTxt.toLowerCase(Locale.US);
                if (low.contains("invalid") || low.contains("expired") || low.contains("revoked") || low.contains("refresh")) {
                    cred.remove("webRefresh");
                    patchStoreCredFields(ctx, credKey, null, new String[]{"webRefresh"});
                }
                return false;
            }
            if (!r.optBoolean("ok") || isWafShielded(rCode, rTxt)) return false;
            JSONObject j = new JSONObject(rTxt);
            JSONObject d = j.optJSONObject("data") != null ? j.optJSONObject("data") : j;
            if (d == null) return false;
            String at = d.optString("access_token", d.optString("accessToken", d.optString("token", "")));
            String nrt = d.optString("refresh_token", d.optString("refreshToken", ""));
            if (at.length() == 0) return false;
            long nowMs = System.currentTimeMillis();
            cred.put("webToken", at);
            if (nrt.length() > 0) cred.put("webRefresh", nrt);
            cred.put("sessionAt", nowMs);
            JSONObject patch = new JSONObject();
            patch.put("webToken", at);
            if (nrt.length() > 0) patch.put("webRefresh", nrt);
            patch.put("sessionAt", nowMs);
            patchStoreCredFields(ctx, credKey, patch, null);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String resolveApiOrigin(JSONObject st) {
        if (st == null) return "";
        String ah = st.optString("apiHost", "").trim();
        if (ah.length() > 0) {
            String o = originOfUrl(ah);
            if (o.length() > 0) return o;
        }
        return originOfUrl(st.optString("siteUrl", ""));
    }

    private static void markBgSessionExpired(Context ctx, JSONObject cred, String credKey, boolean dropSub2Tokens) {
        if (ctx == null || cred == null || credKey == null || credKey.length() == 0) return;
        try {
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
            patchStoreCredFields(ctx, credKey, patch, rems);
        } catch (Exception ignored) {}
    }

    private static final class BgBalResult { Double balance; boolean expired; boolean wafBlocked; boolean netError; int status; boolean hasClockOffset; long clockOffsetMs; }
    private static void captureClockOffset(JSONObject httpRes, BgBalResult dst) {
        if (httpRes == null || dst == null) return;
        long srvMs = parseHttpDateMs(httpRes.optString("date", ""));
        if (srvMs > 0L) { dst.clockOffsetMs = clampClockOffsetMs(srvMs - System.currentTimeMillis()); dst.hasClockOffset = true; }
    }

    private static BgBalResult queryBalanceBg(Context ctx, JSONObject st, JSONObject cred,
                                              String credKey, String acctKey, boolean allowCmFallback) {
        BgBalResult out = new BgBalResult();
        String siteOrig = originOfUrl(st.optString("siteUrl", ""));
        String apiOrig = resolveApiOrigin(st);
        if (siteOrig.length() == 0 && apiOrig.length() == 0) return out;
        String fam = st.optString("adapterResolved", "");
        if (fam.length() == 0) fam = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
        double qpu = st.optDouble("quotaPerUnit", 500000.0);
        if (qpu <= 0) qpu = 500000.0;

        try {
            JSONObject hd = new JSONObject();
            String tok = cred.optString("webToken", "");
            String accTok = cred.optString("webAccessToken", "");
            String apiTok = cred.optString("token", "");
            String uid = cred.optString("userId", cred.optString("webUserId", ""));
            String ck = readCookieHeaderForAcct(ctx, siteOrig, acctKey, allowCmFallback);
            if (ck != null && ck.length() > 0) hd.put("Cookie", ck);

            if ("sub2".equals(fam)) {
                if (tok.length() > 0) hd.put("Authorization", "Bearer " + tok);
                JSONObject r = simpleHttp(ctx, apiOrig + "/api/v1/auth/me", "GET", hd, null);
                int code = r.optInt("status", 0);
                String txt = r.optString("text", "");
                if ((code == 401 || code == 403) && !isWafShielded(code, txt)) {
                    if (refreshSub2TokenBg(ctx, st, cred, credKey, apiOrig, ck)) {
                        hd.put("Authorization", "Bearer " + cred.optString("webToken", ""));
                        r = simpleHttp(ctx, apiOrig + "/api/v1/auth/me", "GET", hd, null);
                        code = r.optInt("status", 0);
                        txt = r.optString("text", "");
                    }
                }
                out.status = code;
                captureClockOffset(r, out);
                if (isWafShielded(code, txt)) { out.wafBlocked = true; return out; }
                if (code == 401 || code == 403) { out.expired = true; return out; }
                if (r.optBoolean("ok")) {
                    JSONObject j = new JSONObject(txt);
                    JSONObject u = j.optJSONObject("data") != null ? j.optJSONObject("data") : j;
                    if (u != null && u.has("balance") && !u.isNull("balance")) {
                        out.balance = u.optDouble("balance");
                        return out;
                    }
                }
                if (code == 0 || code >= 500 || !r.optBoolean("ok")) out.netError = true;
            } else if ("generic".equals(fam)) {
                if (tok.length() > 0) hd.put("Authorization", "Bearer " + tok);
                String gStyle = st.optString("genStyle", "");
                if ("chatgpt2api".equals(gStyle) || gStyle.length() == 0) {
                    JSONObject rAuth = simpleHttp(ctx, siteOrig + "/auth/status", "GET", hd, null);
                    int aCode = rAuth.optInt("status", 0);
                    String aTxt = rAuth.optString("text", "");
                    if (isWafShielded(aCode, aTxt)) { out.wafBlocked = true; return out; }
                    if (rAuth.optBoolean("ok")) {
                        JSONObject aj = new JSONObject(aTxt);
                        if (aj.has("authenticated")) {
                            if (!aj.optBoolean("authenticated", false)) { out.expired = true; return out; }
                            JSONObject rProf = simpleHttp(ctx, siteOrig + "/api/user/profile", "GET", hd, null);
                            if (rProf.optBoolean("ok")) {
                                JSONObject pj = new JSONObject(rProf.optString("text", "{}"));
                                JSONObject pd = pj.optJSONObject("data") != null ? pj.optJSONObject("data") : pj;
                                if (pd != null && pd.has("balance_points") && !pd.isNull("balance_points")) {
                                    out.balance = pd.optDouble("balance_points", 0.0);
                                    return out;
                                }
                            }
                            return out;
                        }
                    }
                    if (aCode == 401 || aCode == 403) { out.expired = true; return out; }
                }
                JSONObject rP = simpleHttp(ctx, siteOrig + "/api/user/profile", "GET", hd, null);
                int pCode = rP.optInt("status", 0);
                String pTxt = rP.optString("text", "");
                if (isWafShielded(pCode, pTxt)) { out.wafBlocked = true; return out; }
                if (pCode == 401 || pCode == 403) { out.expired = true; return out; }
                if (rP.optBoolean("ok")) {
                    JSONObject pj = new JSONObject(pTxt);
                    JSONObject pd = pj.optJSONObject("data") != null ? pj.optJSONObject("data") : pj;
                    if (pd != null) {
                        if (pd.has("balance") && !pd.isNull("balance")) out.balance = pd.optDouble("balance", 0.0);
                        else if (pd.has("balance_points") && !pd.isNull("balance_points")) out.balance = pd.optDouble("balance_points", 0.0);
                    }
                }
                return out;
            } else if ("voapi".equals(fam)) {
                if (tok.length() == 0) { out.expired = true; return out; }
                hd.put("Authorization", "Bearer " + tok);
                JSONObject r = simpleHttp(ctx, siteOrig + "/api/user/info", "GET", hd, null);
                int code = r.optInt("status", 0);
                String txt = r.optString("text", "");
                out.status = code;
                captureClockOffset(r, out);
                if (isWafShielded(code, txt)) { out.wafBlocked = true; return out; }
                if (code == 401 || code == 403) { out.expired = true; return out; }
                if (r.optBoolean("ok")) {
                    JSONObject j = new JSONObject(txt);
                    if (j.optInt("code", -1) == 2) { out.expired = true; return out; }
                    JSONObject d = j.optJSONObject("data");
                    if (d != null) {
                        out.balance = d.optDouble("basicBalance", 0.0) + d.optDouble("bindBalance", 0.0);
                        return out;
                    }
                }
                if (code == 0 || code >= 500 || !r.optBoolean("ok")) out.netError = true;
            } else {
                if (apiTok.length() > 0 && uid.length() > 0) {
                    hd.put("Authorization", apiTok);
                } else if (accTok.length() > 0) {
                    hd.put("Authorization", "Bearer " + accTok);
                }
                if (uid.length() > 0) {
                    hd.put("New-Api-User", uid);
                    if (st.optBoolean("veloera", false)) hd.put("Veloera-User", uid);
                }
                JSONObject r = simpleHttp(ctx, siteOrig + "/api/user/self", "GET", hd, null);
                int code = r.optInt("status", 0);
                String txt = r.optString("text", "");
                if ((code == 401 || code == 403) && !isWafShielded(code, txt) && apiTok.length() == 0) {
                    if (refreshNewApiTokenBg(ctx, st, cred, credKey, siteOrig, ck, uid)) {
                        hd.put("Authorization", "Bearer " + cred.optString("webAccessToken", ""));
                        r = simpleHttp(ctx, siteOrig + "/api/user/self", "GET", hd, null);
                        code = r.optInt("status", 0);
                        txt = r.optString("text", "");
                    }
                }
                out.status = code;
                captureClockOffset(r, out);
                if (isWafShielded(code, txt)) { out.wafBlocked = true; return out; }
                if (code == 401 || code == 403) { out.expired = true; return out; }
                if (r.optBoolean("ok")) {
                    JSONObject j = new JSONObject(txt);
                    if (j.has("success") && !j.optBoolean("success", false)) {
                        String em = j.optString("message", j.optString("msg", "")).toLowerCase(Locale.US);
                        if (em.contains("未登录") || em.contains("无权") || em.contains("登录") || em.contains("unauth") || em.contains("login") || em.contains("token")) {
                            out.expired = true;
                        } else {
                            out.netError = true;
                        }
                        return out;
                    }
                    JSONObject d = j.optJSONObject("data");
                    if (d != null && d.has("quota") && !d.isNull("quota")) {
                        out.balance = d.optDouble("quota", 0.0) / qpu;
                        return out;
                    }
                }
                if (code == 0 || code >= 500 || !r.optBoolean("ok")) out.netError = true;
            }
        } catch (Exception e) {
            out.netError = true;
        }
        return out;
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

    private static String probeApiKeyBg(Context ctx, JSONObject st, JSONObject cred) {
        String key = pickPrimaryKeyBg(cred);
        if (key.length() == 0) return "nokey";
        String apiBase = st.optString("apiBase", "").trim();
        if (apiBase.length() == 0) {
            String apiOrig = resolveApiOrigin(st);
            if (apiOrig.length() == 0) return "skip";
            apiBase = apiOrig + "/v1";
        }
        while (apiBase.endsWith("/")) apiBase = apiBase.substring(0, apiBase.length() - 1);
        String url = apiBase + "/models";
        try {
            String pUa = st.optString("probeUa", "").trim();
            JSONObject customHdrs = st.optJSONObject("customHeaders");
            try {
                String stIdForHdr = st.optString("id", "");
                if (stIdForHdr.length() > 0) {
                    String sensRaw = getStationSensitiveHeaders(ctx, stIdForHdr);
                    if (sensRaw != null && sensRaw.length() > 2) {
                        JSONObject sensObj = new JSONObject(sensRaw);
                        if (customHdrs == null) customHdrs = new JSONObject();
                        Iterator<String> sIt = sensObj.keys();
                        while (sIt.hasNext()) {
                            String sk = sIt.next();
                            String sv = sensObj.optString(sk, "").trim();
                            if (sk != null && sk.length() > 0 && sv.length() > 0) customHdrs.put(sk, sv);
                        }
                    }
                }
            } catch (Exception ignoredSensHdr) {}
            String fam = st.optString("adapterResolved", "");
            String uid = ("newapi".equals(fam) || fam.length() == 0) ? cred.optString("userId", cred.optString("webUserId", "")) : "";
            List<String> uaList = new ArrayList<String>();
            if (pUa.length() > 0) uaList.add(pUa);
            else uaList.add("OpenAI/JS 4.77.0");
            for (String fbUa : new String[]{
                    "codex_cli_rs/0.178.0 (Linux 6.6.0; aarch64) xterm-256color",
                    "claude-cli/2.1.337 (external, cli)",
                    "opencode/2.4.1"}) {
                if (!uaList.contains(fbUa)) uaList.add(fbUa);
            }
            int code = 0; String txt = ""; String lastErr = "";
            for (int ui = 0; ui < uaList.size(); ui++) {
                String curUa = uaList.get(ui);
                JSONObject hd = new JSONObject();
                hd.put("Authorization", "Bearer " + key);
                hd.put("User-Agent", curUa);
                if (curUa.startsWith("codex_cli_rs")) {
                    String codexSid = java.util.UUID.randomUUID().toString();
                    hd.put("originator", "codex_cli_rs");
                    hd.put("version", "0.178.0");
                    hd.put("session_id", codexSid);
                    hd.put("session-id", codexSid);
                    hd.put("thread_id", codexSid);
                    hd.put("thread-id", codexSid);
                    hd.put("x-client-request-id", codexSid);
                    hd.put("x-codex-window-id", codexSid + ":0");
                } else if (curUa.startsWith("claude-cli")) {
                    hd.put("x-app", "cli");
                    hd.put("anthropic-version", "2023-06-01");
                    hd.put("anthropic-client-platform", "claude-code");
                }
                if (uid.length() > 0) {
                    hd.put("New-Api-User", uid);
                    if (st.optBoolean("veloera", false)) hd.put("Veloera-User", uid);
                }
                if (customHdrs != null) {
                    Iterator<String> ckIt = customHdrs.keys();
                    while (ckIt.hasNext()) {
                        String hk = ckIt.next();
                        String hv = customHdrs.optString(hk, "").trim();
                        if (hk != null && hk.length() > 0 && hv.length() > 0) hd.put(hk, hv);
                    }
                }
                JSONObject r = simpleHttp(ctx, url, "GET", hd, null);
                code = r.optInt("status", 0);
                txt = r.optString("text", "");
                lastErr = r.optString("error", "");
                if (isWafShielded(code, txt)) return "waf";
                if (code >= 200 && code < 300) return "ok";
                String low = txt.toLowerCase(Locale.US);
                boolean isClientRej = low.contains("client_not_allowed") || low.contains("unauthorized_client")
                        || low.contains("user-agent") || low.contains("user_agent") || low.contains("forbidden")
                        || txt.contains("客户端") || txt.contains("仅支持");
                boolean isKeyDead = (low.contains("invalid") && (low.contains("key") || low.contains("token")))
                        || low.contains("disabled") || low.contains("revoked")
                        || txt.contains("无效") || txt.contains("禁用") || txt.contains("令牌");
                if ((code == 401 || code == 403) && !isKeyDead && (isClientRej || code == 403)) continue;
                break;
            }
            if (code == 401 || code == 403) {
                String low = txt.toLowerCase(Locale.US);
                if ((low.contains("invalid") && (low.contains("key") || low.contains("token")))
                        || low.contains("disabled") || low.contains("revoked")
                        || txt.contains("无效") || txt.contains("禁用") || txt.contains("令牌")) {
                    appendDiagLog(ctx, "bg-conn", url, code, "后台密钥探活被拒 HTTP " + code + "（响应体已省略 len=" + (txt == null ? 0 : txt.length()) + "）");
                    return "fail";
                }
                return "skip";
            }
            if (code == 0 || code >= 500) {
                appendDiagLog(ctx, "bg-conn", url, code, "后台接口不可达: " + (lastErr.length() > 0 ? lastErr : ("HTTP " + code)));
                return "net_err";
            }
            return "skip";
        } catch (Exception e) {
            return "skip";
        }
    }

    /** R-05: true when the JSON envelope explicitly reports failure. */
    private static boolean envelopeFailed(JSONObject j) {
        if (j == null) return true;
        if (j.has("success") && !j.optBoolean("success", false)) return true;
        if (j.has("code") && j.optInt("code", 0) != 0) return true;
        return false;
    }

    /** R-05: "already checked in" only from an explicit message field. */
    private static boolean isAlreadyCheckedMsg(String msg) {
        if (msg == null || msg.length() == 0) return false;
        String low = msg.toLowerCase(Locale.US);
        return msg.contains("已签") || msg.contains("已经签到") || msg.contains("重复签到")
                || low.contains("already checked") || low.contains("already signed")
                || low.contains("already_check") || low.contains("already check");
    }

    private static String tryCheckinBg(Context ctx, JSONObject st, JSONObject cred,
                                       String credKey, String acctKey, boolean allowCmFallback) {
        String siteOrig = originOfUrl(st.optString("siteUrl", ""));
        String apiOrig = resolveApiOrigin(st);
        if (siteOrig.length() == 0 && apiOrig.length() == 0) return "manual";
        String fam = st.optString("adapterResolved", "");
        if (fam.length() == 0) fam = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
        boolean isVisit = st.optBoolean("visitCk", false);
        if (!st.has("visitCk")) {
            String sid = st.optString("id", "");
            String host = hostOfUrl(st.optString("siteUrl", "")).toLowerCase(Locale.US);
            if ("freegg".equals(sid) || "freegg.app".equals(host) || host.endsWith(".freegg.app")) isVisit = true;
        }
        try {
            JSONObject hd = new JSONObject();
            String tok = cred.optString("webToken", "");
            String accTok = cred.optString("webAccessToken", "");
            String apiTok = cred.optString("token", "");
            String uid = cred.optString("userId", cred.optString("webUserId", ""));
            String ck = readCookieHeaderForAcct(ctx, siteOrig, acctKey, allowCmFallback);
            if (ck != null && ck.length() > 0) hd.put("Cookie", ck);
            if (isVisit && siteOrig.length() > 0) {
                String vPath = st.optString("ckPage", "");
                if (vPath.length() == 0) vPath = st.optString("checkinPath", "/dashboard/overview");
                String vUrl = vPath.startsWith("http") ? vPath : (siteOrig + (vPath.startsWith("/") ? vPath : "/" + vPath));
                // R-04: the visit itself is the check-in action, so its result
                // must be verified. A readable balance alone never proves the
                // daily grant landed.
                JSONObject vr = simpleHttp(ctx, vUrl, "GET", hd, null);
                int vCode = vr.optInt("status", 0);
                String vTxt = vr.optString("text", "");
                if (isWafShielded(vCode, vTxt)) {
                    appendDiagLog(ctx, "bg-ck", vUrl, vCode, "访问型签到页命中人机盾，未确认签到");
                    return "manual";
                }
                if (vCode == 401 || vCode == 403) {
                    String vLow = vTxt.toLowerCase(Locale.US);
                    if (vLow.contains("未登录") || vLow.contains("unauth") || vLow.contains("login")
                            || vLow.contains("失效") || vLow.contains("expired")) {
                        return "expired";
                    }
                    appendDiagLog(ctx, "bg-ck", vUrl, vCode, "访问型签到页 HTTP " + vCode + "，未确认签到");
                    return "manual";
                }
                if (vCode < 200 || vCode >= 400) {
                    appendDiagLog(ctx, "bg-ck", vUrl, vCode,
                            "访问型签到页请求失败 HTTP " + vCode + "，未确认签到");
                    return "manual";
                }
                BgBalResult vb = queryBalanceBg(ctx, st, cred, credKey, acctKey, allowCmFallback);
                if (vb.expired) return "expired";
                if (vb.wafBlocked || vb.netError) return "manual";
                if (vb.balance == null) {
                    appendDiagLog(ctx, "bg-ck", vUrl, vCode, "访问型签到后余额不可读，未确认签到");
                    return "manual";
                }
                return "done";
            }
            if ("generic".equals(fam)) {
                if (!"chatgpt2api".equals(st.optString("genStyle", ""))) return "manual";
                if (tok.length() > 0) hd.put("Authorization", "Bearer " + tok);
                JSONObject rSt = simpleHttp(ctx, siteOrig + "/api/user/check-in", "GET", hd, null);
                if (rSt.optInt("status", 0) == 401) return "expired";
                if (rSt.optBoolean("ok")) {
                    try {
                        JSONObject sj = new JSONObject(rSt.optString("text", "{}"));
                        if (!envelopeFailed(sj)) {
                            JSONObject sd = sj.optJSONObject("data") != null ? sj.optJSONObject("data") : sj;
                            if (sd != null && sd.optBoolean("checked_in", false)) return "already";
                        }
                    } catch (Exception ignored) {}
                }
                hd.put("Content-Type", "application/json");
                JSONObject rCl = simpleHttp(ctx, siteOrig + "/api/user/check-in", "POST", hd, "{}");
                int cCode = rCl.optInt("status", 0);
                if (cCode == 401) return "expired";
                if (rCl.optBoolean("ok")) {
                    try {
                        JSONObject cj = new JSONObject(rCl.optString("text", "{}"));
                        if (envelopeFailed(cj)) {
                            String cMsg = cj.optString("message", cj.optString("msg", ""));
                            if (isAlreadyCheckedMsg(cMsg)) return "already";
                            appendDiagLog(ctx, "bg-ck", siteOrig + "/api/user/check-in", cCode, cMsg);
                            return "manual";
                        }
                        JSONObject cd = cj.optJSONObject("data") != null ? cj.optJSONObject("data") : cj;
                        // R-05: only an explicit checked_in=true proves success;
                        // balance_points merely existing does not.
                        if (cd != null && cd.optBoolean("checked_in", false)) return "done";
                    } catch (Exception ignored) {}
                }
                return "manual";
            }
            if ("sub2".equals(fam) || "voapi".equals(fam)) {
                if (tok.length() > 0) hd.put("Authorization", "Bearer " + tok);
            } else {
                if (apiTok.length() > 0 && uid.length() > 0) hd.put("Authorization", apiTok);
                else if (accTok.length() > 0) hd.put("Authorization", "Bearer " + accTok);
                else if (tok.length() > 0) hd.put("Authorization", "Bearer " + tok);
            }
            if (uid.length() > 0) {
                hd.put("New-Api-User", uid);
                if (st.optBoolean("veloera", false)) hd.put("Veloera-User", uid);
            }

            JSONObject recApi = st.optJSONObject("ckApi");
            String url;
            String method = "POST";
            String body = null;
            if (recApi != null && recApi.optString("url", "").trim().length() > 0) {
                url = recApi.optString("url").trim();
                if (url.startsWith("/") && siteOrig.length() > 0) url = siteOrig + url;
                String recOrig = originOfUrl(url);
                if (recOrig.length() == 0 || (!recOrig.equals(siteOrig) && !recOrig.equals(apiOrig))) {
                    appendDiagLogEx(ctx, "WARN", "bg-ck", url, 0, "已拦截跨源自定义签到接口", false);
                    return "manual";
                }
                method = recApi.optString("method", "POST");
                body = recApi.optString("body", "");
                if (recApi.optString("ct", "").length() > 0) hd.put("Content-Type", recApi.optString("ct"));
            } else if ("sub2".equals(fam)) {
                url = apiOrig + "/api/v1/user/checkin";
            } else if ("voapi".equals(fam)) {
                url = siteOrig + "/api/check_in";
            } else if (st.optBoolean("veloera", false)) {
                url = siteOrig + "/api/user/check_in";
            } else {
                url = siteOrig + "/api/user/checkin";
            }
            JSONObject r = simpleHttp(ctx, url, method, hd, body);
            int code = r.optInt("status", 0);
            String txt = r.optString("text", "");
            long ckSrvMs = parseHttpDateMs(r.optString("date", ""));
            if (ckSrvMs > 0L) { try { st.put("srvClockOffsetMs", clampClockOffsetMs(ckSrvMs - System.currentTimeMillis())); } catch (Exception ignored) {} }
            if ("sub2".equals(fam) && (recApi == null || recApi.optString("url", "").trim().length() == 0)
                    && (code == 404 || code == 405)) {
                url = apiOrig + "/api/checkin";
                r = simpleHttp(ctx, url, method, hd, body);
                code = r.optInt("status", 0);
                txt = r.optString("text", "");
            }
            if ((code == 401 || code == 403) && !isWafShielded(code, txt)) {
                if ("sub2".equals(fam) && refreshSub2TokenBg(ctx, st, cred, credKey, apiOrig, ck)) {
                    hd.put("Authorization", "Bearer " + cred.optString("webToken", ""));
                    r = simpleHttp(ctx, url, method, hd, body);
                    code = r.optInt("status", 0);
                    txt = r.optString("text", "");
                } else if ("newapi".equals(fam) && apiTok.length() == 0 && refreshNewApiTokenBg(ctx, st, cred, credKey, siteOrig, ck, uid)) {
                    hd.put("Authorization", "Bearer " + cred.optString("webAccessToken", ""));
                    r = simpleHttp(ctx, url, method, hd, body);
                    code = r.optInt("status", 0);
                    txt = r.optString("text", "");
                }
            }
            if (isWafShielded(code, txt)) {
                appendDiagLog(ctx, "bg-ck", url, code, "HTML/人机盾页面拦截，保留登录态并降级页面签到");
                return "manual";
            }
            if (code == 401) return "expired";
            if (code == 403) {
                String low403 = txt.toLowerCase(Locale.US);
                if (low403.contains("未登录") || low403.contains("unauth") || low403.contains("login")
                        || low403.contains("token") || low403.contains("失效") || low403.contains("expired")) {
                    return "expired";
                }
                appendDiagLog(ctx, "bg-ck", url, code, "HTTP 403 签到受限/未开启，保留登录态");
                return "manual";
            }
            if (r.optBoolean("ok")) {
                try {
                    JSONObject j = new JSONObject(txt);
                    if ("voapi".equals(fam) && j.optInt("code", -1) == 2) return "expired";
                    String msg = j.optString("message", j.optString("msg", ""));
                    // R-05: structured judgement only. "already" must come from
                    // the message field of a parsed envelope, never from a raw
                    // substring scan of the whole body (error pages and failure
                    // payloads can contain those words too).
                    if (isAlreadyCheckedMsg(msg)) return "already";
                    if (envelopeFailed(j)) {
                        appendDiagLog(ctx, "bg-ck", url, code, msg);
                        return "manual";
                    }
                    JSONObject dataObj = j.optJSONObject("data");
                    if (dataObj != null && dataObj.has("checked_in")
                            && !dataObj.optBoolean("checked_in", false)) {
                        appendDiagLog(ctx, "bg-ck", url, code, "签到响应 checked_in=false，未确认签到");
                        return "manual";
                    }
                    boolean envelopeOk = j.optBoolean("success", false)
                            || (j.has("code") && j.optInt("code", -1) == 0);
                    boolean dataOk = dataObj != null && dataObj.length() > 0;
                    if (envelopeOk || dataOk) {
                        return "done";
                    }
                    appendDiagLog(ctx, "bg-ck", url, code, "签到响应无成功信封/数据，未确认签到");
                    return "manual";
                } catch (Exception ignored) {
                    appendDiagLog(ctx, "bg-ck", url, code, "非 JSON 响应，降级页面签到");
                    return "manual";
                }
            }
            String failMsg = (txt != null && txt.trim().length() > 0)
                    ? txt : r.optString("error", "HTTP " + code + " 空响应");
            appendDiagLog(ctx, "bg-ck", url, code, failMsg);
            if (code == 0 || code >= 500 || code == 429 || code == 408) return "retry";
        } catch (Exception e) {
            appendDiagLog(ctx, "bg-ck", st.optString("name", ""), 0, String.valueOf(e));
            return "retry";
        }
        return "manual";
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
                String wToday = stationDayAt(System.currentTimeMillis(), wClockOff);
                String wCkState = a.optString("checkin", "");
                boolean ckEligible = !stCkDisabled && !"none".equals(wCkState) && ("todo".equals(wCkState) || "done".equals(wCkState));
                boolean ckDone = ckEligible && "done".equals(wCkState) && wToday.equals(a.optString("checkinDay", ""));
                if (ckEligible) {
                    totalElig++;
                    stAnyCkElig = true;
                    if (ckDone) totalDone++;
                    else stAnyCkTodo = true;
                }
                String acctWarnTag = "", acctWarnLvl = "err";
                String metaConnState = a.optString("connState", "");
                if ("needlogin".equals(state)) { acctWarnTag = "掉线"; acctWarnLvl = "warn"; }
                else if ("fail".equals(metaConnState)) { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                else if ("existent".equals(metaConnState)) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                else if ("nokey".equals(metaConnState)) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                else if ("error".equals(state)) { acctWarnTag = "异常"; acctWarnLvl = "err"; }
                if (acctWarnTag.length() > 0 && (!stHasWarn || ("warn".equals(stWarnLvl) && "err".equals(acctWarnLvl)))) {
                    stHasWarn = true; stWarnTag = acctWarnTag; stWarnLvl = acctWarnLvl;
                }
                if (isPrimaryAcct) { stPrimaryBal = curBal; stPrimaryPicked = true; }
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

    public static JSONObject runBackgroundSyncAndCheckin(Context ctx, boolean doCheckin,
                                                         boolean doRefresh, boolean notifyUser) {
        synchronized (BG_SYNC_LOCK) {
            JSONObject summary = new JSONObject();
            int okCk = 0, alreadyCk = 0, manualCk = 0, retryableCk = 0, expiredN = 0, lowBalN = 0, refOk = 0;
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
                JSONObject cfg = new JSONObject(getBgScheduleConfigJson(ctx));
                double lowThresh = cfg.optDouble("lowBalanceThreshold", 0.0);

                LinkedHashMap<String, JSONObject> newUpdates = new LinkedHashMap<String, JSONObject>();
                LinkedHashMap<String, JSONObject> acctMetaPatches = new LinkedHashMap<String, JSONObject>();

                List<WidgetRowCand> allWidgetRows = new ArrayList<WidgetRowCand>();
                int totalElig = 0, totalDone = 0, connectedN = 0, warnStN = 0, okStN = 0;
                double totalUsd = 0.0;
                boolean metaMutated = false;
                boolean interrupted = false;

                for (int i = 0; i < stArr.length(); i++) {
                    if (Thread.currentThread().isInterrupted()) { interrupted = true; break; }
                    JSONObject st = stArr.optJSONObject(i);
                    if (st == null) continue;
                    JSONArray accts = st.optJSONArray("accounts");
                    if (accts == null) continue;
                    String stId = st.optString("id", "");
                    String stOrigin = originOfUrl(st.optString("siteUrl", ""));
                    int sameOrigCount = 0;
                    for (int si = 0; si < stArr.length(); si++) {
                        JSONObject sOther = stArr.optJSONObject(si);
                        if (sOther != null && stOrigin.length() > 0 && stOrigin.equals(originOfUrl(sOther.optString("siteUrl", "")))) {
                            JSONArray oa = sOther.optJSONArray("accounts");
                            sameOrigCount += (oa != null ? oa.length() : 1);
                        }
                    }
                    boolean allowCmFallback = sameOrigCount <= 1;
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
                        if (Thread.currentThread().isInterrupted()) { interrupted = true; break; }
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
                            boolean hasAuth = cred != null && (cred.optBoolean("sessionOk", false)
                                    || cred.optString("webToken", "").length() > 0
                                    || (cred.optString("token", "").length() > 0 && cred.optString("userId", "").length() > 0));
                            Double beforeBal = a.has("balance") && !a.isNull("balance") ? a.optDouble("balance") : null;
                            Double curBal = beforeBal;
                            if (hasAuth || hasKey || beforeBal != null) stConn = true;

                            boolean isExpired = false;
                            boolean isWaf = false;
                            boolean isNetErr = false;
                            boolean refSucceeded = false;

                            if (doRefresh && hasAuth) {
                                BgBalResult br = queryBalanceBg(ctx, st, cred, credKey, acctKey, allowCmFallback);
                                if (Thread.currentThread().isInterrupted()) { interrupted = true; break; }
                                if (br.hasClockOffset) { stClockOffMs = br.clockOffsetMs; st.put("srvClockOffsetMs", stClockOffMs); }
                                if (br.wafBlocked) {
                                    isWaf = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, br.status, "后台刷新命中人机盾/HTML页，保留登录态");
                                } else if (br.expired) {
                                    isExpired = true;
                                    expiredN++;
                                    String famBg = st.optString("adapterResolved", "");
                                    if (famBg.length() == 0) famBg = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
                                    markBgSessionExpired(ctx, cred, credKey, "sub2".equals(famBg) || "voapi".equals(famBg));
                                    a.put("state", "needlogin");
                                    acctMutated = true;
                                    metaMutated = true;
                                    if (alertNames.length() > 0) alertNames.append("、");
                                    alertNames.append(dispName).append("(掉线)");
                                    appendDiagLog(ctx, "bg-ref", dispName, br.status > 0 ? br.status : 401, "后台刷新 401/403 登录失效");
                                } else if (br.balance != null) {
                                    curBal = br.balance;
                                    a.put("balance", curBal);
                                    a.put("state", "ok");
                                    acctMutated = true;
                                    metaMutated = true;
                                    refSucceeded = true;
                                    refOk++;
                                } else if (br.netError) {
                                    isNetErr = true;
                                    a.put("state", "error");
                                    acctMutated = true;
                                    metaMutated = true;
                                    appendDiagLog(ctx, "bg-ref", dispName, br.status, "后台刷新网络或服务端异常");
                                }
                            }

                            JSONObject cs = cred != null ? cred.optJSONObject("connSummary") : null;
                            boolean hasCs = cs != null;
                            boolean csOk = hasCs && cs.optBoolean("ok", false);
                            boolean csBgOnly = hasCs && cs.optBoolean("bg", false);
                            boolean csNoKey = hasCs && cs.optBoolean("noKey", false);
                            boolean csExistent = hasCs && cs.optBoolean("existent", false);
                            String metaConnState = a.optString("connState", "");

                            String apiProbe = "skip";
                            if (doRefresh && hasKey && (!hasCs || csOk || csBgOnly)) {
                                apiProbe = probeApiKeyBg(ctx, st, cred);
                                if ("ok".equals(apiProbe) && csBgOnly && !csOk) {
                                    a.put("connState", "ok");
                                    acctMutated = true;
                                    metaMutated = true;
                                    csOk = true;
                                }
                            }

                            long acctClockOffMs = a.has("srvClockOffsetMs") ? clampClockOffsetMs(a.optLong("srvClockOffsetMs", stClockOffMs)) : stClockOffMs;
                            String stToday = stationDayAt(System.currentTimeMillis(), acctClockOffMs);
                            String aCkState = a.optString("checkin", "");
                            boolean ckEligible = !stCkDisabled && !"none".equals(aCkState) && ("todo".equals(aCkState) || "done".equals(aCkState));
                            boolean ckDone = ckEligible && "done".equals(aCkState) && stToday.equals(a.optString("checkinDay", ""));
                            if (ckEligible) { totalElig++; stAnyCkElig = true; }
                            String ckOutcome = null; long ckOccurredAt = 0L; double deltaUsd = 0.0, deltaPts = 0.0;
                            if (doCheckin && ckEligible && !ckDone && !isExpired
                                    && (!hasAuth || st.optBoolean("reloginCk", false))) {
                                // R-02: eligible but cannot run in background (no
                                // login state, or needs page relogin). Count as
                                // pending/manual so the day is not silently
                                // treated as successfully finished.
                                manualCk++;
                            }
                            if (doCheckin && ckEligible && hasAuth && !isExpired && !ckDone && !st.optBoolean("reloginCk", false)) {
                                ckOutcome = tryCheckinBg(ctx, st, cred, credKey, acctKey, allowCmFallback);
                                ckOccurredAt = System.currentTimeMillis();
                                if (st.has("srvClockOffsetMs")) acctClockOffMs = clampClockOffsetMs(st.optLong("srvClockOffsetMs", acctClockOffMs));
                                if ("done".equals(ckOutcome)) {
                                    BgBalResult afterRes = queryBalanceBg(ctx, st, cred, credKey, acctKey, allowCmFallback);
                                    if (afterRes.hasClockOffset) { acctClockOffMs = afterRes.clockOffsetMs; stClockOffMs = afterRes.clockOffsetMs; st.put("srvClockOffsetMs", stClockOffMs); }
                                    stToday = stationDayAt(ckOccurredAt, acctClockOffMs);
                                    if (afterRes.balance != null && afterRes.balance >= 0) {
                                        if (curBal != null && afterRes.balance > curBal + 0.0001) {
                                            double rawDelta = afterRes.balance - curBal;
                                            if (isPts) deltaPts = rawDelta;
                                            else if (!isTok && !isVoCny) { deltaUsd = rawDelta; totalDeltaUsd += deltaUsd; } // CNY 收益原币记账，不折美元
                                        }
                                        curBal = afterRes.balance; a.put("balance", curBal); a.put("state", "ok"); refSucceeded = true; isNetErr = false;
                                    }
                                    ckDone = true; a.put("checkin", "done"); a.put("checkinDay", stToday); acctMutated = true; metaMutated = true; okCk++;
                                } else if ("already".equals(ckOutcome)) {
                                    stToday = stationDayAt(ckOccurredAt, acctClockOffMs);
                                    ckDone = true; a.put("checkin", "done"); a.put("checkinDay", stToday); acctMutated = true; metaMutated = true; alreadyCk++;
                                } else if ("expired".equals(ckOutcome)) {
                                    isExpired = true;
                                    expiredN++;
                                    String famCk = st.optString("adapterResolved", "");
                                    if (famCk.length() == 0) famCk = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
                                    markBgSessionExpired(ctx, cred, credKey, "sub2".equals(famCk) || "voapi".equals(famCk));
                                    a.put("state", "needlogin");
                                    acctMutated = true;
                                    metaMutated = true;
                                    if (alertNames.length() > 0) alertNames.append("、");
                                    alertNames.append(dispName).append("(掉线)");
                                } else if ("retry".equals(ckOutcome)) {
                                    manualCk++;
                                    retryableCk++;
                                } else {
                                    manualCk++;
                                }
                            }

                            if (ckEligible) {
                                if (ckDone) totalDone++;
                                else stAnyCkTodo = true;
                            }
                            if (curBal != null && curBal >= 0 && !isPts && !isTok) {
                                if (!isVoCny) totalUsd += curBal; // CNY 不折美元、不进 USD 合计
                                if (lowThresh > 0 && curBal < lowThresh) {
                                    lowBalN++;
                                    if (alertNames.length() > 0) alertNames.append("、");
                                    alertNames.append(dispName).append("(").append(formatWidgetVal(st, curBal)).append(")");
                                }
                            }

                            String acctWarnTag = "";
                            String acctWarnLvl = "err";
                            String prevState = a.optString("state", "");
                            if (isExpired || (!hasAuth && "needlogin".equals(prevState))) {
                                acctWarnTag = "掉线";
                                acctWarnLvl = "warn";
                            } else if (hasCs && !csOk) {
                                if (csNoKey) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                                else if (csExistent) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                                else { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                            } else if (!hasCs && ("fail".equals(metaConnState) || "existent".equals(metaConnState) || "nokey".equals(metaConnState))) {
                                if ("nokey".equals(metaConnState)) { acctWarnTag = "无钥"; acctWarnLvl = "warn"; }
                                else if ("existent".equals(metaConnState)) { acctWarnTag = "探针"; acctWarnLvl = "warn"; }
                                else { acctWarnTag = "不通"; acctWarnLvl = "err"; }
                            } else if ("fail".equals(apiProbe) || "net_err".equals(apiProbe) || isNetErr) {
                                acctWarnTag = "不通";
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

                            if (isPrimaryAcct) {
                                stPrimaryBal = curBal;
                                stPrimaryPicked = true;
                            }

                            String uk = stId + "|" + aid;
                            if (acctMutated) {
                                JSONObject mp = new JSONObject();
                                if (a.has("balance") && !a.isNull("balance")) mp.put("balance", a.optDouble("balance"));
                                mp.put("state", a.optString("state", ""));
                                mp.put("checkin", a.optString("checkin", ""));
                                mp.put("checkinDay", a.optString("checkinDay", ""));
                                if (a.has("connState")) mp.put("connState", a.optString("connState", ""));
                                acctMetaPatches.put(uk, mp);
                            }

                            boolean apiProbeBad = "fail".equals(apiProbe) || "net_err".equals(apiProbe);
                            boolean apiProbeRecovered = "ok".equals(apiProbe) && csBgOnly && !hasCs;
                            if (refSucceeded || ckOutcome != null || isExpired || isNetErr || apiProbeBad || "ok".equals(apiProbe)) {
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
                                String effBizDay = stationDayAt(effCkAt, acctClockOffMs);
                                if (acctClockOffMs != 0L) up.put("srvClockOffsetMs", acctClockOffMs);
                                if ("done".equals(ckOutcome) || "already".equals(ckOutcome)) { up.put("checkinDone", true); up.put("checkinDay", effBizDay); up.put("checkinAt", effCkAt); }
                                if (deltaUsd > 0.0001) { up.put("deltaUsd", deltaUsd); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("usd", deltaUsd).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                else if (deltaPts > 0.0001) { up.put("deltaPoints", deltaPts); up.put("deltaDay", effBizDay); JSONArray dl = new JSONArray(); dl.put(new JSONObject().put("day", effBizDay).put("points", deltaPts).put("at", effCkAt)); up.put("deltaLedger", dl); }
                                if (isExpired) up.put("expired", true);
                                else if (refSucceeded) up.put("expired", false);
                                if (isNetErr) up.put("netError", true);
                                else if (refSucceeded) up.put("netError", false);
                                up.put("wafBlocked", isWaf);
                                if (apiProbeBad || "ok".equals(apiProbe)) {
                                    up.put("apiProbe", apiProbe);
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
                            JSONArray prevLedger = prev.optJSONArray("deltaLedger");
                            if (prevLedger != null && prevLedger.length() > 0) {
                                for (int li = 0; li < prevLedger.length(); li++) {
                                    JSONObject lo = prevLedger.optJSONObject(li);
                                    if (lo == null) continue;
                                    String ld = lo.optString("day", "");
                                    if (ld.length() == 0) continue;
                                    double[] acc = ledgerByDay.get(ld);
                                    if (acc == null) { acc = new double[]{0.0, 0.0}; ledgerByDay.put(ld, acc); }
                                    acc[0] += lo.optDouble("usd", 0.0);
                                    acc[1] += lo.optDouble("points", 0.0);
                                }
                            } else {
                                double pUsd = prev.optDouble("deltaUsd", 0.0);
                                double pPts = prev.optDouble("deltaPoints", 0.0);
                                String pDay = prev.optString("deltaDay", prevCkDay);
                                if ((pUsd > 0.0001 || pPts > 0.0001) && pDay.length() > 0) {
                                    ledgerByDay.put(pDay, new double[]{pUsd, pPts});
                                }
                            }
                            JSONArray nuLedger = nu.optJSONArray("deltaLedger");
                            if (nuLedger != null && nuLedger.length() > 0) {
                                for (int li = 0; li < nuLedger.length(); li++) {
                                    JSONObject lo = nuLedger.optJSONObject(li);
                                    if (lo == null) continue;
                                    String ld = lo.optString("day", today);
                                    double[] acc = ledgerByDay.get(ld);
                                    if (acc == null) { acc = new double[]{0.0, 0.0}; ledgerByDay.put(ld, acc); }
                                    acc[0] += lo.optDouble("usd", 0.0);
                                    acc[1] += lo.optDouble("points", 0.0);
                                }
                            } else {
                                double nUsd = nu.optDouble("deltaUsd", 0.0);
                                double nPts = nu.optDouble("deltaPoints", 0.0);
                                String nDay = nu.optString("deltaDay", today);
                                if ((nUsd > 0.0001 || nPts > 0.0001) && nDay.length() > 0) {
                                    double[] acc = ledgerByDay.get(nDay);
                                    if (acc == null) { acc = new double[]{0.0, 0.0}; ledgerByDay.put(nDay, acc); }
                                    acc[0] += nUsd;
                                    acc[1] += nPts;
                                }
                            }
                            if (!ledgerByDay.isEmpty()) {
                                JSONArray mergedLedger = new JSONArray();
                                String latestDay = "";
                                double totalLedgerUsd = 0.0;
                                double totalLedgerPts = 0.0;
                                for (Map.Entry<String, double[]> le : ledgerByDay.entrySet()) {
                                    JSONObject item = new JSONObject();
                                    item.put("day", le.getKey());
                                    if (le.getValue()[0] > 0.0001) { item.put("usd", le.getValue()[0]); totalLedgerUsd += le.getValue()[0]; }
                                    if (le.getValue()[1] > 0.0001) { item.put("points", le.getValue()[1]); totalLedgerPts += le.getValue()[1]; }
                                    mergedLedger.put(item);
                                    if (latestDay.length() == 0 || le.getKey().compareTo(latestDay) >= 0) {
                                        latestDay = le.getKey();
                                    }
                                }
                                prev.put("deltaLedger", mergedLedger);
                                if (totalLedgerUsd > 0.0001) prev.put("deltaUsd", totalLedgerUsd);
                                if (totalLedgerPts > 0.0001) prev.put("deltaPoints", totalLedgerPts);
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
                            upMap.put(uk, prev);
                        }
                    }
                    JSONArray dedupUps = new JSONArray();
                    for (JSONObject uObj : upMap.values()) { if (uObj != null) dedupUps.put(uObj); }
                    nativePrefs(ctx).edit().putString(KEY_BG_UPDATES, dedupUps.toString()).apply();
                }

                if (interrupted || Thread.currentThread().isInterrupted()) {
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
                        if (metaMutated) {
                            try {
                                ed.putString(KEY_BG_META, encryptPrefValue(ctx, stArr.toString()));
                                ed.putLong(KEY_BG_META_VER, curVer + 1L);
                            } catch (Exception ignoredEnc1) {}
                        }
                        if (stArr.length() > 0) {
                            try {
                                ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, wSnap.toString()));
                            } catch (Exception ignoredEnc2) {}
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
                                        patchedAny = true;
                                    }
                                }
                            }
                            if (patchedAny) {
                                try {
                                    ed.putString(KEY_BG_META, encryptPrefValue(ctx, freshArr.toString()));
                                    ed.putLong(KEY_BG_META_VER, curVer + 1L);
                                } catch (Exception ignoredEnc3) {}
                                /* v4.0.27 B9：版本冲突合并后基于最新元数据重算小组件快照，保留前台编辑且立即反映新余额 */
                                try {
                                    JSONObject recomputedSnap = buildWidgetSnapshotFromMeta(freshArr, prevSnap, today, totalDeltaUsd);
                                    if (freshArr.length() > 0) ed.putString(KEY_WIDGET_SNAP, encryptPrefValue(ctx, recomputedSnap.toString()));
                                } catch (Exception ignoredSnap) {}
                            }
                        } catch (Exception ignored) {}
                    }
                    if (doCheckin) {
                        ed.putString(KEY_LAST_DAILY_RUN_DAY, today);
                    }
                    ed.apply();
                }
                requestWidgetRefreshUI(ctx);

                boolean effNotify = notifyUser && cfg.optBoolean("notify", true);
                if (effNotify) {
                    if (doCheckin) {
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

                summary.put("ok", true);
                summary.put("refOk", refOk);
                summary.put("okCk", okCk);
                summary.put("alreadyCk", alreadyCk);
                summary.put("manualCk", manualCk);
            summary.put("retryableCk", retryableCk);
                summary.put("expired", expiredN);
                summary.put("lowBal", lowBalN);
                summary.put("deltaUsd", totalDeltaUsd);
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
                sp.edit().putString(KEY_BG_UPDATES, remain.toString()).apply();
            } catch (Exception e) {
                sp.edit().putString(KEY_BG_UPDATES, "[]").apply();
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
                sp.edit().putString(KEY_BG_UPDATES, remain.toString()).apply();
            } catch (Exception ignored) {}
        }
    }

    public static String consumeBgUpdatesJson(Context ctx) {
        synchronized (UPDATES_LOCK) {
            SharedPreferences sp = nativePrefs(ctx);
            String raw = sp.getString(KEY_BG_UPDATES, "[]");
            if (!"[]".equals(raw)) {
                sp.edit().putString(KEY_BG_UPDATES, "[]").apply();
            }
            return raw;
        }
    }
}
