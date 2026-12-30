package com.adcc.relaypreview;

import android.app.Activity;
import java.util.concurrent.Executors;
import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.database.Cursor;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.net.http.SslError;
import android.webkit.ConsoleMessage;
import android.Manifest;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.HorizontalScrollView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.lang.ref.WeakReference;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.regex.Pattern;


public class MainActivity extends Activity {

    private static final int BG_LIGHT = Color.parseColor("#f5f5f7");
    private static final int BG_DARK = Color.parseColor("#080A0F"); /* 与 Web 深色 --bg 对齐，登录回跳 surface 未画时不读作纯黑屏 */

    private static final int REQ_WEB = 4101;
    private static final int REQ_PICK_BACKUP = 4102;
    private static final int REQ_CREATE_BACKUP = 4103;
    private static final int REQ_FILE_CHOOSER = 4104;
    private static final int REQ_AUTH_CRED = 4105;
    private static final int REQ_NOTIF_PERM = 4106;
    private static final int REQ_INSTALL_UNKNOWN_APP = 4107;
    private static final int REQ_PICK_WS_DIR = 4108;
    private static final int REQ_PICK_WS_ZIP = 4109;
    private static final int REQ_EXPORT_WS_ZIP = 4110;
    private static final int REQ_PICK_CHAT_FILES = 4111;
    private static final int REQ_PICK_CHAT_IMAGES = 4112;
    private static final int REQ_STORAGE_PERM = 4113;
    private static final int REQ_SPEECH_INPUT = 4114;
    private static final int REQ_PICK_WS_ARCHIVE = 4115;
    private String pendingSpeechCb = null;
    private String pendingPickWsArchiveCb = null;
    private TextToSpeech chatTts = null;
    private volatile boolean chatTtsReady = false;
    private volatile String pendingTtsText = null;
    private final java.util.concurrent.ConcurrentLinkedQueue<Runnable[]> pendingStorageQueue = new java.util.concurrent.ConcurrentLinkedQueue<Runnable[]>();
    private final AtomicBoolean storagePermRequesting = new AtomicBoolean(false);
    private String pendingPickWsDirCb = null;
    private String pendingPickWsZipCb = null;
    private String pendingExportWsZipCb = null;
    private String pendingExportWsId = null;
    private String pendingExportWsName = null;
    private String pendingPickChatFilesCb = null;
    private String pendingPickChatFilesWsId = null;
    private String pendingPickChatImagesCb = null;
    private static final long MAX_APK_BYTES = 64L * 1024L * 1024L;
    private final AtomicBoolean apkDlCancelled = new AtomicBoolean(false);
    private final AtomicInteger apkDlSeq = new AtomicInteger(0);
    private volatile String pendingInstallCb = null;
    private volatile boolean installGrantPendingRevoke = false;
    private volatile int pendingInstallSeq = -1;
    private static volatile long lastMainRenderRecreateAt = 0L;

    private WebView webView;
    private android.net.ConnectivityManager.NetworkCallback webNetCallback = null;
    private String pendingPickBackupCb = null;
    private String pendingCreateBackupCb = null;
    private String pendingCreateBackupContent = null;
    private String pendingCreateBackupName = null;
    private int pendingCreateVaultCount = 0;
    private int pendingCreateCookieCount = 0;
    private boolean pendingCreateEncrypted = false;
    private static final int MAX_HTTP_BODY_BYTES = 4 * 1024 * 1024;
    private static final long DNS_FAIL_TTL_MS = 3000L;
    private final ConcurrentHashMap<String, Long> dnsFailHosts = new ConcurrentHashMap<String, Long>();
    private volatile String lastKnownNetSig = "";
    private ValueCallback<Uri[]> pendingFileChooserCb = null;
    private String pendingBiometricCb = null;
    private final AtomicReference<String> pendingShortcutAction = new AtomicReference<String>(null);
    private final AtomicReference<String> pendingExternalShareUrl = new AtomicReference<String>(null);
    private volatile boolean mainPageLoaded = false;
    private CancellationSignal activeBioCancel = null;
    private volatile long lastNativeBioAuthAt = 0L;
    // N-01: enabling Shell/root or phone control requires a recent native
    // biometric/device-credential authentication, independent of app-lock
    // mode. The pending action only runs after that prompt succeeds.
    private static final String NATIVE_POLICY_CB = "__native_policy__";
    private Runnable pendingSensitivePolicyAction = null;
    private String pendingSensitivePolicyKind = null;
    private static final Pattern VAULT_PW_KEY_RE = Pattern.compile("^pw:[A-Za-z0-9_\\-]+$");
    private final ConcurrentHashMap<String, JSONObject> stagedVaultImports = new ConcurrentHashMap<String, JSONObject>();
    private final ConcurrentHashMap<String, Long> stagedVaultTimes = new ConcurrentHashMap<String, Long>();

    private static String genNonce() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }
    /** v3.9.36: full-viewport host behind main webView so off-screen webAct
     *  WebViews get real layout dimensions, active visibilityState and working
     *  IntersectionObserver for Cloudflare Turnstile auto-verification. */
    private FrameLayout rootContainer = null;
    private FrameLayout offscreenHost = null;
    private View launchCover = null;
    private boolean launchCoverDismissed = false;
    private boolean currentDark = false;
    /** Callback id of the page-side openWeb promise awaiting LoginActivity. */
    private String pendingWebCb = null;
    private String pendingWebUrl = null;
    private String pendingWebMode = null;
    private String pendingWebAcctKey = null;
    /* 批一: 登录窗打开期间进程被杀时 pendingWebCb(内存) 随进程消失,
       onActivityResult 因 pendingWebCb==null 直接丢弃登录结果。
       打开前把上下文加密同步落盘, 结果回来先加密暂存再投递页面;
       页面回调真正消费后 ack 清除, 没消费(页面重建/回调已失)则由
       JS 启动/解锁后 peek 认领恢复, 30 分钟过期。 */
    private static final String PENDING_WEB_CTX_KEY = "__pending_web_ctx_v1";
    private static final String PENDING_WEB_RES_KEY = "__pending_web_res_v1";
    private void persistPendingWebCtx() {
        try {
            JSONObject o = new JSONObject();
            o.put("cb", pendingWebCb == null ? "" : pendingWebCb);
            o.put("url", pendingWebUrl == null ? "" : pendingWebUrl);
            o.put("mode", pendingWebMode == null ? "" : pendingWebMode);
            o.put("acctKey", pendingWebAcctKey == null ? "" : pendingWebAcctKey);
            o.put("at", System.currentTimeMillis());
            MirrorNativeKit.storePutSync(this, PENDING_WEB_CTX_KEY, o.toString());
        } catch (Exception ignored) {}
    }
    private JSONObject loadPendingWebCtx() {
        try {
            String raw = MirrorNativeKit.storeGet(this, PENDING_WEB_CTX_KEY);
            if (raw == null || raw.length() == 0) return null;
            JSONObject o = new JSONObject(raw);
            if (System.currentTimeMillis() - o.optLong("at", 0L) > 30L * 60L * 1000L) return null;
            return o;
        } catch (Exception e) { return null; }
    }
    private void clearPendingWebStash() {
        MirrorNativeKit.storeDelSync(this, PENDING_WEB_CTX_KEY);
        MirrorNativeKit.storeDelSync(this, PENDING_WEB_RES_KEY);
    }
    /* 批二·选文件杀进程：系统选择器打开期间进程被杀, pending*Cb 内存
       字段消失, onActivityResult 直接丢弃所选文件。启动选择器前把
       上下文加密同步落盘(storePutSync), 结果回来若字段为空则从暂存
       恢复继续处理; 恢复路径的结果再暂存, JS 启动/解锁后
       claimPendingPicker 认领(原回调注册表已随页面重建消失, 按 kind
       路由)。30 分钟过期; 创建备份内容 >4MB 不暂存(恢复时如实报
       已取消, 不写半截文件)。 */
    private static final String PENDING_PICKER_CTX_KEY = "__pending_picker_ctx_v1";
    private static final String PENDING_PICKER_RES_KEY = "__pending_picker_res_v1";
    private volatile String recoveredPickerCb = null;
    private volatile String recoveredPickerKind = null;
    private String pickerKindOf(int req) {
        switch (req) {
            case REQ_PICK_BACKUP: return "pickBackup";
            case REQ_CREATE_BACKUP: return "createBackup";
            case REQ_PICK_WS_ARCHIVE: return "wsArchive";
            case REQ_PICK_WS_DIR: return "wsDir";
            case REQ_PICK_WS_ZIP: return "wsZip";
            case REQ_EXPORT_WS_ZIP: return "exportWsZip";
            case REQ_PICK_CHAT_FILES: return "chatFiles";
            case REQ_PICK_CHAT_IMAGES: return "chatImages";
            case REQ_FILE_CHOOSER: return "fileChooser";
            default: return "";
        }
    }
    private void persistPendingPicker(int req) {
        try {
            JSONObject o = new JSONObject();
            o.put("req", req);
            o.put("kind", pickerKindOf(req));
            o.put("at", System.currentTimeMillis());
            o.put("cbArchive", pendingPickWsArchiveCb == null ? "" : pendingPickWsArchiveCb);
            o.put("cbDir", pendingPickWsDirCb == null ? "" : pendingPickWsDirCb);
            o.put("cbZip", pendingPickWsZipCb == null ? "" : pendingPickWsZipCb);
            o.put("cbExport", pendingExportWsZipCb == null ? "" : pendingExportWsZipCb);
            o.put("exportWsId", pendingExportWsId == null ? "" : pendingExportWsId);
            o.put("exportName", pendingExportWsName == null ? "" : pendingExportWsName);
            o.put("cbFiles", pendingPickChatFilesCb == null ? "" : pendingPickChatFilesCb);
            o.put("filesWsId", pendingPickChatFilesWsId == null ? "" : pendingPickChatFilesWsId);
            o.put("cbImages", pendingPickChatImagesCb == null ? "" : pendingPickChatImagesCb);
            o.put("cbPickBackup", pendingPickBackupCb == null ? "" : pendingPickBackupCb);
            o.put("cbCreateBackup", pendingCreateBackupCb == null ? "" : pendingCreateBackupCb);
            o.put("createName", pendingCreateBackupName == null ? "" : pendingCreateBackupName);
            o.put("createVc", pendingCreateVaultCount);
            o.put("createCc", pendingCreateCookieCount);
            o.put("createEnc", pendingCreateEncrypted);
            if (pendingCreateBackupContent != null && pendingCreateBackupContent.length() <= 4 * 1024 * 1024) {
                o.put("createContent", pendingCreateBackupContent);
            }
            MirrorNativeKit.storePutSync(this, PENDING_PICKER_CTX_KEY, o.toString());
        } catch (Exception ignored) {}
    }
    private void restorePendingPicker(int req) {
        try {
            String raw = MirrorNativeKit.storeGet(this, PENDING_PICKER_CTX_KEY);
            if (raw == null || raw.length() == 0) return;
            JSONObject o = new JSONObject(raw);
            if (o.optInt("req", -1) != req) return;
            if (System.currentTimeMillis() - o.optLong("at", 0L) > 30L * 60L * 1000L) {
                MirrorNativeKit.storeDelSync(this, PENDING_PICKER_CTX_KEY);
                return;
            }
            boolean restored = false;
            if (pendingPickWsArchiveCb == null && o.optString("cbArchive", "").length() > 0) { pendingPickWsArchiveCb = o.optString("cbArchive"); restored = true; }
            if (pendingPickWsDirCb == null && o.optString("cbDir", "").length() > 0) { pendingPickWsDirCb = o.optString("cbDir"); restored = true; }
            if (pendingPickWsZipCb == null && o.optString("cbZip", "").length() > 0) { pendingPickWsZipCb = o.optString("cbZip"); restored = true; }
            if (pendingExportWsZipCb == null && o.optString("cbExport", "").length() > 0) {
                pendingExportWsZipCb = o.optString("cbExport");
                pendingExportWsId = o.optString("exportWsId", "");
                pendingExportWsName = o.optString("exportName", "");
                restored = true;
            }
            if (pendingPickChatFilesCb == null && o.optString("cbFiles", "").length() > 0) {
                pendingPickChatFilesCb = o.optString("cbFiles");
                pendingPickChatFilesWsId = o.optString("filesWsId", "");
                restored = true;
            }
            if (pendingPickChatImagesCb == null && o.optString("cbImages", "").length() > 0) { pendingPickChatImagesCb = o.optString("cbImages"); restored = true; }
            if (pendingPickBackupCb == null && o.optString("cbPickBackup", "").length() > 0) { pendingPickBackupCb = o.optString("cbPickBackup"); restored = true; }
            if (pendingCreateBackupCb == null && o.optString("cbCreateBackup", "").length() > 0) {
                pendingCreateBackupCb = o.optString("cbCreateBackup");
                pendingCreateBackupName = o.optString("createName", "");
                pendingCreateVaultCount = o.optInt("createVc", 0);
                pendingCreateCookieCount = o.optInt("createCc", 0);
                pendingCreateEncrypted = o.optBoolean("createEnc", false);
                String cc = o.optString("createContent", "");
                pendingCreateBackupContent = cc.length() > 0 ? cc : null;
                restored = true;
            }
            if (req == REQ_FILE_CHOOSER && pendingFileChooserCb == null) restored = true;
            if (restored) {
                recoveredPickerKind = pickerKindOf(req);
                recoveredPickerCb = pendingPickWsArchiveCb != null ? pendingPickWsArchiveCb
                        : pendingPickWsDirCb != null ? pendingPickWsDirCb
                        : pendingPickWsZipCb != null ? pendingPickWsZipCb
                        : pendingExportWsZipCb != null ? pendingExportWsZipCb
                        : pendingPickChatFilesCb != null ? pendingPickChatFilesCb
                        : pendingPickChatImagesCb != null ? pendingPickChatImagesCb
                        : pendingPickBackupCb != null ? pendingPickBackupCb
                        : pendingCreateBackupCb != null ? pendingCreateBackupCb : "";
            }
            MirrorNativeKit.storeDelSync(this, PENDING_PICKER_CTX_KEY);
        } catch (Exception ignored) {}
    }
    private MuseBridge museBridge = null;
    /** Default UA of this app's WebViews, captured in onCreate. Native bridge
     *  requests carry it so a station session sees the same client fingerprint
     *  that created it in the login window (some backends bind the session to
     *  the user agent — v2.2.2 session-consistency fix). */
    private volatile String webUa = null;
    private static final String ACCT_COOKIE_PREFS = "relay_acct_cookies";
    /**
     * Per-origin account-session generation (R-08/R-09/R-10). Bumped whenever
     * the live CookieManager session for an origin is switched, blanked,
     * cleared or imported. Queued/in-flight off-screen work and sessionFetch
     * capture the generation at enqueue/call time and refuse to execute or
     * deliver results once it changes, so work started under account A can
     * never run or report under account B.
     */
    private static final ConcurrentHashMap<String, AtomicLong> ORIGIN_SESSION_GEN =
            new ConcurrentHashMap<String, AtomicLong>();
    /* 批二·logout 迟到注销：sessionEpoch 在每次会话身份变化时递增
       （清 cookie/切换/导入 + 登录成功）。webLs 写/清操作入队时钉住
       epoch，开跑前复核：logout 的 __clearAll 若排在重新登录之后才
       轮到，epoch 已变，直接跳过，绝不把新登录的 localStorage 清掉；
       旧令牌对写回同理不覆盖新会话。 */
    private static final ConcurrentHashMap<String, AtomicLong> SESSION_EPOCH =
            new ConcurrentHashMap<String, AtomicLong>();
    static long sessionEpochOf(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return -1L;
        AtomicLong e = SESSION_EPOCH.get(norm);
        return e == null ? 0L : e.get();
    }
    static long bumpSessionEpoch(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return -1L;
        AtomicLong e = SESSION_EPOCH.get(norm);
        if (e == null) {
            AtomicLong fresh = new AtomicLong(0L);
            e = SESSION_EPOCH.putIfAbsent(norm, fresh);
            if (e == null) e = fresh;
        }
        return e.incrementAndGet();
    }
    private static volatile WeakReference<MainActivity> activeMainRef = null;
    private static volatile boolean mainResumed = false;

    static boolean isMainResumed() { return mainResumed; }

    static long originSessionGeneration(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return -1L;
        AtomicLong gen = ORIGIN_SESSION_GEN.get(norm);
        return gen == null ? 0L : gen.get();
    }

    private static long bumpOriginSessionGeneration(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return -1L;
        AtomicLong gen = ORIGIN_SESSION_GEN.get(norm);
        if (gen == null) {
            AtomicLong fresh = new AtomicLong(0L);
            gen = ORIGIN_SESSION_GEN.putIfAbsent(norm, fresh);
            if (gen == null) gen = fresh;
        }
        long next = gen.incrementAndGet();
        bumpSessionEpoch(norm);
        WeakReference<MainActivity> ref = activeMainRef;
        MainActivity act = ref == null ? null : ref.get();
        if (act != null) act.invalidateAllOffscreenOrigin(norm);
        return next;
    }

    private static String acctCookieKey(String origin, String acctKey) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        return "ck|" + (norm.length() > 0 ? norm : origin) + "|" + acctKey;
    }

    private static String activeOriginAcctKey(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        return "act|" + (norm.length() > 0 ? norm : origin);
    }

    private static void parseCookieStringIntoMap(String cookieStr, Map<String, String> out) {
        if (cookieStr == null || cookieStr.length() == 0) return;
        String[] parts = cookieStr.split(";");
        for (String p : parts) {
            int eq = p.indexOf('=');
            if (eq <= 0) continue;
            String k = p.substring(0, eq).trim();
            String v = p.substring(eq + 1).trim();
            if (k.length() > 0) out.put(k, v);
        }
    }

    // J-30: cookie attribute table cka|<origin>|<acctKey> (encrypted JSON):
    // name -> {path,domain,samesite,httponly,secure,expiresAt,session,attrsKnown}
    // Sources: Set-Cookie parsing (mergeAcctSetCookies / bg persist / import)
    // carries real attributes; live snapshots (CookieManager exposes no
    // attributes) preserve known entries and mark unknown ones attrsKnown=false.
    static JSONObject parseSetCookieAttrs(String sc) {
        JSONObject at = new JSONObject();
        try {
            at.put("path", "/"); at.put("domain", ""); at.put("samesite", "");
            at.put("httponly", false); at.put("secure", false);
            at.put("expiresAt", 0L); at.put("session", true); at.put("attrsKnown", true);
            String[] attrs = sc.split(";");
            for (int i = 1; i < attrs.length; i++) {
                String attr = attrs[i].trim();
                int eq = attr.indexOf('=');
                String ak = (eq > 0 ? attr.substring(0, eq) : attr).trim().toLowerCase(Locale.US);
                String av = eq > 0 ? attr.substring(eq + 1).trim() : "";
                if ("path".equals(ak) && av.startsWith("/")) at.put("path", av);
                else if ("domain".equals(ak)) at.put("domain", av.toLowerCase(Locale.US));
                else if ("samesite".equals(ak)) at.put("samesite", av);
                else if ("httponly".equals(ak)) at.put("httponly", true);
                else if ("secure".equals(ak)) at.put("secure", true);
                else if ("max-age".equals(ak)) {
                    try {
                        long ma = Long.parseLong(av);
                        at.put("session", false);
                        at.put("expiresAt", ma > 0L ? System.currentTimeMillis() + ma * 1000L : 0L);
                    } catch (Exception ignored) {}
                } else if ("expires".equals(ak)) {
                    String[] fmts = new String[]{"EEE, dd MMM yyyy HH:mm:ss zzz",
                            "EEE, dd-MMM-yyyy HH:mm:ss zzz", "EEE, dd MMM yy HH:mm:ss zzz"};
                    for (String fmt : fmts) {
                        try {
                            SimpleDateFormat sdf = new SimpleDateFormat(fmt, Locale.US);
                            sdf.setTimeZone(TimeZone.getTimeZone("GMT"));
                            sdf.setLenient(false);
                            java.text.ParsePosition pp = new java.text.ParsePosition(0);
                            Date d = sdf.parse(av, pp);
                            if (d != null && pp.getIndex() == av.length()) {
                                at.put("session", false);
                                at.put("expiresAt", d.getTime());
                                break;
                            }
                        } catch (Exception ignored) {}
                    }
                }
            }
        } catch (Exception ignored) {}
        return at;
    }

    static JSONObject loadCookieAttrs(Context ctx, SharedPreferences sp, String origin, String acctKey) {
        try {
            String key = "cka|" + origin + "|" + acctKey;
            String raw = MirrorNativeKit.decryptAndMigratePref(ctx, sp, key, sp.getString(key, null));
            if (raw != null && raw.length() > 2) return new JSONObject(raw);
        } catch (Exception ignored) {}
        return new JSONObject();
    }

    /** Restore attribute string for one cookie; null = expired, delete.
     *  Session cookies get a bounded 7-day Max-Age (kill-process relief:
     *  the vault snapshot already persists the value, J-45 no-Max-Age
     *  only made CM drop it on every kill); legacy unknown-attr cookies
     *  keep the historical 30-day restore for compatibility. */
    static String cookieRestoreAttrs(JSONObject attr, String fallbackPath, boolean isHttps) {
        long nowMs = System.currentTimeMillis();
        if (attr == null || !attr.optBoolean("attrsKnown", false)) {
            String ckPath = fallbackPath == null || !fallbackPath.startsWith("/") ? "/" : fallbackPath;
            return "; Path=" + ckPath + "; Max-Age=2592000" + (isHttps ? "; Secure" : "");
        }
        long maxAgeSec = ResidualFixLogic.sessionRestoreMaxAgeSec(attr, nowMs);
        if (maxAgeSec < 0L) return null;
        StringBuilder sb = new StringBuilder();
        String ckPath = attr.optString("path", "/");
        if (!ckPath.startsWith("/")) ckPath = "/";
        sb.append("; Path=").append(ckPath);
        String dom = attr.optString("domain", "");
        if (dom.length() > 0 && !dom.contains("\r") && !dom.contains("\n")) {
            sb.append("; Domain=").append(dom);
        }
        if (maxAgeSec > 0L) {
            sb.append("; Max-Age=").append(maxAgeSec);
        }
        if (attr.optBoolean("secure", false) || isHttps) sb.append("; Secure");
        if (attr.optBoolean("httponly", false)) sb.append("; HttpOnly");
        String ss = attr.optString("samesite", "");
        if ("Strict".equalsIgnoreCase(ss) || "Lax".equalsIgnoreCase(ss) || "None".equalsIgnoreCase(ss)) {
            sb.append("; SameSite=").append(ss);
        }
        return sb.toString();
    }

    /** @return true=快照已写入且 commit 成功; false=未保存（参数无效/
        代际变化/他人活跃/无 cookie 可存/commit 失败），调用方不得假报成功。 */
    static boolean saveOriginCookieSnapshot(Context ctx, String origin, String acctKey) {
        return saveOriginCookieSnapshotChecked(ctx, origin, acctKey, -1L);
    }

    /**
     * Snapshot live cookies into acctKey's slot. Refuses when a different
     * account is currently active for the origin (the live cookies belong to
     * that account, not acctKey) or when expectedGen no longer matches the
     * origin session generation (R-10 async snapshot race).
     */
    static boolean saveOriginCookieSnapshotChecked(Context ctx, String origin, String acctKey,
                                                long expectedGen) {
        if (ctx == null || origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(acctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        if (expectedGen >= 0L && originSessionGeneration(normOrigin) != expectedGen) return false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            if (expectedGen >= 0L && originSessionGeneration(normOrigin) != expectedGen) return false;
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.flush();
                LinkedHashMap<String, String> map = new LinkedHashMap<String, String>();
                LinkedHashMap<String, String> pathMap = new LinkedHashMap<String, String>();
                String[] paths = new String[]{"", "/", "/api", "/api/user", "/api/user/auth", "/api/user/auth/refresh", "/api/v1", "/api/auth", "/api/auth/session", "/api/auth/refresh", "/api/admin", "/v2", "/user", "/admin", "/admin/user-info", "/console", "/panel", "/keys", "/tokens", "/auth", "/auth/status", "/auth/refresh", "/oauth", "/oauth2", "/dashboard", "/checkin", "/sub2", "/studio", "/account"};
                for (String p : paths) {
                    LinkedHashMap<String, String> sub = new LinkedHashMap<String, String>();
                    parseCookieStringIntoMap(cm.getCookie(normOrigin + p), sub);
                    String effPath = (p.length() == 0) ? "/" : p;
                    for (Map.Entry<String, String> se : sub.entrySet()) {
                        String ck = se.getKey();
                        if (!map.containsKey(ck)) pathMap.put(ck, effPath);
                        map.put(ck, se.getValue());
                    }
                }
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String curActive = sp.getString(activeOriginAcctKey(normOrigin), null);
                if (curActive != null && curActive.length() > 0 && !curActive.equals(acctKey)) {
                    return false;
                }
                if (map.isEmpty()) {
                    // Never overwrite an existing non-empty cookie snapshot with "{}"
                    // (e.g. after cold restart cleared session cookies); explicit clears use clearAcctCookieSnapshot.
                    // Still record act when nobody owns the origin, so CM fallback
                    // isolation has an owner after a token-only manual login.
                    if (curActive == null || curActive.length() == 0) {
                        sp.edit().putString(activeOriginAcctKey(normOrigin), acctKey).commit();
                    }
                    return false;
                }
                JSONObject obj = new JSONObject();
                for (Map.Entry<String, String> ent : map.entrySet()) {
                    obj.put(ent.getKey(), ent.getValue());
                }
                JSONObject pObj = new JSONObject();
                for (Map.Entry<String, String> pe : pathMap.entrySet()) {
                    if (!"/".equals(pe.getValue())) pObj.put(pe.getKey(), pe.getValue());
                }
                // J-30: preserve known attrs; unknown live cookies marked.
                JSONObject attrs = loadCookieAttrs(ctx, sp, normOrigin, acctKey);
                JSONObject newAttrs = new JSONObject();
                for (String cname : map.keySet()) {
                    JSONObject prevAt = attrs.optJSONObject(cname);
                    if (prevAt != null && prevAt.optBoolean("attrsKnown", false)) {
                        newAttrs.put(cname, prevAt);
                    } else {
                        JSONObject at = new JSONObject();
                        at.put("path", pathMap.containsKey(cname) ? pathMap.get(cname) : "/");
                        at.put("attrsKnown", false);
                        at.put("session", true);
                        newAttrs.put(cname, at);
                    }
                }
                SharedPreferences.Editor edSave = sp.edit()
                        .remove("ckblank|" + normOrigin + "|" + acctKey)
                        .putString(acctCookieKey(normOrigin, acctKey), MirrorNativeKit.encryptPrefValue(ctx, obj.toString()))
                        .putString("cka|" + normOrigin + "|" + acctKey, MirrorNativeKit.encryptPrefValue(ctx, newAttrs.toString()))
                        .putString(activeOriginAcctKey(normOrigin), acctKey);
                if (pObj.length() > 0) edSave.putString("ckp|" + normOrigin + "|" + acctKey, pObj.toString());
                else edSave.remove("ckp|" + normOrigin + "|" + acctKey);
                return edSave.commit();
            } catch (Exception ignored) {}
        }
        return false;
    }

    /* v4.0.87: OAuth login-domain cookie snapshots (github/linux.do/google).
     * Stored per station-account in the same encrypted relay_acct_cookies
     * vault as station sessions, so a WebView storage wipe no longer drops
     * the GitHub login and forces a password page on silent re-login.
     * Save only overwrites with non-empty live cookies; restore only fills
     * in when the domain's session cookie is missing live. */
    private static final String[] OAUTH_COOKIE_ORIGINS = new String[]{
            "https://github.com", "https://connect.linux.do",
            "https://linux.do", "https://accounts.google.com"};
    private static final String[][] OAUTH_SESSION_COOKIES = new String[][]{
            new String[]{"user_session", "__Host-user_session_same_site"},
            new String[]{"connect.sid", "session", "_session", "sid", "token", "auth", "_t", "_forum_session"},
            new String[]{"_t", "_forum_session"},
            new String[]{"SID", "__Secure-1PSID", "__Secure-3PSID"}};

    /* Snapshot TTL: 30 days from the last *changed* core session. Cookie
     * expiry is not exposed by CookieManager.getCookie(), so the stored
     * __jz_oauth_exp (= ts + TTL, or an earlier stored expiry) is the cap;
     * re-saving/restoring an unchanged core never extends ts/exp. */
    private static final long OAUTH_SNAP_TTL_MS = 30L * 24L * 3600L * 1000L;

    private static String[] oauthSessNamesFor(String origin) {
        for (int i = 0; i < OAUTH_COOKIE_ORIGINS.length; i++) {
            if (OAUTH_COOKIE_ORIGINS[i].equals(origin)) return OAUTH_SESSION_COOKIES[i];
        }
        return new String[0];
    }

    private static String oauthProviderOf(String origin) {
        if ("https://github.com".equals(origin)) return "github";
        if ("https://accounts.google.com".equals(origin)) return "google";
        return "linuxdo";
    }

    /** Full session: GitHub needs BOTH core cookies; others any core cookie. */
    private static boolean hasOAuthLiveSession(String origin, Map<String, String> map, String[] sessNames) {
        if (map == null || map.isEmpty()) return false;
        if ("https://github.com".equals(origin)) {
            if ("no".equalsIgnoreCase(map.get("logged_in"))) return false;
            String us = map.get("user_session");
            String ss = map.get("__Host-user_session_same_site");
            return us != null && us.length() > 0 && ss != null && ss.length() > 0;
        }
        if (sessNames != null) {
            for (String sk : sessNames) {
                String sv = map.get(sk);
                if (sv != null && sv.length() > 0) return true;
            }
        }
        if ("https://connect.linux.do".equals(origin)) {
            for (Map.Entry<String, String> ent : map.entrySet()) {
                String k = ent.getKey() == null ? "" : ent.getKey().toLowerCase(Locale.US);
                String v = ent.getValue();
                if (k.length() == 0 || v == null || v.length() < 4) continue;
                if (k.startsWith("__cf") || k.startsWith("_cf") || k.equals("cf_clearance")
                        || k.startsWith("_ga") || k.startsWith("_gid") || k.startsWith("__jz_")
                        || k.equals("theme") || k.equals("lang") || k.equals("locale") || k.equals("timezone")) continue;
                if (k.contains("session") || k.contains("sess") || k.contains("auth")
                        || k.contains("token") || k.contains("sid") || k.equals("_t")
                        || k.startsWith("__secure-") || k.startsWith("__host-")) {
                    return true;
                }
            }
        }
        return false;
    }

    /** Savable session: a lone GitHub user_session (or same-site twin) is
     *  worth keeping as a partial snapshot instead of dropping it. */
    private static boolean hasOAuthSavableSession(String origin, Map<String, String> map, String[] sessNames) {
        if (map == null || map.isEmpty()) return false;
        if ("https://github.com".equals(origin)) {
            if ("no".equalsIgnoreCase(map.get("logged_in"))) return false;
            String us = map.get("user_session");
            String ss = map.get("__Host-user_session_same_site");
            return (us != null && us.length() > 0) || (ss != null && ss.length() > 0);
        }
        return hasOAuthLiveSession(origin, map, sessNames);
    }

    private static boolean isOAuthPartialSession(String origin, Map<String, String> map, String[] sessNames) {
        return hasOAuthSavableSession(origin, map, sessNames)
                && !hasOAuthLiveSession(origin, map, sessNames);
    }

    private static String oauthLiveIdentity(String origin, Map<String, String> map) {
        if (map == null) return "";
        if ("https://github.com".equals(origin)) {
            String u = map.get("dotcom_user");
            return u == null ? "" : u.trim();
        }
        return ""; // opaque-session origins expose no username cookie
    }

    /** Provider+identity key. GitHub: username when known. Linux.do/Google
     *  expose no username cookie, so identity is a fingerprint of the core
     *  session value(s) — different accounts get different slots and are
     *  never synced/restored into each other; rotation is handled via the
     *  owning account slot's previous identity (lineage) in save. */
    private static String oauthIdentityOf(String origin, Map<String, String> map) {
        if (map == null || map.isEmpty()) return "";
        String user = oauthLiveIdentity(origin, map);
        if (user.length() > 0) return oauthProviderOf(origin) + ":" + user.toLowerCase(Locale.US);
        StringBuilder sb = new StringBuilder();
        for (String sk : oauthSessNamesFor(origin)) {
            String sv = map.get(sk);
            if (sv != null && sv.length() > 0) sb.append(sk).append('=').append(sv).append(';');
        }
        if (sb.length() == 0 && ("https://connect.linux.do".equals(origin) || "https://linux.do".equals(origin))) {
            java.util.TreeMap<String, String> sorted = new java.util.TreeMap<String, String>(map);
            for (Map.Entry<String, String> ent : sorted.entrySet()) {
                String k = ent.getKey() == null ? "" : ent.getKey().toLowerCase(Locale.US);
                String v = ent.getValue();
                if (k.length() == 0 || v == null || v.length() < 4) continue;
                if (k.startsWith("__cf") || k.startsWith("_cf") || k.equals("cf_clearance")
                        || k.startsWith("_ga") || k.startsWith("_gid") || k.startsWith("__jz_")
                        || k.equals("theme") || k.equals("lang") || k.equals("locale") || k.equals("timezone")) continue;
                if (k.contains("session") || k.contains("sess") || k.contains("auth")
                        || k.contains("token") || k.contains("sid") || k.equals("_t")
                        || k.startsWith("__secure-") || k.startsWith("__host-")) {
                    sb.append(ent.getKey()).append('=').append(v).append(';');
                }
            }
        }
        if (sb.length() == 0) return "";
        try {
            byte[] dig = MessageDigest.getInstance("SHA-256")
                    .digest(sb.toString().getBytes("UTF-8"));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8 && i < dig.length; i++) {
                hex.append(String.format(Locale.US, "%02x", dig[i] & 0xff));
            }
            return oauthProviderOf(origin) + ":fp" + hex.toString();
        } catch (Exception e) {
            return oauthProviderOf(origin) + ":fp" + Integer.toHexString(sb.toString().hashCode());
        }
    }

    private static LinkedHashMap<String, String> oauthObjToMap(JSONObject obj) {
        LinkedHashMap<String, String> map = new LinkedHashMap<String, String>();
        if (obj == null) return map;
        Iterator<String> it = obj.keys();
        while (it.hasNext()) {
            String k = it.next();
            if (k != null) map.put(k, obj.optString(k, ""));
        }
        return map;
    }

    private static String oauthIdentityOfObj(String origin, JSONObject obj) {
        if (obj == null) return "";
        String stored = obj.optString("__jz_oauth_identity", "").trim();
        if (stored.length() > 0) return stored;
        return oauthIdentityOf(origin, oauthObjToMap(obj));
    }

    private static boolean oauthSnapExpired(JSONObject obj, long nowMs) {
        if (obj == null) return true;
        long ts = obj.optLong("__jz_oauth_ts", 0L);
        if (ts <= 0L) return true; // legacy snapshot with no timestamp: unprovable age
        long exp = obj.optLong("__jz_oauth_exp", 0L);
        if (exp <= 0L) exp = ts + OAUTH_SNAP_TTL_MS;
        return nowMs >= Math.min(exp, ts + OAUTH_SNAP_TTL_MS);
    }

    private static long oauthSnapExpiry(JSONObject obj) {
        long ts = obj == null ? 0L : obj.optLong("__jz_oauth_ts", 0L);
        long exp = obj == null ? 0L : obj.optLong("__jz_oauth_exp", 0L);
        if (exp <= 0L) exp = ts + OAUTH_SNAP_TTL_MS;
        return Math.min(exp, ts + OAUTH_SNAP_TTL_MS);
    }

    private static JSONObject loadOAuthObj(Context ctx, SharedPreferences sp, String key) {
        try {
            String raw = MirrorNativeKit.decryptAndMigratePref(ctx, sp, key, sp.getString(key, null));
            if (raw == null || raw.length() <= 2) return null;
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    /** All OAuth snapshot keys for an origin, every slot form: per-account
     *  (__oauth__:<ak>), identity global (__oauth_global__:<id>), legacy
     *  global (__oauth_global__), orphan (__oauth__:__global__) and clear
     *  tombstones (__oauth_cleared__:<ak>). */
    private static final class OAuthStatusCacheEntry {
        final long atMs;
        final String json;
        OAuthStatusCacheEntry(long atMs, String json) { this.atMs = atMs; this.json = json; }
    }
    private static final java.util.concurrent.ConcurrentHashMap<String, OAuthStatusCacheEntry> OAUTH_STATUS_CACHE =
            new java.util.concurrent.ConcurrentHashMap<String, OAuthStatusCacheEntry>();
    private static final long OAUTH_STATUS_CACHE_TTL_MS = 20000L;

    static void invalidateOAuthStatusCache() {
        OAUTH_STATUS_CACHE.clear();
    }

    /** Filtered OAuth slot scan: only decrypts ownKey and global slots,
     *  avoiding O(N_accounts) Keystore AES-GCM decrypts on detail open/swipe. */
    private static LinkedHashMap<String, JSONObject> scanOAuthSlotsForAcct(
            Context ctx, SharedPreferences sp, String origin, String ownKey) {
        LinkedHashMap<String, JSONObject> out = new LinkedHashMap<String, JSONObject>();
        String prefix = "ck|" + origin + "|__oauth";
        Map<String, ?> all = sp.getAll();
        if (all == null) return out;
        for (String k : all.keySet()) {
            if (k == null || !k.startsWith(prefix)) continue;
            if (k.contains("|__oauth_cleared__:")) continue;
            if (!k.equals(ownKey) && !isOAuthGlobalSlotKey(k)) continue;
            JSONObject o = loadOAuthObj(ctx, sp, k);
            if (o != null) out.put(k, o);
        }
        return out;
    }

    private static LinkedHashMap<String, JSONObject> scanOAuthSlots(
            Context ctx, SharedPreferences sp, String origin) {
        LinkedHashMap<String, JSONObject> out = new LinkedHashMap<String, JSONObject>();
        String prefix = "ck|" + origin + "|__oauth";
        Map<String, ?> all = sp.getAll();
        if (all == null) return out;
        for (String k : all.keySet()) {
            if (k == null || !k.startsWith(prefix)) continue;
            JSONObject o = loadOAuthObj(ctx, sp, k);
            if (o != null) out.put(k, o);
        }
        return out;
    }

    private static String oauthGlobalIdentityKey(String origin, String identity) {
        String safe = identity == null ? "" : identity.replaceAll("[^A-Za-z0-9_.-]", "_");
        return acctCookieKey(origin, "__oauth_global__:" + safe);
    }

    /** True when two cookie maps share a core value and no core conflicts
     *  (same session seen partial vs full, or fingerprint vs username). */
    private static boolean oauthCoreOverlap(String origin, Map<String, String> a,
                                            Map<String, String> b) {
        boolean overlap = false;
        for (String sk : oauthSessNamesFor(origin)) {
            String av = a.get(sk);
            String bv = b.get(sk);
            if (av != null && av.length() > 0 && bv != null && bv.length() > 0) {
                if (!av.equals(bv)) return false;
                overlap = true;
            }
        }
        return overlap;
    }

    private static boolean isOAuthGlobalSlotKey(String key) {
        return key != null && (key.contains("|__oauth_global__")
                || key.endsWith("|__oauth__:__global__"));
    }

    /**
     * Merge live cookies over an existing snapshot instead of replacing the
     * whole slot: same-name cookies take the live value, auxiliary cookies
     * only in the old snapshot survive. If any core cookie changed, the old
     * core complement is dropped (never mix two session generations); a
     * partial live core that matches the old core keeps its complement.
     * ts/exp are preserved when the core is unchanged (no TTL renewal).
     */
    private static JSONObject mergeOAuthSnapshot(String origin, JSONObject existing,
                                                 Map<String, String> liveMap, String acctKey,
                                                 long nowMs, boolean shared, boolean multiUser) {
        JSONObject out = new JSONObject();
        String[] sessNames = oauthSessNamesFor(origin);
        long ts = nowMs;
        long exp = nowMs + OAUTH_SNAP_TTL_MS;
        try {
            if (existing != null && !oauthSnapExpired(existing, nowMs)) {
                LinkedHashMap<String, String> oldMap = oauthObjToMap(existing);
                boolean coreChanged = false;
                boolean coreOverlap = false;
                for (String sk : sessNames) {
                    String lv = liveMap.get(sk);
                    String ov = oldMap.get(sk);
                    if (lv != null && lv.length() > 0 && ov != null && ov.length() > 0) {
                        if (!lv.equals(ov)) coreChanged = true;
                        else coreOverlap = true;
                    }
                }
                // Unchanged core (a partial live core that agrees with the
                // stored core counts) must not renew the TTL.
                boolean coreSame = coreOverlap && !coreChanged;
                Iterator<String> it = existing.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    if (k == null || k.startsWith("__jz_")) continue;
                    boolean isCore = false;
                    for (String sk : sessNames) if (sk.equals(k)) { isCore = true; break; }
                    if (isCore && coreChanged) continue;
                    String v = existing.optString(k, "");
                    if (v.length() > 0) out.put(k, v);
                }
                // 仅在 partial 残缺核心时保留旧 ts 不续命；完整 live 核心活跃时滑动续期 30 天
                if (coreSame && !hasOAuthLiveSession(origin, liveMap, sessNames) && existing.optLong("__jz_oauth_ts", 0L) > 0L) {
                    ts = existing.optLong("__jz_oauth_ts", nowMs);
                    exp = oauthSnapExpiry(existing);
                }
            }
            for (Map.Entry<String, String> ent : liveMap.entrySet()) {
                if (ent.getKey() != null && !ent.getKey().startsWith("__jz_")
                        && ent.getValue() != null && ent.getValue().length() > 0) {
                    out.put(ent.getKey(), ent.getValue());
                }
            }
            LinkedHashMap<String, String> mergedMap = oauthObjToMap(out);
            out.put("__jz_oauth_acct", acctKey);
            out.put("__jz_oauth_ts", ts);
            out.put("__jz_oauth_exp", exp);
            String identity = oauthIdentityOf(origin, mergedMap);
            String user = oauthLiveIdentity(origin, mergedMap);
            // A username identity bound earlier beats a fingerprint derived
            // from a partial live map that lacks dotcom_user.
            if (existing != null && (identity.length() == 0 || identity.contains(":fp"))) {
                String prevId = oauthIdentityOfObj(origin, existing);
                if (prevId.length() > 0 && !prevId.contains(":fp")) {
                    identity = prevId;
                    if (user.length() == 0) {
                        user = existing.optString("__jz_oauth_user",
                                existing.optString("dotcom_user", ""));
                    }
                }
            }
            if (identity.length() > 0) out.put("__jz_oauth_identity", identity);
            if (user.length() > 0) out.put("__jz_oauth_user", user);
            out.put("__jz_oauth_partial", isOAuthPartialSession(origin, mergedMap, sessNames));
            if (shared) {
                out.put("__jz_oauth_shared", true);
                out.put("__jz_oauth_multi_user", multiUser);
            }
        } catch (Exception ignored) {}
        return out;
    }

    private void saveOAuthCookieSnapshotAsync(final Context ctx, final String acctKey) {
        final Context appC = ctx != null ? ctx.getApplicationContext() : getApplicationContext();
        // P1 代际校验：排队期间 OAuth origin 会话被切换/清理则放弃，
        // 防把切换后账号的 live cookie 写进旧账号槽。
        final long[] genAtCall = new long[OAUTH_COOKIE_ORIGINS.length];
        for (int gi = 0; gi < OAUTH_COOKIE_ORIGINS.length; gi++) {
            genAtCall[gi] = originSessionGeneration(OAUTH_COOKIE_ORIGINS[gi]);
        }
        final long capturedAt = System.currentTimeMillis();
        final Runnable task = new Runnable() {
            @Override public void run() {
                try { saveOAuthCookieSnapshotChecked(appC, acctKey, capturedAt, genAtCall); }
                catch (Throwable ignored) {}
            }
        };
        try {
            if (museBridge != null && !museBridge.wsIoPool.isShutdown()) {
                museBridge.wsIoPool.execute(task);
                return;
            }
        } catch (Throwable ignored) {}
        try {
            Thread t = new Thread(task, "oauth-snap");
            t.setDaemon(true);
            t.start();
        } catch (Throwable ignored) {}
    }

    static String getSavedGithubLoginUser(Context ctx, String acctKey) {
        try {
            CookieManager cm = CookieManager.getInstance();
            LinkedHashMap<String, String> live = new LinkedHashMap<String, String>();
            parseCookieStringIntoMap(cm.getCookie("https://github.com"), live);
            String liveU = oauthLiveIdentity("https://github.com", live);
            if (liveU.length() > 0) return liveU;
            if (ctx == null) return "";
            SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
            long nowMs = System.currentTimeMillis();
            LinkedHashMap<String, JSONObject> slots = scanOAuthSlots(ctx, sp, "https://github.com");
            String ownKey = (acctKey != null && acctKey.length() > 0)
                    ? acctCookieKey("https://github.com", "__oauth__:" + acctKey) : null;
            JSONObject own = ownKey == null ? null : slots.get(ownKey);
            if (own != null && !oauthSnapExpired(own, nowMs)) {
                String u = own.optString("__jz_oauth_user", own.optString("dotcom_user", "")).trim();
                if (u.length() > 0) return u;
            }
            // Shared pool only when it holds a single identity; never guess.
            String found = "";
            for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                if (!isOAuthGlobalSlotKey(ent.getKey())) continue;
                JSONObject o = ent.getValue();
                if (oauthSnapExpired(o, nowMs)) continue;
                if (o.optBoolean("__jz_oauth_multi_user", false)
                        && ent.getKey().endsWith("|__oauth_global__")) continue;
                String u = o.optString("__jz_oauth_user", o.optString("dotcom_user", "")).trim();
                if (u.length() == 0) continue;
                if (found.length() > 0 && !found.equalsIgnoreCase(u)) return "";
                found = u;
            }
            return found;
        } catch (Exception ignored) {}
        return "";
    }

    /** 调用时捕获 OAuth generation（异步快照必须在排队前捕获，
     *  worker 内捕获会把切换后账号的 cookie 写进旧账号槽）。 */
    static long[] captureOAuthGens() {
        long[] gens = new long[OAUTH_COOKIE_ORIGINS.length];
        for (int gi = 0; gi < OAUTH_COOKIE_ORIGINS.length; gi++) {
            gens[gi] = originSessionGeneration(OAUTH_COOKIE_ORIGINS[gi]);
        }
        return gens;
    }

    /** @return true=至少一个 OAuth origin 快照已写入且 commit 成功。 */
    static boolean saveOAuthCookieSnapshot(Context ctx, String acctKey) {
        return saveOAuthCookieSnapshotChecked(ctx, acctKey, System.currentTimeMillis(), captureOAuthGens());
    }

    /** J-49: generation-stamped save. A late write (captured before a
     *  session switch/clear, or older than the stored snapshot) is rejected
     *  per origin and again before commit. J-24: no acctKey = no shared
     *  slot at all (identity-less saves are dropped, never __global__). */
    static boolean saveOAuthCookieSnapshotChecked(Context ctx, String acctKey,
                                               long capturedAt, long[] genAtCapture) {
        if (ctx == null || !MirrorNativeKit.isValidAcctKey(acctKey)) return false;
        invalidateOAuthStatusCache();
        boolean globalOnly = false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                CookieManager cm = CookieManager.getInstance();
                cm.flush();
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                SharedPreferences.Editor ed = sp.edit();
                boolean changed = false;
                long nowMs = System.currentTimeMillis();
                String[] paths = new String[]{"", "/", "/login", "/login/oauth/authorize", "/session", "/oauth2/authorize", "/oauth2", "/u"};
                for (int i = 0; i < OAUTH_COOKIE_ORIGINS.length; i++) {
                    String origin = OAUTH_COOKIE_ORIGINS[i];
                    if (genAtCapture != null && i < genAtCapture.length
                            && originSessionGeneration(origin) != genAtCapture[i]) continue;
                    LinkedHashMap<String, String> map = new LinkedHashMap<String, String>();
                    for (String path : paths) parseCookieStringIntoMap(cm.getCookie(origin + path), map);
                    if ("https://github.com".equals(origin)) map.remove("_gh_sess");
                    if (!hasOAuthSavableSession(origin, map, OAUTH_SESSION_COOKIES[i])) continue;
                    String identity = oauthIdentityOf(origin, map);
                    String liveUser = oauthLiveIdentity(origin, map);
                    LinkedHashMap<String, JSONObject> slots = scanOAuthSlots(ctx, sp, origin);
                    String ownKey = acctCookieKey(origin, "__oauth__:" + acctKey);
                    JSONObject existing = slots.get(ownKey);
                    // J-49: stored snapshot newer than this capture = late
                    // write, reject for this origin.
                    if (existing != null && existing.optLong("__jz_oauth_ts", 0L) > capturedAt) continue;
                    if (existing != null && oauthSnapExpired(existing, nowMs)) {
                        ed.remove(ownKey); changed = true; existing = null;
                    }
                    // Never overwrite this account's slot with a proven
                    // different GitHub user, or an unverifiable new session
                    // (no dotcom_user and a different core than bound).
                    if (existing != null && "https://github.com".equals(origin)) {
                        String boundUser = existing.optString("__jz_oauth_user",
                                existing.optString("dotcom_user", ""));
                        if (boundUser.length() > 0 && liveUser.length() > 0
                                && !boundUser.equalsIgnoreCase(liveUser)) continue;
                        if (boundUser.length() > 0 && liveUser.length() == 0) {
                            String boundCore = existing.optString("user_session", "");
                            String liveCore = map.get("user_session");
                            if (boundCore.length() > 0 && liveCore != null
                                    && liveCore.length() > 0 && !boundCore.equals(liveCore)) continue;
                        }
                    }
                    String prevIdentity = existing == null ? "" : oauthIdentityOfObj(origin, existing);
                    // Partial live map without dotcom_user yields a fingerprint
                    // identity; adopt the username identity already bound to
                    // this same core session so slots do not split in two.
                    if (identity.contains(":fp")) {
                        for (JSONObject o : slots.values()) {
                            String oid = oauthIdentityOfObj(origin, o);
                            if (oid.length() > 0 && !oid.contains(":fp")
                                    && oauthCoreOverlap(origin, map, oauthObjToMap(o))) {
                                identity = oid;
                                break;
                            }
                        }
                    }
                    if (!globalOnly) {
                        JSONObject merged = mergeOAuthSnapshot(origin, existing, map, acctKey, nowMs, false, false);
                        merged.put("__jz_oauth_gen", originSessionGeneration(origin));
                        if (identity.length() > 0) merged.put("__jz_oauth_identity", identity);
                        ed.putString(ownKey, MirrorNativeKit.encryptPrefValue(ctx, merged.toString()));
                        // A real save supersedes an earlier explicit clear.
                        ed.remove(acctCookieKey(origin, "__oauth_cleared__:" + acctKey));
                        changed = true;
                    }
                    // Peer sync: same provider+identity only. The fixed
                    // prefix includes "ck|" (the old prefix never matched).
                    // Lineage: peers bound to this slot's previous identity
                    // are the same account across a session rotation.
                    boolean multiUser = false;
                    String peerPrefix = "ck|" + origin + "|__oauth__:";
                    for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                        String pk = ent.getKey();
                        JSONObject pObj = ent.getValue();
                        if (pk.contains("|__oauth_cleared__:")) {
                            if (oauthSnapExpired(pObj, nowMs)) { ed.remove(pk); changed = true; }
                            continue;
                        }
                        if (oauthSnapExpired(pObj, nowMs)) {
                            if (!pk.equals(ownKey)) { ed.remove(pk); changed = true; }
                            continue;
                        }
                        if (!pk.startsWith(peerPrefix)) continue;
                        String peerAk = pk.substring(peerPrefix.length());
                        if (peerAk.length() == 0 || peerAk.equals(acctKey)
                                || "__global__".equals(peerAk)) continue;
                        String peerIdentity = oauthIdentityOfObj(origin, pObj);
                        boolean compat = peerIdentity.length() > 0
                                && (peerIdentity.equals(identity)
                                    || (prevIdentity.length() > 0 && peerIdentity.equals(prevIdentity)));
                        if (!compat) {
                            if (peerIdentity.length() > 0) multiUser = true;
                            continue;
                        }
                        JSONObject tomb = slots.get(acctCookieKey(origin, "__oauth_cleared__:" + peerAk));
                        if (tomb != null && !oauthSnapExpired(tomb, nowMs)) {
                            String tombId = tomb.optString("__jz_oauth_identity", "");
                            if (tombId.length() == 0 || tombId.equals(identity)
                                    || tombId.equals(peerIdentity)) continue;
                        }
                        JSONObject syncObj = mergeOAuthSnapshot(origin, pObj, map, peerAk, nowMs, false, false);
                        if (identity.length() > 0) syncObj.put("__jz_oauth_identity", identity);
                        ed.putString(pk, MirrorNativeKit.encryptPrefValue(ctx, syncObj.toString()));
                        changed = true;
                    }
                    // Identity-keyed shared slot; legacy global + orphan
                    // slots are migrated into their identity slot (merged
                    // when same identity) and then deleted, so the two
                    // forms never coexist after a save.
                    String gKey = oauthGlobalIdentityKey(origin, identity);
                    JSONObject gExisting = slots.get(gKey);
                    if (gExisting != null && oauthSnapExpired(gExisting, nowMs)) gExisting = null;
                    for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                        String k = ent.getKey();
                        JSONObject o = ent.getValue();
                        boolean legacyForm = k.endsWith("|__oauth_global__")
                                || k.endsWith("|__oauth__:__global__");
                        if (k.contains("|__oauth_global__:") && !k.equals(gKey)) {
                            String otherId = oauthIdentityOfObj(origin, o);
                            if (otherId.length() > 0 && !otherId.equals(identity)) {
                                if (!otherId.equals(prevIdentity)) multiUser = true;
                                // Rotation cleanup: drop this account's stale
                                // identity slot so it cannot be picked later.
                                if (acctKey.equals(o.optString("__jz_oauth_acct", ""))
                                        || (prevIdentity.length() > 0 && otherId.equals(prevIdentity))) {
                                    ed.remove(k); changed = true;
                                }
                            }
                            continue;
                        }
                        if (!legacyForm) continue;
                        if (!oauthSnapExpired(o, nowMs)) {
                            String legacyId = oauthIdentityOfObj(origin, o);
                            if (legacyId.length() > 0 && legacyId.equals(identity)) {
                                if (gExisting == null) gExisting = o;
                            } else if (legacyId.length() > 0) {
                                multiUser = true;
                                String migKey = oauthGlobalIdentityKey(origin, legacyId);
                                if (!slots.containsKey(migKey)) {
                                    JSONObject mig = mergeOAuthSnapshot(origin, null,
                                            oauthObjToMap(o),
                                            o.optString("__jz_oauth_acct", acctKey),
                                            o.optLong("__jz_oauth_ts", nowMs), true, true);
                                    // Preserve original ts/exp: migration is not renewal.
                                    mig.put("__jz_oauth_ts", o.optLong("__jz_oauth_ts", nowMs));
                                    mig.put("__jz_oauth_exp", oauthSnapExpiry(o));
                                    ed.putString(migKey, MirrorNativeKit.encryptPrefValue(ctx, mig.toString()));
                                }
                            }
                        }
                        ed.remove(k); changed = true;
                    }
                    if (identity.length() > 0) {
                        JSONObject gMerged = mergeOAuthSnapshot(origin, gExisting, map, acctKey, nowMs, true, multiUser);
                        gMerged.put("__jz_oauth_identity", identity);
                        ed.putString(gKey, MirrorNativeKit.encryptPrefValue(ctx, gMerged.toString()));
                        changed = true;
                    }
                }
                // J-49: final generation check before commit.
                if (genAtCapture != null) {
                    for (int gi = 0; gi < OAUTH_COOKIE_ORIGINS.length && gi < genAtCapture.length; gi++) {
                        if (originSessionGeneration(OAUTH_COOKIE_ORIGINS[gi]) != genAtCapture[gi]) {
                            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "oauth-snap", "save", 0,
                                    "迟到 OAuth 快照写入已拒绝（代际变化）", false);
                            return false;
                        }
                    }
                }
                // 无可存会话时 changed=false，如实回 false 不假报已保存。
                return changed && ed.commit();
            } catch (Exception e) {
                MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "oauth-snap", "save", 0,
                        MirrorNativeKit.formatThrowableBrief(e), false);
            }
        }
        return false;
    }

    private static final java.util.concurrent.atomic.AtomicLong OAUTH_RESTORE_GEN =
            new java.util.concurrent.atomic.AtomicLong(0L);

    static long nextOAuthRestoreGen() {
        return OAUTH_RESTORE_GEN.incrementAndGet();
    }

    static boolean restoreOAuthCookieSnapshot(Context ctx, String acctKey) {
        return restoreOAuthCookieSnapshot(ctx, acctKey, 0L);
    }

    static boolean restoreOAuthCookieSnapshot(Context ctx, String acctKey, long expectedGen) {
        // J-24: no identity = no shared-slot restore.
        if (ctx == null || !MirrorNativeKit.isValidAcctKey(acctKey)) return false;
        if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
        invalidateOAuthStatusCache();
        boolean globalOnly = false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
            try {
                CookieManager cm = CookieManager.getInstance();
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                SharedPreferences.Editor ed = sp.edit();
                boolean edChanged = false;
                long nowMs = System.currentTimeMillis();
                boolean allBarriersOk = true;
                for (int i = 0; i < OAUTH_COOKIE_ORIGINS.length; i++) {
                    if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
                    String origin = OAUTH_COOKIE_ORIGINS[i];
                    String[] sessNames = OAUTH_SESSION_COOKIES[i];
                    LinkedHashMap<String, String> live = new LinkedHashMap<String, String>();
                    parseCookieStringIntoMap(cm.getCookie(origin), live);
                    parseCookieStringIntoMap(cm.getCookie(origin + "/login"), live);
                    parseCookieStringIntoMap(cm.getCookie(origin + "/login/oauth/authorize"), live);
                    parseCookieStringIntoMap(cm.getCookie(origin + "/oauth2/authorize"), live);

                    LinkedHashMap<String, JSONObject> slots = scanOAuthSlots(ctx, sp, origin);
                    String ownKey = acctCookieKey(origin, "__oauth__:" + acctKey);
                    JSONObject tomb = globalOnly ? null
                            : slots.get(acctCookieKey(origin, "__oauth_cleared__:" + acctKey));
                    String tombId = (tomb != null && !oauthSnapExpired(tomb, nowMs))
                            ? tomb.optString("__jz_oauth_identity", "") : null;

                    // Collect candidates; expired snapshots are deleted and
                    // never restored.
                    LinkedHashMap<String, JSONObject> candidates = new LinkedHashMap<String, JSONObject>();
                    JSONObject own = null;
                    for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                        String k = ent.getKey();
                        JSONObject o = ent.getValue();
                        if (k.contains("|__oauth_cleared__:")) {
                            if (oauthSnapExpired(o, nowMs)) { ed.remove(k); edChanged = true; }
                            continue;
                        }
                        if (oauthSnapExpired(o, nowMs)) { ed.remove(k); edChanged = true; continue; }
                        if (!hasOAuthSavableSession(origin, oauthObjToMap(o), sessNames)) continue;
                        if (k.equals(ownKey) && !globalOnly) { own = o; candidates.put(k, o); }
                        else if (isOAuthGlobalSlotKey(k)) candidates.put(k, o);
                    }
                    if (candidates.isEmpty()) continue;

                    String baseIdentity = own == null ? "" : oauthIdentityOfObj(origin, own);
                    LinkedHashMap<String, JSONObject> usable = new LinkedHashMap<String, JSONObject>();
                    if (own != null) {
                        usable.put(ownKey, own);
                        for (Map.Entry<String, JSONObject> ent : candidates.entrySet()) {
                            if (ent.getKey().equals(ownKey)) continue;
                            String cid = oauthIdentityOfObj(origin, ent.getValue());
                            if ((cid.length() > 0 && cid.equals(baseIdentity))
                                    || oauthCoreOverlap(origin, oauthObjToMap(own),
                                            oauthObjToMap(ent.getValue()))) {
                                usable.put(ent.getKey(), ent.getValue());
                            }
                        }
                    } else {
                        // No own slot: prefer globals bound to this account;
                        // otherwise use the shared pool only if it holds a
                        // single identity (ambiguous pool = do not guess).
                        LinkedHashMap<String, JSONObject> ownBound = new LinkedHashMap<String, JSONObject>();
                        java.util.HashSet<String> identities = new java.util.HashSet<String>();
                        for (Map.Entry<String, JSONObject> ent : candidates.entrySet()) {
                            JSONObject o = ent.getValue();
                            String cid = oauthIdentityOfObj(origin, o);
                            if (tombId != null && (tombId.length() == 0 || tombId.equals(cid))) continue;
                            if (acctKey.equals(o.optString("__jz_oauth_acct", ""))) ownBound.put(ent.getKey(), o);
                            if (cid.length() > 0) identities.add(cid);
                        }
                        if (!ownBound.isEmpty()) {
                            String obId = oauthIdentityOfObj(origin, ownBound.values().iterator().next());
                            for (Map.Entry<String, JSONObject> ent : candidates.entrySet()) {
                                String cid = oauthIdentityOfObj(origin, ent.getValue());
                                if (cid.equals(obId)) usable.put(ent.getKey(), ent.getValue());
                            }
                        } else if (identities.size() == 1) {
                            for (Map.Entry<String, JSONObject> ent : candidates.entrySet()) {
                                String cid = oauthIdentityOfObj(origin, ent.getValue());
                                if (tombId != null && (tombId.length() == 0 || tombId.equals(cid))) continue;
                                usable.put(ent.getKey(), ent.getValue());
                            }
                        } else {
                            continue;
                        }
                    }
                    if (usable.isEmpty()) continue;

                    // Merge coexisting slots oldest-first (newer core wins,
                    // auxiliary union), preserving the newest ts/exp.
                    java.util.ArrayList<Map.Entry<String, JSONObject>> ordered =
                            new java.util.ArrayList<Map.Entry<String, JSONObject>>(usable.entrySet());
                    Collections.sort(ordered, new java.util.Comparator<Map.Entry<String, JSONObject>>() {
                        @Override public int compare(Map.Entry<String, JSONObject> a,
                                                     Map.Entry<String, JSONObject> b) {
                            long ta = a.getValue().optLong("__jz_oauth_ts", 0L);
                            long tb = b.getValue().optLong("__jz_oauth_ts", 0L);
                            return ta < tb ? -1 : (ta > tb ? 1 : 0);
                        }
                    });
                    JSONObject obj = null;
                    boolean sawLegacyForm = false;
                    for (Map.Entry<String, JSONObject> ent : ordered) {
                        if (ent.getKey().endsWith("|__oauth_global__")
                                || ent.getKey().endsWith("|__oauth__:__global__")) sawLegacyForm = true;
                        JSONObject o = ent.getValue();
                        if (obj == null) {
                            obj = new JSONObject(o.toString());
                        } else {
                            obj = mergeOAuthSnapshot(origin, obj, oauthObjToMap(o),
                                    o.optString("__jz_oauth_acct", acctKey),
                                    o.optLong("__jz_oauth_ts", nowMs),
                                    o.optBoolean("__jz_oauth_shared", false),
                                    o.optBoolean("__jz_oauth_multi_user", false));
                            obj.put("__jz_oauth_ts", o.optLong("__jz_oauth_ts", nowMs));
                            obj.put("__jz_oauth_exp", oauthSnapExpiry(o));
                        }
                    }
                    if (obj == null) continue;
                    LinkedHashMap<String, String> snapMap = oauthObjToMap(obj);
                    if (!hasOAuthSavableSession(origin, snapMap, sessNames)) continue;
                    String snapIdentity = oauthIdentityOfObj(origin, obj);
                    String boundUser = obj.optString("__jz_oauth_user",
                            obj.optString("dotcom_user", ""));
                    long remainingSec = (oauthSnapExpiry(obj) - nowMs) / 1000L;
                    if (remainingSec < 60L) remainingSec = 60L;
                    if (remainingSec > 2592000L) remainingSec = 2592000L;

                    // Migration write-back: merged snapshot lands in the own
                    // slot + identity global slot; legacy/orphan forms go.
                    if (sawLegacyForm || usable.size() > 1) {
                        if (!globalOnly) {
                            JSONObject ownMerged = mergeOAuthSnapshot(origin, null, snapMap,
                                    acctKey, obj.optLong("__jz_oauth_ts", nowMs), false, false);
                            ownMerged.put("__jz_oauth_ts", obj.optLong("__jz_oauth_ts", nowMs));
                            ownMerged.put("__jz_oauth_exp", oauthSnapExpiry(obj));
                            ed.putString(ownKey, MirrorNativeKit.encryptPrefValue(ctx, ownMerged.toString()));
                        }
                        if (snapIdentity.length() > 0) {
                            JSONObject gMerged = mergeOAuthSnapshot(origin, null, snapMap,
                                    obj.optString("__jz_oauth_acct", acctKey),
                                    obj.optLong("__jz_oauth_ts", nowMs), true,
                                    obj.optBoolean("__jz_oauth_multi_user", false));
                            gMerged.put("__jz_oauth_ts", obj.optLong("__jz_oauth_ts", nowMs));
                            gMerged.put("__jz_oauth_exp", oauthSnapExpiry(obj));
                            ed.putString(oauthGlobalIdentityKey(origin, snapIdentity),
                                    MirrorNativeKit.encryptPrefValue(ctx, gMerged.toString()));
                        }
                        for (String k : usable.keySet()) {
                            if (k.endsWith("|__oauth_global__")
                                    || k.endsWith("|__oauth__:__global__")) {
                                ed.remove(k);
                            }
                        }
                        edChanged = true;
                    }

                    LinkedHashMap<String, String> liveBeforeRestore =
                            new LinkedHashMap<String, String>(live);
                    // Live-vs-snapshot decision. A live session that differs
                    // from the snapshot is assumed newer (rotation / fresh
                    // login) and is never rolled back to the old snapshot.
                    boolean liveFull = hasOAuthLiveSession(origin, live, sessNames);
                    boolean liveSavable = hasOAuthSavableSession(origin, live, sessNames);
                    String liveUser = oauthLiveIdentity(origin, live);
                    boolean userMismatch = boundUser.length() > 0 && liveUser.length() > 0
                            && !boundUser.equalsIgnoreCase(liveUser);
                    boolean coreSame = true;
                    boolean coreConflict = false;
                    for (String sk : sessNames) {
                        String sv = snapMap.get(sk);
                        String lv = live.get(sk);
                        if (sv != null && sv.length() > 0 && lv != null && lv.length() > 0
                                && !sv.equals(lv)) coreConflict = true;
                        if (sv == null || !sv.equals(lv)) coreSame = false;
                    }
                    final int MODE_GROUP = 1, MODE_FILL = 2, MODE_SKIP = 0;
                    int mode;
                    if (userMismatch) {
                        // Proven different user live: replace as a group.
                        clearWebViewCookiesForOrigin(origin);
                        live.clear();
                        mode = MODE_GROUP;
                    } else if (liveFull) {
                        if (coreSame) {
                            mode = MODE_FILL;
                        } else if ("https://github.com".equals(origin)
                                && boundUser.length() > 0 && boundUser.equalsIgnoreCase(liveUser)) {
                            mode = MODE_FILL; // same user, rotated live core wins
                        } else {
                            mode = MODE_SKIP; // opaque/unknown: live wins entirely
                        }
                    } else if (liveSavable) {
                        // Partial live: complete it from the snapshot only
                        // when the present core agrees with the snapshot.
                        mode = coreConflict ? MODE_SKIP : MODE_GROUP;
                    } else {
                        mode = MODE_GROUP;
                    }
                    if (mode == MODE_SKIP) continue;
                    if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
                    bumpOriginSessionGeneration(origin);
                    boolean any = false;
                    Iterator<String> it = obj.keys();
                    while (it.hasNext()) {
                        if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
                        String k = it.next();
                        String v = obj.optString(k, "");
                        if (k == null || k.length() == 0 || v.length() == 0) continue;
                        if (k.contains("\r") || k.contains("\n") || v.contains("\r") || v.contains("\n")) continue;
                        if (k.startsWith("__jz_")) continue;
                        if ("https://github.com".equals(origin) && "_gh_sess".equals(k)) continue;
                        String curLive = live.get(k);
                        boolean isSessCk = false;
                        for (String sk : sessNames) { if (sk.equals(k)) { isSessCk = true; break; } }
                        boolean isCoreOAuthCk = isSessCk || "saved_user_sessions".equals(k)
                                || "_device_id".equals(k) || "logged_in".equals(k)
                                || "dotcom_user".equals(k)
                                || k.startsWith("__Host-") || k.startsWith("__Secure-");
                        if (mode == MODE_FILL) {
                            // Live session is authoritative: only fill missing
                            // non-core cookies, never overwrite live values.
                            if (isCoreOAuthCk) continue;
                            if (curLive != null && curLive.length() > 0) continue;
                        }
                        if (v.equals(curLive)) continue;
                        String attrs;
                        if ("__Host-user_session_same_site".equals(k)) {
                            attrs = "; Path=/; Max-Age=" + remainingSec + "; Secure; HttpOnly; SameSite=Strict";
                        } else if (k.startsWith("__Host-") || "user_session".equals(k)
                                || "saved_user_sessions".equals(k) || "_device_id".equals(k)
                                || isSessCk || k.startsWith("__Secure-")) {
                            attrs = "; Path=/; Max-Age=" + remainingSec + "; Secure; HttpOnly; SameSite=Lax";
                        } else {
                            attrs = "; Path=/; Max-Age=" + remainingSec + "; Secure; SameSite=Lax";
                        }
                        cm.setCookie(origin, k + "=" + v + attrs);
                        if ("https://github.com".equals(origin)) {
                            if ("user_session".equals(k) || "saved_user_sessions".equals(k) || "_device_id".equals(k)) {
                                cm.setCookie(origin, k + "=" + v + "; Path=/; Domain=.github.com; Max-Age="
                                        + remainingSec + "; Secure; HttpOnly; SameSite=Lax");
                            } else if ("logged_in".equals(k) || "dotcom_user".equals(k)) {
                                cm.setCookie(origin, k + "=" + v + "; Path=/; Domain=.github.com; Max-Age="
                                        + remainingSec + "; Secure; SameSite=Lax");
                            }
                        }
                        any = true;
                    }
                    if (mode == MODE_GROUP) {
                        // Group consistency: identity cookies absent from the
                        // snapshot must not linger from another session.
                        String[] identityCks = new String[]{"logged_in", "dotcom_user",
                                "saved_user_sessions", "_device_id", "_gh_sess", "user_session"};
                        for (String ik : identityCks) {
                            String lv = live.get(ik);
                            String sv = snapMap.get(ik);
                            if ((lv != null && lv.length() > 0 && (sv == null || sv.length() == 0))
                                    || "_gh_sess".equals(ik)) {
                                cm.setCookie(origin, ik + "=; Path=/; Max-Age=0; Secure; SameSite=Lax");
                                if ("https://github.com".equals(origin)) {
                                    cm.setCookie(origin, ik + "=; Path=/; Domain=.github.com; Max-Age=0; Secure; SameSite=Lax");
                                }
                                any = true;
                            }
                        }
                    }
                    if (any) {
                        if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
                        boolean barrierOk = awaitCookieManagerBarrier(cm, origin);
                        boolean readbackOk = true;
                        if (barrierOk && mode == MODE_GROUP) {
                            LinkedHashMap<String, String> rb = new LinkedHashMap<String, String>();
                            parseCookieStringIntoMap(cm.getCookie(origin), rb);
                            parseCookieStringIntoMap(cm.getCookie(origin + "/login"), rb);
                            for (String sk : sessNames) {
                                String sv = snapMap.get(sk);
                                if (sv != null && sv.length() > 0 && !sv.equals(rb.get(sk))) {
                                    readbackOk = false;
                                    break;
                                }
                            }
                        }
                        if (!barrierOk || !readbackOk) {
                            // J-27: roll back THIS origin only to its live
                            // state before restore; other origins keep
                            // their results.
                            allBarriersOk = false;
                            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "oauth-restore", origin, 0,
                                    "恢复校验失败，已回滚该 origin: barrier=" + barrierOk
                                            + " readback=" + readbackOk, false);
                            clearWebViewCookiesForOrigin(origin);
                            for (Map.Entry<String, String> le : liveBeforeRestore.entrySet()) {
                                cm.setCookie(origin, le.getKey() + "=" + le.getValue()
                                        + "; Path=/; Max-Age=2592000; Secure; SameSite=Lax");
                            }
                            awaitCookieManagerBarrier(cm, origin);
                        }
                        if (expectedGen > 0L && expectedGen != OAUTH_RESTORE_GEN.get()) return false;
                    }
                }
                if (edChanged) ed.commit();
                cm.flush();
                return allBarriersOk;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    static boolean clearOAuthCookieSnapshots(Context ctx, String acctKey) {
        if (ctx == null) return false;
        invalidateOAuthStatusCache();
        for (String oAuthOrigin : OAUTH_COOKIE_ORIGINS) bumpOriginSessionGeneration(oAuthOrigin);
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getApplicationContext()
                        .getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                SharedPreferences.Editor ed = sp.edit();
                boolean hasAk = acctKey != null && acctKey.length() > 0 && acctKey.length() <= 128
                        && !"__global__".equals(acctKey) && !"__oauth_global__".equals(acctKey);
                long nowMs = System.currentTimeMillis();
                for (String origin : OAUTH_COOKIE_ORIGINS) {
                    LinkedHashMap<String, JSONObject> slots = scanOAuthSlots(ctx, sp, origin);
                    if (hasAk) {
                        // Per-account clear: own slot + global slots bound to
                        // this account (legacy, orphan and identity forms —
                        // the global slot is deletable too), plus a tombstone
                        // so the shared pool cannot resurrect the cleared
                        // login on the next restore. Live cookies stay, so
                        // other accounts are unaffected.
                        String clearedIdentity = "";
                        for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                            String k = ent.getKey();
                            JSONObject o = ent.getValue();
                            boolean ownSlot = k.equals(acctCookieKey(origin, "__oauth__:" + acctKey));
                            boolean boundGlobal = isOAuthGlobalSlotKey(k)
                                    && acctKey.equals(o.optString("__jz_oauth_acct", ""));
                            if (ownSlot || boundGlobal) {
                                String cid = oauthIdentityOfObj(origin, o);
                                if (cid.length() > 0) clearedIdentity = cid;
                                ed.remove(k);
                            }
                        }
                        // P1-11: legacy 全局槽真删（旧口径只靠墓碑兜底，
                        // 槽本身残留且状态聚合仍可能计入）。peer 在用
                        // 同身份时保留，防误删他人共享登录。
                        for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                            String k = ent.getKey();
                            boolean legacyForm = k.endsWith("|__oauth_global__")
                                    || k.endsWith("|__oauth__:__global__");
                            if (!legacyForm) continue;
                            JSONObject o = ent.getValue();
                            String lid = oauthIdentityOfObj(origin, o);
                            boolean usedByOther = false;
                            String peerPfx2 = "ck|" + origin + "|__oauth__:";
                            for (Map.Entry<String, JSONObject> ent2 : slots.entrySet()) {
                                String k2 = ent2.getKey();
                                if (!k2.startsWith(peerPfx2)) continue;
                                String ak2 = k2.substring(peerPfx2.length());
                                if (ak2.length() == 0 || ak2.equals(acctKey)
                                        || "__global__".equals(ak2)) continue;
                                if (lid.length() > 0
                                        && lid.equals(oauthIdentityOfObj(origin, ent2.getValue()))) {
                                    usedByOther = true;
                                    break;
                                }
                            }
                            if (ResidualFixLogic.shouldRemoveLegacyGlobal(
                                    o.optString("__jz_oauth_acct", ""), acctKey, lid,
                                    clearedIdentity,
                                    o.optBoolean("__jz_oauth_multi_user", false), usedByOther)) {
                                ed.remove(k);
                            }
                        }
                        if (clearedIdentity.length() > 0) {
                            boolean usedByOther = false;
                            String peerPfx = "ck|" + origin + "|__oauth__:";
                            for (Map.Entry<String, JSONObject> ent2 : slots.entrySet()) {
                                String k2 = ent2.getKey();
                                if (!k2.startsWith(peerPfx)) continue;
                                String ak2 = k2.substring(peerPfx.length());
                                if (ak2.length() == 0 || ak2.equals(acctKey) || "__global__".equals(ak2)) continue;
                                if (clearedIdentity.equals(oauthIdentityOfObj(origin, ent2.getValue()))) {
                                    usedByOther = true;
                                    break;
                                }
                            }
                            if (!usedByOther) {
                                ed.remove(oauthGlobalIdentityKey(origin, clearedIdentity));
                            }
                        }
                        JSONObject tomb = new JSONObject();
                        tomb.put("__jz_oauth_acct", acctKey);
                        tomb.put("__jz_oauth_ts", nowMs);
                        tomb.put("__jz_oauth_exp", nowMs + OAUTH_SNAP_TTL_MS);
                        if (clearedIdentity.length() > 0) {
                            tomb.put("__jz_oauth_identity", clearedIdentity);
                        }
                        ed.putString(acctCookieKey(origin, "__oauth_cleared__:" + acctKey),
                                MirrorNativeKit.encryptPrefValue(ctx, tomb.toString()));
                    } else {
                        // Clear everything: every OAuth slot form + live.
                        for (String k : slots.keySet()) ed.remove(k);
                        clearWebViewCookiesForOrigin(origin);
                    }
                }
                boolean committed = ed.commit();
                CookieManager.getInstance().flush();
                return committed;
            } catch (Exception ignored) {}
        }
        return false;
    }

    static String getOAuthCookieStatusJson(Context ctx, String acctKey) {
        String cacheK = acctKey != null ? acctKey : "";
        long nowCache = System.currentTimeMillis();
        OAuthStatusCacheEntry cached = OAUTH_STATUS_CACHE.get(cacheK);
        if (cached != null && (nowCache - cached.atMs) < OAUTH_STATUS_CACHE_TTL_MS) {
            return cached.json;
        }
        JSONObject out = new JSONObject();
        try {
            out.put("github", false);
            out.put("githubLive", false);
            out.put("githubUser", "");
            out.put("linuxdo", false);
            if (ctx == null) return out.toString();
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                CookieManager cm = CookieManager.getInstance();
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                long nowMs = System.currentTimeMillis();
                boolean hasAk = acctKey != null && acctKey.length() > 0;

                LinkedHashMap<String, String> ghLive = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie("https://github.com"), ghLive);
                parseCookieStringIntoMap(cm.getCookie("https://github.com/login"), ghLive);
                boolean liveGh = hasOAuthLiveSession("https://github.com", ghLive, OAUTH_SESSION_COOKIES[0]);
                boolean liveGhPartial = isOAuthPartialSession("https://github.com", ghLive, OAUTH_SESSION_COOKIES[0]);
                String ghUser = ghLive.get("dotcom_user") != null ? ghLive.get("dotcom_user") : "";
                boolean savedGh = false, savedGhPartial = false, savedGhFull = false;
                String ghOwnKey = hasAk ? acctCookieKey("https://github.com", "__oauth__:" + acctKey) : null;
                LinkedHashMap<String, JSONObject> ghSlots = scanOAuthSlotsForAcct(ctx, sp, "https://github.com", ghOwnKey);
                for (Map.Entry<String, JSONObject> ent : ghSlots.entrySet()) {
                    String k = ent.getKey();
                    JSONObject o = ent.getValue();
                    if (oauthSnapExpired(o, nowMs)) continue;
                    // 全局槽绑他账号 / legacy multi_user 不计入本账号状态。
                    if (!k.equals(ghOwnKey) && hasAk
                            && !ResidualFixLogic.oauthSlotCountsForAcct(
                                    o.optString("__jz_oauth_acct", ""), acctKey,
                                    o.optBoolean("__jz_oauth_multi_user", false),
                                    k.endsWith("|__oauth_global__"))) continue;
                    LinkedHashMap<String, String> sm = oauthObjToMap(o);
                    if (hasOAuthSavableSession("https://github.com", sm, OAUTH_SESSION_COOKIES[0])) {
                        savedGh = true;
                        if (isOAuthPartialSession("https://github.com", sm, OAUTH_SESSION_COOKIES[0])) {
                            savedGhPartial = true;
                        } else {
                            savedGhFull = true;
                        }
                    }
                    if (ghUser.length() == 0 && o.optString("dotcom_user", "").length() > 0) {
                        ghUser = o.optString("dotcom_user", "");
                    }
                }
                // 聚合口径改准：partial（双 core 只剩一个）不算已保活，
                // 只在 githubPartial 明示；githubSaved 仍含 partial 供恢复尝试。
                out.put("github", ResidualFixLogic.oauthGithubAggregate(
                        liveGh, liveGhPartial, savedGhFull, savedGhPartial));
                out.put("githubLive", liveGh);
                out.put("githubSaved", savedGh);
                out.put("githubPartial", liveGhPartial || savedGhPartial);
                out.put("githubUser", ghUser);

                LinkedHashMap<String, String> ldLive = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie("https://linux.do"), ldLive);
                parseCookieStringIntoMap(cm.getCookie("https://linux.do/session"), ldLive);
                boolean liveLd = hasOAuthLiveSession("https://linux.do", ldLive, OAUTH_SESSION_COOKIES[2]);
                LinkedHashMap<String, String> ldConnLive = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie("https://connect.linux.do"), ldConnLive);
                parseCookieStringIntoMap(cm.getCookie("https://connect.linux.do/oauth2/authorize"), ldConnLive);
                boolean liveLdConn = hasOAuthLiveSession("https://connect.linux.do", ldConnLive, OAUTH_SESSION_COOKIES[1]);
                boolean savedLd = false, savedLdConn = false;
                String[] ldOrigins = new String[]{"https://linux.do", "https://connect.linux.do"};
                int[] ldIdx = new int[]{2, 1};
                for (int oi = 0; oi < ldOrigins.length; oi++) {
                    String lo = ldOrigins[oi];
                    String ownKey = hasAk ? acctCookieKey(lo, "__oauth__:" + acctKey) : null;
                    LinkedHashMap<String, JSONObject> slots = scanOAuthSlotsForAcct(ctx, sp, lo, ownKey);
                    for (Map.Entry<String, JSONObject> ent : slots.entrySet()) {
                        String k = ent.getKey();
                        JSONObject o = ent.getValue();
                        if (oauthSnapExpired(o, nowMs)) continue;
                        if (!k.equals(ownKey) && hasAk
                                && !ResidualFixLogic.oauthSlotCountsForAcct(
                                        o.optString("__jz_oauth_acct", ""), acctKey,
                                        o.optBoolean("__jz_oauth_multi_user", false),
                                        k.endsWith("|__oauth_global__"))) continue;
                        LinkedHashMap<String, String> sm = oauthObjToMap(o);
                        if (hasOAuthSavableSession(lo, sm, OAUTH_SESSION_COOKIES[ldIdx[oi]])) {
                            if (oi == 0) savedLd = true; else savedLdConn = true;
                        }
                    }
                }
                out.put("linuxdo", liveLd || savedLd || liveLdConn || savedLdConn);
                out.put("linuxdoLive", liveLd || liveLdConn);
                out.put("linuxdoSaved", savedLd || savedLdConn);
                out.put("linuxdoConnect", liveLdConn || savedLdConn);
            }
        } catch (Exception ignored) {}
        String result = out.toString();
        OAUTH_STATUS_CACHE.put(cacheK, new OAuthStatusCacheEntry(System.currentTimeMillis(), result));
        return result;
    }

    private static volatile Handler cmBarrierHandler;
    private static Handler getCmBarrierHandler() {
        Handler h = cmBarrierHandler;
        if (h != null) return h;
        synchronized (MainActivity.class) {
            if (cmBarrierHandler == null) {
                HandlerThread ht = new HandlerThread("jz-cm-barrier");
                ht.start();
                cmBarrierHandler = new Handler(ht.getLooper());
            }
            return cmBarrierHandler;
        }
    }

    private static volatile ExecutorService webLoginRestoreExec = null;
    private static ExecutorService getWebLoginRestoreExec() {
        ExecutorService e = webLoginRestoreExec;
        if (e == null || e.isShutdown()) {
            synchronized (MainActivity.class) {
                e = webLoginRestoreExec;
                if (e == null || e.isShutdown()) {
                    e = Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
                        @Override public Thread newThread(Runnable r) {
                            Thread t = new Thread(r, "jz-oauth-restore");
                            t.setDaemon(true);
                            return t;
                        }
                    });
                    webLoginRestoreExec = e;
                }
            }
        }
        return e;
    }

    // P1-1: 确认 CookieManager 异步写入真正生效后再返回 true；等待上限提升至 1500ms，超时返回 false 不盲赌
    static boolean awaitCookieManagerBarrier(final CookieManager cm, final String url) {
        if (cm == null || url == null || url.length() == 0) return false;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try { cm.flush(); } catch (Exception ignored) {}
            return false;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final java.util.concurrent.atomic.AtomicBoolean cbOk = new java.util.concurrent.atomic.AtomicBoolean(false);
        boolean completed = false;
        try {
            getCmBarrierHandler().post(new Runnable() {
                @Override public void run() {
                    try {
                        final String secAttr = url.startsWith("https://") ? "; Secure" : "";
                        cm.setCookie(url, "__jz_cm_barrier=1; Max-Age=60; Path=/" + secAttr, new ValueCallback<Boolean>() {
                            @Override public void onReceiveValue(Boolean value) {
                                boolean accepted = value != null && value.booleanValue();
                                cbOk.set(accepted);
                                if (accepted) {
                                    try { cm.setCookie(url, "__jz_cm_barrier=; Max-Age=0; Path=/" + secAttr, null); } catch (Exception ignoredDel) {}
                                }
                                latch.countDown();
                            }
                        });
                    } catch (Exception e) {
                        latch.countDown();
                    }
                }
            });
            completed = latch.await(1500L, TimeUnit.MILLISECONDS) && cbOk.get();
        } catch (Exception ignored) {}
        try { cm.flush(); } catch (Exception ignored) {}
        return completed;
    }

    private static void clearWebViewCookiesForOrigin(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return;
        String[] subPaths = new String[]{"", "/api", "/api/user", "/api/user/auth", "/api/user/auth/refresh", "/api/v1", "/api/auth", "/api/auth/session", "/api/auth/refresh", "/v2", "/user", "/auth", "/auth/status", "/auth/refresh", "/oauth", "/oauth2", "/console", "/panel", "/keys", "/tokens", "/login", "/sign-in", "/dashboard", "/checkin", "/sub2", "/v1", "/studio", "/account"};
        /* 全局卡顿修复:先只清 Path=/ 并回读核验,无残留即止;
           有深路径残留才升级 28 子路径全扫(原行为),正确性靠回读兜底。 */
        clearCookiesForUrlStatic(norm);
        boolean remainDeep = false;
        try {
            CookieManager cm0 = CookieManager.getInstance();
            for (String sp : subPaths) {
                String rem = cm0.getCookie(norm + sp);
                if (rem == null || rem.length() == 0) continue;
                for (String part : rem.split(";")) {
                    String nm = part.trim().split("=", 2)[0].trim().toLowerCase(Locale.US);
                    if (nm.length() == 0 || "cf_clearance".equals(nm) || "__cf_bm".equals(nm)
                            || "_cfuvid".equals(nm) || nm.startsWith("acw_")
                            || "cdn_sec_tc".equals(nm)) continue;
                    remainDeep = true; break;
                }
                if (remainDeep) break;
            }
        } catch (Exception ignoredRem) { remainDeep = true; }
        if (remainDeep) {
            for (String sp : subPaths) {
                if (sp.length() == 0) continue;
                clearCookiesForUrlStatic(norm + sp);
            }
        }
        awaitCookieManagerBarrier(CookieManager.getInstance(), norm);
    }

    static void clearCookiesForUrlStatic(String url) {
        try {
            CookieManager cm = CookieManager.getInstance();
            String existing = cm.getCookie(url);
            if (existing != null) {
                Uri parsed = Uri.parse(url);
                String host = parsed.getHost();
                String urlPath = parsed.getPath();
                boolean isHttps = url != null && url.startsWith("https://");
                LinkedHashSet<String> paths = new LinkedHashSet<String>();
                paths.add("/");
                if (urlPath != null && urlPath.length() > 1) {
                    String cleanP = urlPath.endsWith("/") ? urlPath.substring(0, urlPath.length() - 1) : urlPath;
                    if (cleanP.length() > 0) paths.add(cleanP);
                    int slash = cleanP.lastIndexOf('/');
                    while (slash > 0) {
                        paths.add(cleanP.substring(0, slash));
                        slash = cleanP.lastIndexOf('/', slash - 1);
                    }
                }
                LinkedHashSet<String> domains = new LinkedHashSet<String>();
                if (host != null && host.length() > 0) {
                    String lowH = host.toLowerCase(Locale.US);
                    domains.add(lowH);
                    domains.add("." + lowH);
                    String[] segs = lowH.split("\\.");
                    if (segs.length >= 3 && !lowH.matches("^[0-9.]+$")) {
                        for (int di = 1; di <= segs.length - 2; di++) {
                            StringBuilder dsb = new StringBuilder();
                            for (int dj = di; dj < segs.length; dj++) {
                                if (dsb.length() > 0) dsb.append('.');
                                dsb.append(segs[dj]);
                            }
                            String parentDom = dsb.toString();
                            if (parentDom.length() >= 4) {
                                domains.add("." + parentDom);
                                domains.add(parentDom);
                            }
                        }
                    }
                }
                // 父域 cookie 枚举：Domain=.parent 的 cookie 在父域 URL
                // 下才完整可见，只枚举本 origin 会漏清父域会话。
                java.util.LinkedHashSet<String> allNames = new java.util.LinkedHashSet<String>();
                for (String p0 : existing.split(";")) {
                    String n0 = p0.trim().split("=", 2)[0].trim();
                    if (n0.length() > 0) allNames.add(n0);
                }
                if (host != null && host.length() > 0) {
                    String scheme = isHttps ? "https" : "http";
                    for (String pd : ResidualFixLogic.parentDomains(host)) {
                        try {
                            String pc = cm.getCookie(scheme + "://" + pd + "/");
                            if (pc != null) {
                                for (String p0 : pc.split(";")) {
                                    String n0 = p0.trim().split("=", 2)[0].trim();
                                    if (n0.length() > 0) allNames.add(n0);
                                }
                            }
                        } catch (Exception ignoredPd) {}
                    }
                }
                String[] parts = allNames.toArray(new String[0]);
                for (String p : parts) {
                    String name = p.trim().split("=", 2)[0].trim();
                    if (name.length() == 0) continue;
                    String lowName = name.toLowerCase(Locale.US);
                    if ("cf_clearance".equals(lowName) || "__cf_bm".equals(lowName) || "_cfuvid".equals(lowName)
                            || "acw_tc".equals(lowName) || "acw_sc__v2".equals(lowName) || "acw_sc__v3".equals(lowName)
                            || "cdn_sec_tc".equals(lowName)) continue;
                    for (String cp : paths) {
                        String exp = name + "=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=" + cp;
                        cm.setCookie(url, exp);
                        cm.setCookie(url, exp + "; Secure");
                        if (isHttps) {
                            cm.setCookie(url, exp + "; Secure; SameSite=None; Partitioned");
                        }
                        for (String dm : domains) {
                            cm.setCookie(url, exp + "; Domain=" + dm);
                            cm.setCookie(url, exp + "; Domain=" + dm + "; Secure");
                            if (isHttps) {
                                cm.setCookie(url, exp + "; Domain=" + dm + "; Secure; SameSite=None; Partitioned");
                            }
                        }
                    }
                }
            }
            cm.flush();
            try {
                String remain = cm.getCookie(url);
                if (remain != null && remain.length() > 0) {
                    StringBuilder names = new StringBuilder();
                    for (String p : remain.split(";")) {
                        String nm = p.trim().split("=", 2)[0].trim();
                        String low = nm.toLowerCase(Locale.US);
                        if (nm.length() == 0 || "cf_clearance".equals(low) || "__cf_bm".equals(low)
                                || "_cfuvid".equals(low) || low.startsWith("acw_")) continue;
                        if (names.length() > 0) names.append(",");
                        names.append(nm);
                    }
                    if (names.length() > 0 && activeMainRef != null && activeMainRef.get() != null) {
                        MirrorNativeKit.appendDiagLogEx(activeMainRef.get(), "WARN", "cookie-clear",
                                url, 0, "清理后仍残留 cookie: " + names.toString()
                                        + "（注：HttpOnly/其它 path 的不可见 cookie 无法枚举，残留检查仅覆盖可见项）", false);
                    }
                }
            } catch (Exception ignoredRb) {}
        } catch (Exception ignored) {}
    }

    /** 过期 cookie 从槽+属性表删除并落盘（P1-10，不只跳过恢复）。 */
    private static void pruneExpiredSlotCookies(Context ctx, SharedPreferences sp,
                                                String normOrigin, String acctKey,
                                                JSONObject obj, JSONObject attrs) {
        try {
            if (ResidualFixLogic.pruneExpiredCookies(obj, attrs, System.currentTimeMillis()) <= 0) return;
            SharedPreferences.Editor ed = sp.edit();
            if (obj.length() == 0) ed.remove(acctCookieKey(normOrigin, acctKey));
            else ed.putString(acctCookieKey(normOrigin, acctKey),
                    MirrorNativeKit.encryptPrefValue(ctx, obj.toString()));
            if (attrs.length() == 0) ed.remove("cka|" + normOrigin + "|" + acctKey);
            else ed.putString("cka|" + normOrigin + "|" + acctKey,
                    MirrorNativeKit.encryptPrefValue(ctx, attrs.toString()));
            ed.commit();
        } catch (Exception ignored) {}
    }

    /** LoginActivity 入口专用：目标账号已是当前活跃且处于 prepareBlank 状态时，不回填刚清掉的旧会话。 */
    static boolean ensureOriginAcctActiveForLogin(Context ctx, String origin, String targetAcctKey) {
        if (ctx == null || origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(targetAcctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String curActive = sp.getString(activeOriginAcctKey(normOrigin), null);
                if (targetAcctKey.equals(curActive) && sp.contains("ckblank|" + normOrigin + "|" + targetAcctKey)) {
                    // prepareBlank 后紧接着打开登录页：保持空白态，不回填旧会话（回滚由显式 rollback / 正常 ensure 负责）
                    return true;
                }
            } catch (Throwable ignored) {}
        }
        return ensureOriginAcctActive(ctx, origin, targetAcctKey);
    }

    /** J-27: returns true only when restore barrier + business-cookie
     *  readback pass; on failure this origin is rolled back to its previous
     *  live cookies and previous act owner. */
    static boolean ensureOriginAcctActive(Context ctx, String origin, String targetAcctKey) {
        if (ctx == null || origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(targetAcctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        // 后台页面/后台重登真执行占用该 origin 时拒绝切槽，防串号点击或串会话。
        if (BgPageActExecutor.isOriginExecuting(normOrigin) || BgReloginExecutor.isOriginExecuting(normOrigin)) return false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getApplicationContext().getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String curActive = sp.getString(activeOriginAcctKey(normOrigin), null);
                CookieManager cm = CookieManager.getInstance();
                String encSaved = sp.getString(acctCookieKey(normOrigin, targetAcctKey), null);
                String savedJson = MirrorNativeKit.decryptAndMigratePref(
                        ctx, sp, acctCookieKey(normOrigin, targetAcctKey), encSaved);
                boolean hasSaved = savedJson != null && savedJson.length() > 2;
                LinkedHashMap<String, String> liveMap = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie(normOrigin), liveMap);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/api/user/auth/refresh"), liveMap);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/auth/status"), liveMap);
                LinkedHashMap<String, String> liveBefore = new LinkedHashMap<String, String>(liveMap);
                JSONObject pathMeta = null;
                try {
                    String pmRaw = sp.getString("ckp|" + normOrigin + "|" + targetAcctKey, null);
                    if (pmRaw != null && pmRaw.length() > 2) pathMeta = new JSONObject(pmRaw);
                } catch (Exception ignoredPm) {}
                JSONObject attrs = loadCookieAttrs(ctx, sp, normOrigin, targetAcctKey);
                boolean isHttps = normOrigin.startsWith("https://");
                if (targetAcctKey.equals(curActive)) {
                    boolean blankPending = sp.contains("ckblank|" + normOrigin + "|" + targetAcctKey);
                    if (!hasSaved) {
                        if (blankPending) sp.edit().remove("ckblank|" + normOrigin + "|" + targetAcctKey).commit();
                        return true;
                    }
                    JSONObject savedObj = new JSONObject(savedJson);
                    pruneExpiredSlotCookies(ctx, sp, normOrigin, targetAcctKey, savedObj, attrs);
                    LinkedHashMap<String, String> filled = new LinkedHashMap<String, String>();
                    Iterator<String> sit = savedObj.keys();
                    while (sit.hasNext()) {
                        String sk = sit.next();
                        String sv = savedObj.optString(sk, "");
                        if (sk == null || sk.length() == 0 || sv.length() == 0) continue;
                        // 同账号日常补齐不填回旧 refresh：live 缺失=服务端已
                        // 轮换/清除，填回快照旧值等于重放作废令牌。例外：
                        // blankPending=prepareBlank 后重登失败切回回滚，
                        // live 是被我们主动清空的，必须含 refresh 全量
                        // 回填，否则旧会话恢复不完整被判失效（12300）。
                        if (!blankPending && ResidualFixLogic.isRefreshCookieName(sk)) continue;
                        String lv = liveMap.get(sk);
                        if (lv == null || lv.length() == 0) {
                            String ckPath = (pathMeta != null) ? pathMeta.optString(sk, "/") : "/";
                            String ra = cookieRestoreAttrs(attrs.optJSONObject(sk), ckPath, isHttps);
                            if (ra == null) continue;
                            String effPath = attrPathOf(attrs.optJSONObject(sk), ckPath);
                            cm.setCookie(normOrigin + ("/".equals(effPath) ? "" : effPath), sk + "=" + sv + ra);
                            filled.put(sk, sv);
                        }
                    }
                    if (filled.isEmpty()) {
                        if (blankPending) sp.edit().remove("ckblank|" + normOrigin + "|" + targetAcctKey).commit();
                    } else {
                        boolean ok = awaitCookieManagerBarrier(cm, normOrigin)
                                && readbackCookies(cm, normOrigin, filled);
                        if (ok && blankPending) {
                            sp.edit().remove("ckblank|" + normOrigin + "|" + targetAcctKey).commit();
                        }
                        if (!ok) {
                            for (String fk : filled.keySet()) {
                                cm.setCookie(normOrigin, fk + "=; Path=/; Max-Age=0"
                                        + (isHttps ? "; Secure" : ""));
                            }
                            awaitCookieManagerBarrier(cm, normOrigin);
                            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cookie-restore", normOrigin, 0,
                                    "补齐 cookie 回读失败，已回滚补齐项", false);
                            return false;
                        }
                    }
                    return true;
                }
                if (curActive != null && curActive.length() > 0 && !curActive.equals(targetAcctKey)) {
                    saveOriginCookieSnapshot(ctx, normOrigin, curActive);
                }
                bumpOriginSessionGeneration(normOrigin);
                clearWebViewCookiesForOrigin(normOrigin);
                if (hasSaved) {
                    JSONObject obj = new JSONObject(savedJson);
                    pruneExpiredSlotCookies(ctx, sp, normOrigin, targetAcctKey, obj, attrs);
                    LinkedHashMap<String, String> expect = new LinkedHashMap<String, String>();
                    Iterator<String> it = obj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        String v = obj.optString(k, "");
                        if (k == null || k.length() == 0 || v.length() == 0) continue;
                        String ckPath = (pathMeta != null) ? pathMeta.optString(k, "/") : "/";
                        String ra = cookieRestoreAttrs(attrs.optJSONObject(k), ckPath, isHttps);
                        if (ra == null) continue; // expired already pruned above
                        String effPath = attrPathOf(attrs.optJSONObject(k), ckPath);
                        cm.setCookie(normOrigin + ("/".equals(effPath) ? "" : effPath), k + "=" + v + ra);
                        expect.put(k, v);
                    }
                    boolean ok = awaitCookieManagerBarrier(cm, normOrigin)
                            && readbackCookies(cm, normOrigin, expect);
                    if (!ok) {
                        // Roll back this origin: previous live + previous act.
                        clearWebViewCookiesForOrigin(normOrigin);
                        for (Map.Entry<String, String> le : liveBefore.entrySet()) {
                            cm.setCookie(normOrigin, le.getKey() + "=" + le.getValue()
                                    + "; Path=/; Max-Age=2592000" + (isHttps ? "; Secure" : ""));
                        }
                        awaitCookieManagerBarrier(cm, normOrigin);
                        SharedPreferences.Editor edRb = sp.edit();
                        if (curActive != null && curActive.length() > 0) {
                            edRb.putString(activeOriginAcctKey(normOrigin), curActive);
                        } else {
                            edRb.remove(activeOriginAcctKey(normOrigin));
                        }
                        edRb.commit();
                        MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cookie-restore", normOrigin, 0,
                                "切槽恢复校验失败，已回滚该 origin 至原账号 live/act", false);
                        return false;
                    }
                }
                return sp.edit().remove("ckblank|" + normOrigin + "|" + targetAcctKey)
                        .putString(activeOriginAcctKey(normOrigin), targetAcctKey).commit();
            } catch (Exception e) {
                MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cookie-restore", normOrigin, 0,
                        "切槽异常: " + MirrorNativeKit.formatThrowableBrief(e), false);
                return false;
            }
        }
    }

    /** 当前 origin 会话槽归属账号（后台重登切槽前捕获，供回滚）。 */
    static String activeAcctForOrigin(Context ctx, String origin) {
        if (ctx == null || origin == null) return "";
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return "";
        try {
            SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
            String cur = sp.getString(activeOriginAcctKey(normOrigin), null);
            return cur != null ? cur : "";
        } catch (Exception e) {
            return "";
        }
    }

    /** 身份不一致/未核实回滚：先清 live+归属（绝不把错误会话存回
     * 目标槽），再切回切槽前账号恢复其快照；原无归属则保持清空。
     * 目标账号旧快照保留不动。 */
    static void rollbackOriginAcct(Context ctx, String origin, String prevAcct, String curAcct) {
        if (ctx == null || origin == null) return;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return;
        /* R3：prev==cur 也必须清 live——身份不一致/半成品会话正挂在
           同一账号归属下，不清就把错误会话当该账号的留着串号。清
           live+归属后 ensure(prev) 从该账号旧快照（未核实从未覆盖）
           恢复；无快照则保持清空待前台登录。 */
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getApplicationContext()
                        .getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String activeNow = sp.getString(activeOriginAcctKey(normOrigin), null);
                /* 归属已被前台/其他任务接管（active 为他账号）：放弃回滚，
                   绝不误清刚切的新会话。 */
                if (curAcct != null && curAcct.length() > 0 && activeNow != null
                        && activeNow.length() > 0 && !curAcct.equals(activeNow)) return;
                bumpOriginSessionGeneration(normOrigin);
                clearWebViewCookiesForOrigin(normOrigin);
                sp.edit().remove(activeOriginAcctKey(normOrigin)).commit();
            } catch (Exception ignored) {}
        }
        if (prevAcct != null && prevAcct.length() > 0) {
            try { ensureOriginAcctActive(ctx, normOrigin, prevAcct); } catch (Throwable ignored) {}
        }
    }

    /** R3：身份不一致/半成品回滚清 OAuth live Cookie（github/
     * linux.do/google origin）：错误/半成品 OAuth 会话绝不留在 live
     * 被后续前后台当已登录身份用，也绝不存进任何账号槽（归属处理：
     * 先清 live+act 归属，再按 prevAcct 快照恢复；prev 为空只清不
     * 恢复，待前台登录绑定）。调用方仅 OAuth 模式未核实才调。 */
    static void clearOAuthLiveCookies(Context ctx, String prevAcct) {
        if (ctx == null) return;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getApplicationContext()
                        .getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                SharedPreferences.Editor ed = sp.edit();
                for (String origin : OAUTH_COOKIE_ORIGINS) {
                    bumpOriginSessionGeneration(origin);
                    clearWebViewCookiesForOrigin(origin);
                    ed.remove(activeOriginAcctKey(origin));
                }
                ed.commit();
                try { CookieManager.getInstance().flush(); } catch (Exception ignoredFl) {}
            } catch (Exception ignored) {}
        }
        if (prevAcct != null && prevAcct.length() > 0
                && MirrorNativeKit.isValidAcctKey(prevAcct)) {
            try { restoreOAuthCookieSnapshot(ctx, prevAcct); } catch (Throwable ignored) {}
        }
    }

    private static String attrPathOf(JSONObject attr, String fallback) {
        if (attr != null && attr.optBoolean("attrsKnown", false)) {
            String ap = attr.optString("path", "/");
            if (ap.startsWith("/")) return ap;
        }
        return fallback == null || !fallback.startsWith("/") ? "/" : fallback;
    }

    /** Business-cookie readback: every expected name=value must be live with no duplicate host/parent keys. */
    private static boolean readbackCookies(CookieManager cm, String origin,
                                           LinkedHashMap<String, String> expect) {
        if (expect == null || expect.isEmpty()) return true;
        LinkedHashMap<String, String> rb = new LinkedHashMap<String, String>();
        String[] urls = new String[]{origin, origin + "/api/user/auth/refresh", origin + "/auth/status", origin + "/api"};
        for (String u : urls) {
            String raw = cm.getCookie(u);
            if (raw == null || raw.length() == 0) continue;
            java.util.HashMap<String, String> seenVal = new java.util.HashMap<String, String>();
            for (String part : raw.split(";")) {
                int eq = part.indexOf('=');
                if (eq > 0) {
                    String k = part.substring(0, eq).trim();
                    String v = part.substring(eq + 1).trim();
                    if (k.length() > 0 && expect.containsKey(k)) {
                        String prevV = seenVal.get(k);
                        /* 同名同值（父子域/多 Path 合法重复）不误判；异值双键才失败 */
                        if (prevV != null && !prevV.equals(v)) return false;
                        seenVal.put(k, v);
                    }
                }
            }
            parseCookieStringIntoMap(raw, rb);
        }
        for (Map.Entry<String, String> e : expect.entrySet()) {
            if (!e.getValue().equals(rb.get(e.getKey()))) return false;
        }
        return true;
    }

    private boolean switchOriginCookieSnapshot(String origin, String targetAcctKey) {
        if (origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(targetAcctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        return ensureOriginAcctActive(this, normOrigin, targetAcctKey);
    }

    /** Order: save old snapshot -> capture live/act -> clear live ->
     *  readback empty -> write act. Target snapshot is RETAINED as
     *  rollback backup (live is blank, vault copy is not live): if
     *  relogin times out, switch-back restores the previous session
     *  instead of destroying it (12300 multi-account regression).
     *  Successful relogin overwrites the snapshot via save. */
    static boolean prepareBlankOriginForAcct(Context ctx, String origin, String targetAcctKey) {
        if (origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(targetAcctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = ctx.getSharedPreferences(ACCT_COOKIE_PREFS, Context.MODE_PRIVATE);
                String curActive = sp.getString(activeOriginAcctKey(normOrigin), null);
                CookieManager cm = CookieManager.getInstance();
                LinkedHashMap<String, String> liveBefore = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie(normOrigin), liveBefore);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/api/user/auth/refresh"), liveBefore);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/auth/status"), liveBefore);
                if (curActive != null && curActive.length() > 0 && !curActive.equals(targetAcctKey)) {
                    saveOriginCookieSnapshot(ctx, normOrigin, curActive);
                }
                bumpOriginSessionGeneration(normOrigin);
                clearWebViewCookiesForOrigin(normOrigin);
                LinkedHashMap<String, String> remain = new LinkedHashMap<String, String>();
                parseCookieStringIntoMap(cm.getCookie(normOrigin), remain);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/api/user/auth/refresh"), remain);
                parseCookieStringIntoMap(cm.getCookie(normOrigin + "/auth/status"), remain);
                java.util.HashSet<String> waf = new java.util.HashSet<String>(
                        java.util.Arrays.asList("cf_clearance", "__cf_bm", "_cfuvid",
                                "acw_tc", "acw_sc__v2", "acw_sc__v3", "cdn_sec_tc"));
                boolean residue = false;
                for (String rn : remain.keySet()) {
                    if (!waf.contains(rn.toLowerCase(Locale.US))) { residue = true; break; }
                }
                if (residue) {
                    boolean isHttps = normOrigin.startsWith("https://");
                    for (Map.Entry<String, String> le : liveBefore.entrySet()) {
                        cm.setCookie(normOrigin, le.getKey() + "=" + le.getValue()
                                + "; Path=/; Max-Age=2592000" + (isHttps ? "; Secure" : ""));
                    }
                    awaitCookieManagerBarrier(cm, normOrigin);
                    MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cookie-blank", normOrigin, 0,
                            "清 live 后仍有残留，已回滚 live/act 且未删目标快照", false);
                    return false;
                }
                // 保留目标账号快照作回滚备份：live 已清空防串号，
                // 快照在 vault 不参与登录页；重登成功后 save 覆盖，
                // 超时/失败切回本账号时 ensure 补齐恢复旧会话。
                // ckblank 标记区分「主动清空待回滚」与日常补齐，
                // 回滚时放行 refresh cookie 全量回填。
                return sp.edit()
                        .putString("ckblank|" + normOrigin + "|" + targetAcctKey,
                                String.valueOf(System.currentTimeMillis()))
                        .putString(activeOriginAcctKey(normOrigin), targetAcctKey)
                        .commit();
            } catch (Exception e) {
                return false;
            }
        }
    }

    private boolean clearAcctCookieSnapshot(String origin, String acctKey) {
        if (origin == null || origin.length() == 0
                || !MirrorNativeKit.isValidAcctKey(acctKey)) return false;
        String normOrigin = MirrorNativeKit.originOfUrl(origin);
        if (normOrigin.length() == 0) return false;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String curActive = sp.getString(activeOriginAcctKey(normOrigin), null);
                SharedPreferences.Editor ed = sp.edit().remove(acctCookieKey(normOrigin, acctKey))
                        .remove("ckp|" + normOrigin + "|" + acctKey)
                        .remove("cka|" + normOrigin + "|" + acctKey)
                        .remove("ckblank|" + normOrigin + "|" + acctKey);
                // Keep __oauth__:<acctKey> intact so GitHub/OAuth session snapshots survive station session resets
                if (acctKey.equals(curActive)) {
                    ed.remove(activeOriginAcctKey(normOrigin));
                    bumpOriginSessionGeneration(normOrigin);
                    clearWebViewCookiesForOrigin(normOrigin);
                }
                return ed.commit();
            } catch (Exception ignored) {}
        }
        return false;
    }

    private String getAcctCookieHeader(String url, String acctKey) {
        if (!MirrorNativeKit.isValidAcctKey(acctKey)) return null;
        String origin = originOfUrl(url);
        if (origin == null || origin.length() == 0) return null;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String encRaw = sp.getString(acctCookieKey(origin, acctKey), null);
                String raw = MirrorNativeKit.decryptAndMigratePref(
                        this, sp, acctCookieKey(origin, acctKey), encRaw);
                String curActive = sp.getString(activeOriginAcctKey(origin), null);
                boolean anySiblingSaved = false;
                try {
                    String pfx = "ck|" + origin + "|";
                    Map<String, ?> allEntries = sp.getAll();
                    if (allEntries != null) {
                        for (Map.Entry<String, ?> ent : allEntries.entrySet()) {
                            String ek = ent.getKey();
                            if (ek != null && ek.startsWith(pfx) && !ek.equals(acctCookieKey(origin, acctKey))) {
                                Object ev = ent.getValue();
                                if (ev instanceof String && ((String) ev).length() > 2) {
                                    anySiblingSaved = true;
                                    break;
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {}
                boolean isPrimaryAcct = acctKey != null && !acctKey.contains("__") && (!acctKey.contains(":") || acctKey.endsWith(":default"));
                if ((raw == null || raw.length() <= 2) && !anySiblingSaved
                        && ((curActive != null && acctKey.equals(curActive)) || (curActive == null && isPrimaryAcct))) {
                    String cmCookie = CookieManager.getInstance().getCookie(url);
                    if (cmCookie != null && cmCookie.length() > 0) {
                        saveOriginCookieSnapshot(this, origin, acctKey);
                        return cmCookie;
                    }
                    return null;
                }
                // prepareBlank 后正处于重登校验窗口（vault 存的是事前备份，CM 存的是刚登录的新会话）：
                // 严禁把事前备份的陈旧 Cookie 混入校验请求导致 verify 失败或服务端踢下线。
                if (curActive != null && acctKey.equals(curActive)
                        && sp.contains("ckblank|" + origin + "|" + acctKey)) {
                    String cmLive = CookieManager.getInstance().getCookie(url);
                    return (cmLive != null && cmLive.length() > 0) ? cmLive : null;
                }
                if (raw == null || raw.length() <= 2) return null;
                JSONObject obj = new JSONObject(raw);
                LinkedHashMap<String, String> merged = new LinkedHashMap<String, String>();
                Iterator<String> it = obj.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    String v = obj.optString(k, "");
                    if (k != null && k.length() > 0) merged.put(k, v);
                }
                if (curActive != null && acctKey.equals(curActive)) {
                    parseCookieStringIntoMap(CookieManager.getInstance().getCookie(url), merged);
                }
                StringBuilder sb = new StringBuilder();
                for (Map.Entry<String, String> me : merged.entrySet()) {
                    if (sb.length() > 0) sb.append("; ");
                    sb.append(me.getKey()).append("=").append(me.getValue());
                }
                return sb.length() > 0 ? sb.toString() : null;
            } catch (Exception ignored) {
                return null;
            }
        }
    }

    private static boolean isSetCookieExpired(String sc, String val) {
        if (val == null || val.length() == 0) return true;
        String[] attrs = sc.split(";");
        for (int i = 1; i < attrs.length; i++) {
            String attr = attrs[i].trim();
            int eq = attr.indexOf('=');
            if (eq <= 0) continue;
            String ak = attr.substring(0, eq).trim().toLowerCase(Locale.US);
            String av = attr.substring(eq + 1).trim();
            if ("max-age".equals(ak)) {
                try {
                    if (Long.parseLong(av) <= 0L) return true;
                } catch (Exception ignored) {}
            } else if ("expires".equals(ak)) {
                String[] fmts = new String[]{
                        "EEE, dd MMM yyyy HH:mm:ss zzz",
                        "EEE, dd-MMM-yyyy HH:mm:ss zzz",
                        "EEE, dd MMM yy HH:mm:ss zzz"
                };
                for (String fmt : fmts) {
                    try {
                        SimpleDateFormat sdf = new SimpleDateFormat(fmt, Locale.US);
                        sdf.setTimeZone(TimeZone.getTimeZone("GMT"));
                        Date d = sdf.parse(av);
                        if (d != null) {
                            if (d.getTime() <= System.currentTimeMillis()) return true;
                            break;
                        }
                    } catch (Exception ignored) {}
                }
            }
        }
        return false;
    }

    private void mergeAcctSetCookies(String url, String acctKey, List<String> setCookies) {
        if (setCookies == null || setCookies.isEmpty()
                || !MirrorNativeKit.isValidAcctKey(acctKey)) return;
        String origin = originOfUrl(url);
        if (origin == null || origin.length() == 0) return;
        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
            try {
                SharedPreferences sp = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                String encRaw = sp.getString(acctCookieKey(origin, acctKey), null);
                String raw = MirrorNativeKit.decryptAndMigratePref(
                        this, sp, acctCookieKey(origin, acctKey), encRaw);
                JSONObject obj = (raw != null && raw.length() > 2) ? new JSONObject(raw) : new JSONObject();
                JSONObject attrs = loadCookieAttrs(this, sp, origin, acctKey);
                String curActive = sp.getString(activeOriginAcctKey(origin), null);
                boolean mirrorToCm = (curActive == null || curActive.length() == 0 || acctKey.equals(curActive));
                CookieManager cm = mirrorToCm ? CookieManager.getInstance() : null;
                boolean changed = false;
                for (String sc : setCookies) {
                    if (sc == null || sc.length() == 0) continue;
                    if (cm != null) cm.setCookie(url, sc);
                    String firstSeg = sc.split(";", 2)[0];
                    int eq = firstSeg.indexOf('=');
                    if (eq <= 0) continue;
                    String name = firstSeg.substring(0, eq).trim();
                    String val = firstSeg.substring(eq + 1).trim();
                    if (isSetCookieExpired(sc, val)) {
                        obj.remove(name);
                        attrs.remove(name);
                    } else {
                        obj.put(name, val);
                        attrs.put(name, parseSetCookieAttrs(sc));
                    }
                    changed = true;
                }
                if (changed) {
                    sp.edit().putString(acctCookieKey(origin, acctKey), MirrorNativeKit.encryptPrefValue(this, obj.toString()))
                            .putString("cka|" + origin + "|" + acctKey, MirrorNativeKit.encryptPrefValue(this, attrs.toString()))
                            .commit();
                    if (cm != null) awaitCookieManagerBarrier(cm, origin);
                }
            } catch (Exception ignored) {}
        }
    }

    private void cancelAllWebFetchInternal() {
        while (!webFetchQueue.isEmpty()) {
            String[] qItem = webFetchQueue.poll();
            if (qItem != null && qItem.length > 4 && qItem[4] != null) {
                deliverHttpResult(qItem[4], "{\"status\":0,\"error\":\"cancelled\"}");
            }
        }
        for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
            String cb = webFetchCurrents[i];
            String[] pend = webFetchPendingReq[i];
            webFetchCurrents[i] = null;
            webFetchCurrentUrls[i] = null;
            webFetchNonces[i] = null;
            webFetchLoading[i] = false;
            webFetchPendingReq[i] = null;
            if (webFetchViews[i] != null) {
                try { webFetchViews[i].stopLoading(); } catch (Exception ignored) {}
            }
            if (cb != null) {
                deliverHttpResult(cb, "{\"status\":0,\"error\":\"cancelled\"}");
            }
            if (pend != null && pend.length > 4 && pend[4] != null && !pend[4].equals(cb)) {
                deliverHttpResult(pend[4], "{\"status\":0,\"error\":\"cancelled\"}");
            }
        }
    }

    private final java.util.concurrent.atomic.AtomicLong httpCancelEpoch = new java.util.concurrent.atomic.AtomicLong(0L);
    private final ConcurrentHashMap<String, Long> httpBatchCancelEpochs = new ConcurrentHashMap<String, Long>();
    private volatile ThreadPoolExecutor httpPoolRef = null;
    /* 批一: 排队取消注册表。此前只扫 httpPool 队列, wsIoPool 排队的
       httpRequestFull(付费聊天)、pool 排队的连接器/WebDAV/搜索等
       普通 Runnable 点停止后照样执行。所有可取消网络任务构造时
       注册、终局注销, 取消遍历注册表与所在池无关。 */
    private final java.util.Set<CancellableHttpTask> pendingHttpTasks =
            java.util.Collections.newSetFromMap(new ConcurrentHashMap<CancellableHttpTask, Boolean>());

    private abstract class CancellableHttpTask implements Runnable {
        final String taskType, batchId; final long submitEpoch;
        private final AtomicInteger runState = new AtomicInteger(0);
        private final AtomicBoolean notified = new AtomicBoolean(false);
        CancellableHttpTask(String taskType, String batchId, long submitEpoch) {
            this.taskType = taskType == null ? "http" : taskType;
            this.batchId = batchId == null ? "" : batchId;
            this.submitEpoch = submitEpoch;
            pendingHttpTasks.add(this);
        }
        boolean matchesCancel(String targetType, String targetBatch) {
            if (targetType != null && targetType.length() > 0 && !targetType.equals(this.taskType)) return false;
            if (targetBatch != null && targetBatch.length() > 0 && !targetBatch.equals(this.batchId)) return false;
            return true;
        }
        boolean isCancelledByEpoch() {
            if (httpCancelEpoch.get() != submitEpoch) return true;
            if (batchId.length() > 0) { Long be = httpBatchCancelEpochs.get(batchId); if (be != null && be.longValue() >= submitEpoch) return true; }
            return runState.get() == 2;
        }
        void notifyCancelledOnce() { pendingHttpTasks.remove(this); if (notified.compareAndSet(false, true)) { try { onCancelled(); } catch (Exception ignored) {} } }
        boolean cancelIfPending() { if (runState.compareAndSet(0, 2)) { notifyCancelledOnce(); return true; } return false; }
        boolean claimForRun() {
            if (isCancelledByEpoch()) { runState.compareAndSet(0, 2); notifyCancelledOnce(); return false; }
            if (!runState.compareAndSet(0, 1)) return false;
            if (isCancelledByEpoch()) { runState.set(2); notifyCancelledOnce(); return false; }
            return true;
        }
        boolean markDelivered() { return notified.compareAndSet(false, true); }
        abstract void onCancelled();
        abstract void runHttp();
        @Override public final void run() {
            if (!claimForRun()) return;
            pendingHttpTasks.remove(this);
            runHttp();
        }
    }

    private void cancelHttpTasksInternal(final String targetType, final String targetBatch) {
        final String effType = (targetType == null || targetType.length() == 0) ? "http" : targetType;
        if (targetBatch != null && targetBatch.length() > 0) {
            long nowEpoch = httpCancelEpoch.get();
            httpBatchCancelEpochs.put(targetBatch, nowEpoch);
            // R-28: purge entries older than the global epoch and cap the
            // map so batch ids cannot grow it without bound.
            java.util.Iterator<Map.Entry<String, Long>> bit =
                    httpBatchCancelEpochs.entrySet().iterator();
            while (bit.hasNext()) {
                Map.Entry<String, Long> be = bit.next();
                if (be.getValue() != null && be.getValue().longValue() < nowEpoch) bit.remove();
            }
            if (httpBatchCancelEpochs.size() > 256) httpBatchCancelEpochs.clear();
        } else httpCancelEpoch.incrementAndGet();
        java.util.ArrayList<CancellableHttpTask> toCancel = new java.util.ArrayList<CancellableHttpTask>();
        for (CancellableHttpTask ct : pendingHttpTasks) {
            if (ct.matchesCancel(effType, targetBatch)) toCancel.add(ct);
        }
        ThreadPoolExecutor ex = httpPoolRef;
        for (CancellableHttpTask ct : toCancel) {
            if (ex != null) ex.getQueue().remove(ct);
            ct.cancelIfPending();
        }
        if (targetBatch == null || targetBatch.length() == 0) {
            try { WorkspaceKit.cancelAllStreams(); } catch (Throwable ignored) {}
        }
        // All native HTTP requests run inside RustCoreBridge tokio pool and are cancelled below.
        if (targetBatch == null || targetBatch.length() == 0) {
            RustCoreBridge.httpCancelAll();
            runOnUiThread(new Runnable() { @Override public void run() { cancelAllWebFetchInternal(); } });
        } else {
            RustCoreBridge.httpCancelBatch(targetBatch);
        }
    }
    private void cancelAllHttpInternal() { cancelHttpTasksInternal("http", null); }

    /* v3.9.33 webFetch 3-slot parallel pool: strict origin verification,
     * about:blank filtering, and cache invalidation on session clear. */
    private static final int WEB_FETCH_POOL_SIZE = 3;
    private final WebView[] webFetchViews = new WebView[WEB_FETCH_POOL_SIZE];
    private final String[] webFetchOrigins = new String[WEB_FETCH_POOL_SIZE];
    private final boolean[] webFetchLoading = new boolean[WEB_FETCH_POOL_SIZE];
    private final String[] webFetchCurrents = new String[WEB_FETCH_POOL_SIZE];
    private final String[] webFetchCurrentUrls = new String[WEB_FETCH_POOL_SIZE];
    private final String[] webFetchNonces = new String[WEB_FETCH_POOL_SIZE];
    private final String[][] webFetchPendingReq = new String[WEB_FETCH_POOL_SIZE][];
    private final long[] webFetchCurrentGens = new long[WEB_FETCH_POOL_SIZE];
    private final ArrayDeque<String[]> webFetchQueue = new ArrayDeque<String[]>();
    private final Handler uiHandler = new Handler(Looper.getMainLooper());

    public class WebFetchSink {
        @JavascriptInterface
        public void report(final String nonce, final String callbackId, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null) return;
                    int matchedSlot = -1;
                    String reqUrl = "";
                    String matchedOrigin = null;
                    long matchedGen = -1L;
                    for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
                        if (callbackId.equals(webFetchCurrents[i]) && nonce.equals(webFetchNonces[i])) {
                            matchedSlot = i;
                            reqUrl = webFetchCurrentUrls[i] != null ? webFetchCurrentUrls[i] : "";
                            matchedOrigin = webFetchOrigins[i];
                            matchedGen = webFetchCurrentGens[i];
                            webFetchCurrents[i] = null;
                            webFetchCurrentUrls[i] = null;
                            webFetchNonces[i] = null;
                            break;
                        }
                    }
                    if (matchedSlot < 0) return;
                    if (currentGenStale(matchedOrigin, matchedGen)) {
                        deliverHttpResult(callbackId,
                                "{\"status\":0,\"error\":\"session switched\"}");
                        pumpWebFetch();
                        return;
                    }
                    final String fReqUrl = reqUrl;
                    final String fPayload = payload;
                    if (museBridge != null) {
                        museBridge.pool.execute(new Runnable() {
                            @Override public void run() {
                                try {
                                    JSONObject j = new JSONObject(fPayload);
                                    int st = j.optInt("status", 0);
                                    if (st == 0) {
                                        String err = j.optString("error", "webfetch failed");
                                        if (!"cancelled".equals(err)) {
                                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webfetch", fReqUrl, 0, err, false);
                                        }
                                    } else if (st == 400 || st == 401 || st == 403 || st == 408 || st == 429 || st >= 500) {
                                        String errBody = j.optString("body", "");
                                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, st >= 500 ? "ERR" : "WARN", "webfetch", fReqUrl, st,
                                                "HTTP " + st + "（响应体已省略 len=" + errBody.length() + "）", false);
                                    }
                                } catch (Exception ignored) {}
                            }
                        });
                    }
                    deliverHttpResult(callbackId, payload);
                    pumpWebFetch();
                }
            });
        }
    }

    // ---- R-08/R-11 off-screen queue generation + deadline infrastructure ----
    // Queue item layouts (deadline/gen appended, existing indexes unchanged):
    //   webFetch [url, method, headers, body, cb, deadlineMs, gen]
    //   webAct   [url, cb, hint, deadlineMs, gen]
    //   webLs    [url, op, pairs, cb, deadlineMs, gen, seq]
    //   webCopy  [url, cb, deadlineMs, gen]
    //   webLogin [url, cb, vaultKeyOrNull, deadlineMs, gen]
    /* 批二·离屏队列 TTL 迟到副作用：旧 TTL(180s/120s/90s)远超 JS 预算
       (webFetch≤~24.5s/webAct 70s/webCopy 60s)，排队项在 JS 已超时
       放弃后才开跑，签到点击/登录/清存储等副作用迟到发生。改为
       「最迟开跑」期限 = JS 预算 - 最小执行余量；过期项在 pump
       直接回 queue timeout，永不执行。JS 超时另走 offscreenCancel
       主动摘除排队项（双保险）。
       webLogin 同口径（B P2 对齐）：JS 预算 = 90s 无进度超时
       (armTimer/armPwTimer 首臂) + 进度续期、240s 总上限硬顶，计时
       从 JS 门内调用桥时起（排队等待在 JS 门里、不耗此预算）。故
       原生队列 TTL = 90s - 45s 最小执行/首进度余量 = 45s：超过
       45s 才轮到的项，JS 至多剩 45s 就放弃并 offscreenCancel，
       迟到开跑只会产生 JS 已放弃的登录副作用。旧值 300s 远超
       90/240s 预算（且与批量签到 5 分钟 batchDeadlineAt 只是数字
       巧合——那是 JS 批量级 deadline，管整批收口，与单项原生队列
       TTL 无关，本改动不触碰其语义）。 */
    private static final long WEB_FETCH_QUEUE_TTL_MS = 20000L;
    private static final long WEB_ACT_QUEUE_TTL_MS = 45000L;
    private static final long WEB_LS_QUEUE_TTL_MS = 15000L;
    private static final long WEB_COPY_QUEUE_TTL_MS = 30000L;
    private static final long WEB_LOGIN_QUEUE_TTL_MS = 45000L;
    private static final int WEB_FETCH_QUEUE_CAP = 128;
    private static final int WEB_ACT_QUEUE_CAP = 128;
    private static final int WEB_LS_QUEUE_CAP = 64;
    private static final int WEB_COPY_QUEUE_CAP = 32;
    private static final int WEB_LOGIN_QUEUE_CAP = 32;

    private static long queueItemLong(String[] item, int idx, long fallback) {
        if (item == null || idx < 0 || idx >= item.length || item[idx] == null) return fallback;
        try { return Long.parseLong(item[idx]); } catch (Exception e) { return fallback; }
    }

    /* 批二: JS 超时/放弃后主动取消的离屏回调集。pump 开跑前复核,
       被取消的排队项永不执行(防迟到副作用); 集合定期清理防泄漏。 */
    private final java.util.Set<String> cancelledOffscreenCbs =
            java.util.Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    /** 0 = runnable, 1 = queue deadline expired, 2 = session generation changed. */
    private int queueItemStaleState(String[] item, int deadlineIdx, int genIdx) {
        return queueItemStaleState(item, deadlineIdx, genIdx, -1);
    }
    private int queueItemStaleState(String[] item, int deadlineIdx, int genIdx, int cbIdx) {
        if (item == null || item.length == 0) return 1;
        if (cbIdx >= 0 && cbIdx < item.length && item[cbIdx] != null
                && cancelledOffscreenCbs.remove(item[cbIdx])) return 1;
        long deadline = queueItemLong(item, deadlineIdx, Long.MAX_VALUE);
        if (System.currentTimeMillis() > deadline) return 1;
        long gen = queueItemLong(item, genIdx, -1L);
        String origin = originOfUrl(item[0]);
        if (gen >= 0L && origin.length() > 0 && gen != originSessionGeneration(origin)) return 2;
        return 0;
    }

    private void removeQueuedOffscreen(ArrayDeque<String[]> q, int cbIdx,
                                       String callbackId, int kind) {
        int qn = q.size();
        for (int k = 0; k < qn; k++) {
            String[] item = q.poll();
            if (item == null) break;
            if (item.length > cbIdx && callbackId.equals(item[cbIdx])) {
                cancelledOffscreenCbs.remove(callbackId);
                if (kind == 0) deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"cancelled\"}");
                else if (kind == 1) deliverWebActResult(callbackId, "{\"cancelled\":true,\"preClick\":true,\"error\":\"cancelled\"}");
                else if (kind == 2) {
                    deliverWebLsResult(callbackId, "{\"error\":\"cancelled\"}");
                    long seq = queueItemLong(item, 6, -1L);
                    if (seq == webLsNextSeqToRun) { webLsNextSeqToRun++; pumpWebLs(); }
                }
                else if (kind == 3) deliverWebCopyResult(callbackId, "{\"ok\":false,\"rows\":false,\"reason\":\"cancelled\"}");
                else deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"skipped\"}");
            } else {
                q.add(item);
            }
        }
    }

    private boolean currentGenStale(String origin, long gen) {
        return gen >= 0L && origin != null && origin.length() > 0
                && gen != originSessionGeneration(origin);
    }

    private void destroyWebFetchSlotView(int slot) {
        WebView dead = webFetchViews[slot];
        webFetchViews[slot] = null;
        if (dead != null) {
            try {
                if (dead.getParent() instanceof ViewGroup) {
                    ((ViewGroup) dead.getParent()).removeView(dead);
                }
                dead.stopLoading();
                dead.destroy();
            } catch (Exception ignored) {}
        }
    }

    /**
     * R-08: invalidate queued and in-flight work for an origin across all
     * five off-screen queues. Runs on the UI thread; generation checks in
     * pumps/sinks cover the window before this runnable executes.
     */
    private void invalidateAllOffscreenOrigin(final String origin) {
        final String norm = MirrorNativeKit.originOfUrl(origin);
        if (norm.length() == 0) return;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                // webFetch queue + slots (including parked idle slots whose
                // page still holds the old account's DOM/storage).
                int qn = webFetchQueue.size();
                for (int k = 0; k < qn; k++) {
                    String[] item = webFetchQueue.poll();
                    if (item == null) break;
                    if (norm.equals(originOfUrl(item[0]))) {
                        if (item.length > 4 && item[4] != null) {
                            deliverHttpResult(item[4],
                                    "{\"status\":0,\"error\":\"session switched\"}");
                        }
                    } else {
                        webFetchQueue.add(item);
                    }
                }
                for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
                    if (!norm.equals(webFetchOrigins[i])) continue;
                    String cb = webFetchCurrents[i];
                    String[] pend = webFetchPendingReq[i];
                    webFetchCurrents[i] = null;
                    webFetchCurrentUrls[i] = null;
                    webFetchNonces[i] = null;
                    webFetchLoading[i] = false;
                    webFetchPendingReq[i] = null;
                    webFetchOrigins[i] = null;
                    destroyWebFetchSlotView(i);
                    if (cb != null) {
                        deliverHttpResult(cb, "{\"status\":0,\"error\":\"session switched\"}");
                    }
                    if (pend != null && pend.length > 4 && pend[4] != null && !pend[4].equals(cb)) {
                        deliverHttpResult(pend[4],
                                "{\"status\":0,\"error\":\"session switched\"}");
                    }
                }
                // webAct queue + slots
                qn = webActQueue.size();
                for (int k = 0; k < qn; k++) {
                    String[] item = webActQueue.poll();
                    if (item == null) break;
                    if (norm.equals(originOfUrl(item[0]))) {
                        if (item.length > 1 && item[1] != null) {
                            deliverWebActResult(item[1],
                                    "{\"cancelled\":true,\"preClick\":true,\"error\":\"session switched\"}");
                        }
                    } else {
                        webActQueue.add(item);
                    }
                }
                for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
                    if (webActCurrents[i] == null || !norm.equals(webActOrigins[i])) continue;
                    String cb = webActCurrents[i];
                    if (webActEvalTasks[i] != null) {
                        uiHandler.removeCallbacks(webActEvalTasks[i]);
                        webActEvalTasks[i] = null;
                    }
                    boolean wasInjected = webActInjected[i];
                    webActCurrents[i] = null;
                    webActNonces[i] = null;
                    webActOrigins[i] = null;
                    webActHints[i] = null;
                    webActInjected[i] = false;
                    detachWebActSlot(i);
                    deliverWebActResult(cb, wasInjected
                            ? "{\"cancelled\":true,\"error\":\"session switched\"}"
                            : "{\"cancelled\":true,\"preClick\":true,\"error\":\"session switched\"}");
                }
                // webLs queue + current
                qn = webLsQueue.size();
                java.util.HashSet<Long> removedLsSeqs = new java.util.HashSet<Long>();
                for (int k = 0; k < qn; k++) {
                    String[] item = webLsQueue.poll();
                    if (item == null) break;
                    if (norm.equals(originOfUrl(item[0]))) {
                        removedLsSeqs.add(queueItemLong(item, 6, -1L));
                        if (item.length > 3 && item[3] != null) {
                            deliverWebLsResult(item[3], "{\"error\":\"session switched\"}");
                        }
                    } else {
                        webLsQueue.add(item);
                    }
                }
                while (removedLsSeqs.contains(webLsNextSeqToRun)) webLsNextSeqToRun++;
                if (webLsCurrent != null && norm.equals(webLsCurrentOrigin)) {
                    String cb = webLsCurrent;
                    webLsCurrent = null;
                    webLsNonce = null;
                    webLsExpectedOrigin = "";
                    webLsOp = "";
                    webLsPairs = "";
                    if (webLsView != null) {
                        try { webLsView.stopLoading(); webLsView.loadUrl("about:blank"); }
                        catch (Exception ignored) {}
                    }
                    deliverWebLsResult(cb, "{\"error\":\"session switched\"}");
                }
                // webCopy queue + current
                qn = webCopyQueue.size();
                for (int k = 0; k < qn; k++) {
                    String[] item = webCopyQueue.poll();
                    if (item == null) break;
                    if (norm.equals(originOfUrl(item[0]))) {
                        if (item.length > 1 && item[1] != null) {
                            deliverWebCopyResult(item[1],
                                    "{\"ok\":false,\"rows\":false,\"reason\":\"session-switched\"}");
                        }
                    } else {
                        webCopyQueue.add(item);
                    }
                }
                if (webCopyCurrent != null && norm.equals(webCopyCurrentOrigin)) {
                    String cb = webCopyCurrent;
                    if (webCopyEvalTask != null) {
                        uiHandler.removeCallbacks(webCopyEvalTask);
                        webCopyEvalTask = null;
                    }
                    webCopyCurrent = null;
                    webCopyNonce = null;
                    if (webCopyView != null) {
                        try { webCopyView.stopLoading(); webCopyView.loadUrl("about:blank"); }
                        catch (Exception ignored) {}
                    }
                    deliverWebCopyResult(cb,
                            "{\"ok\":false,\"rows\":false,\"reason\":\"session-switched\"}");
                }
                // webLogin queue + current
                qn = webLoginQueue.size();
                for (int k = 0; k < qn; k++) {
                    String[] item = webLoginQueue.poll();
                    if (item == null) break;
                    if (norm.equals(originOfUrl(item[0]))) {
                        if (item.length > 1 && item[1] != null) {
                            deliverWebLoginResult(item[1],
                                    "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                        }
                    } else {
                        webLoginQueue.add(item);
                    }
                }
                if (webLoginCurrent != null && norm.equals(webLoginCurrentOrigin)) {
                    String cb = webLoginCurrent;
                    if (webLoginEvalTask != null) {
                        uiHandler.removeCallbacks(webLoginEvalTask);
                        webLoginEvalTask = null;
                    }
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    detachWebLoginView();
                    deliverWebLoginResult(cb,
                            "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                }
                pumpWebFetch();
                pumpWebAct();
                pumpWebLs();
                pumpWebCopy();
                pumpWebLogin();
            }
        });
    }

    private boolean isWebFetchOriginBusy(String origin) {
        if (origin == null || origin.length() == 0) return false;
        for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
            if ((webFetchCurrents[i] != null || webFetchLoading[i]) && origin.equals(webFetchOrigins[i])) {
                return true;
            }
        }
        return false;
    }

    private static String safeJsonObjectPayload(String payload) {
        return MirrorNativeKit.safeJsonObjectPayload(payload);
    }

    /** 分享接口预置域名（与 web 19-community.js COMMUNITY_DEFAULT_API_BASE
        同一精确 host，改一处同步另一处）。它不在用户配置站点名单里，
        此前首跳不放行私网/假 IP 解析：手机 DNS 回 v6 假 IP/ULA/CGNAT/
        NAT64 时 Rust 整单安全拦截，站点能通、分享全挂。精确 host 首跳
        按用户配置站同口径放行；重定向跳仍走严格校验。 */
    private static boolean isCommunityApiHost(String host) {
        return host != null && "adcc-ai-01-d8g5w0y0t00839d57-1539708611.ap-shanghai.app.tcloudbase.com"
                .equals(host.trim().toLowerCase(Locale.US));
    }

    private void deliverHttpResult(final String callbackId, final String payload) {
        final String safePayload = safeJsonObjectPayload(payload);
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museHttpResult && window.__museHttpResult("
                                    + JSONObject.quote(callbackId) + ", " + safePayload + ")",
                            null);
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    static void hardenRemoteWebSettings(WebSettings s) {
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
    }

    private static final Pattern OFFSCREEN_BLOCK_EXT_RE = Pattern.compile(
            "\\.(png|jpe?g|gif|webp|avif|ico|bmp|mp4|webm|ogg|mp3|wav|m4a)(?:[?#]|$)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern OFFSCREEN_BLOCK_MEDIA_RE = Pattern.compile(
            "\\.(mp4|webm|ogg|mp3|wav|m4a)(?:[?#]|$)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern OFFSCREEN_BLOCK_HOST_RE = Pattern.compile(
            "(?:^|\\.)(google-analytics\\.com|googletagmanager\\.com|doubleclick\\.net|clarity\\.ms|hm\\.baidu\\.com|sentry\\.io|hotjar\\.com|mixpanel\\.com|segment\\.io|umami\\.is)$",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern OFFSCREEN_ALLOW_CHALLENGE_RE = Pattern.compile(
            "(cloudflare|turnstile|hcaptcha|recaptcha|captcha|arkoselabs|geetest|github\\.com|linux\\.do|telegram\\.org|t\\.me)",
            Pattern.CASE_INSENSITIVE);

    private static WebResourceResponse maybeBlockOffscreenResource(WebResourceRequest req) {
        return maybeBlockOffscreenResource(req, false);
    }

    static WebResourceResponse maybeBlockOffscreenResource(WebResourceRequest req, boolean allowImages) {
        if (req == null) return null;
        Uri u = req.getUrl();
        if (u == null) return null;
        // N-03: block private/local hosts for main-frame redirects and
        // subresources alike (shouldOverrideUrlLoading is not called for
        // server redirects). Public cross-origin OAuth hosts stay allowed.
        String navScheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
        if (("http".equals(navScheme) || "https".equals(navScheme))
                && WorkspaceKit.isDisallowedHostLiteral(u.getHost())) {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null,
                    new ByteArrayInputStream(new byte[0]));
        }
        if (req.isForMainFrame()) return null;
        String urlStr = u.toString();
        if (OFFSCREEN_ALLOW_CHALLENGE_RE.matcher(urlStr).find()) return null;
        String host = u.getHost();
        if (host != null && OFFSCREEN_BLOCK_HOST_RE.matcher(host).find()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Blocked", null, new ByteArrayInputStream(new byte[0]));
        }
        String path = u.getPath();
        Pattern extRe = allowImages ? OFFSCREEN_BLOCK_MEDIA_RE : OFFSCREEN_BLOCK_EXT_RE;
        if (path != null && extRe.matcher(path).find()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Blocked", null, new ByteArrayInputStream(new byte[0]));
        }
        return null;
    }

    private void ensureWebFetchSlot(final int slot) {
        if (webFetchViews[slot] != null) return;
        WebView wv = new WebView(this);
        WebSettings s = wv.getSettings();
        hardenRemoteWebSettings(s);
        s.setBlockNetworkImage(true);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(wv, true);
        wv.addJavascriptInterface(new WebFetchSink(), "MuseWebFetchSink");
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                WebResourceResponse blocked = maybeBlockOffscreenResource(req);
                return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req != null ? req.getUrl() : null;
                return u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                        || WorkspaceKit.isDisallowedHostLiteral(u.getHost());
            }
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "webfetch:" + slot, 0,
                        "离屏拉取 WebView 渲染进程退出 didCrash=" + crashed, true);
                WebView dead = webFetchViews[slot];
                webFetchViews[slot] = null;
                if (dead != null) {
                    try {
                        if (dead.getParent() instanceof ViewGroup) ((ViewGroup) dead.getParent()).removeView(dead);
                        dead.destroy();
                    } catch (Exception ignored) {}
                }
                String cb = webFetchCurrents[slot];
                String[] pend = webFetchPendingReq[slot];
                webFetchCurrents[slot] = null;
                webFetchCurrentUrls[slot] = null;
                webFetchNonces[slot] = null;
                webFetchOrigins[slot] = null;
                webFetchLoading[slot] = false;
                webFetchPendingReq[slot] = null;
                if (cb != null) deliverHttpResult(cb, "{\"status\":0,\"error\":\"render process gone\"}");
                if (pend != null && pend.length > 4 && pend[4] != null && !pend[4].equals(cb)) {
                    deliverHttpResult(pend[4], "{\"status\":0,\"error\":\"render process gone\"}");
                }
                pumpWebFetch();
                return true;
            }
            @Override
            public void onPageFinished(WebView v, String u) {
                if (!webFetchLoading[slot]) return;
                if (u == null || u.startsWith("about:")) return;
                String expectedOrigin = webFetchOrigins[slot];
                if (expectedOrigin != null && expectedOrigin.length() > 0 && !expectedOrigin.equals(originOfUrl(u))) {
                    return;
                }
                webFetchLoading[slot] = false;
                String[] req = webFetchPendingReq[slot];
                webFetchPendingReq[slot] = null;
                if (req != null) {
                    execWebFetchOnSlot(slot, req);
                } else {
                    pumpWebFetch();
                }
            }
            private void handleFetchMainError() {
                if (webFetchLoading[slot]) {
                    webFetchLoading[slot] = false;
                    webFetchOrigins[slot] = null;
                    String[] failed = webFetchPendingReq[slot];
                    webFetchPendingReq[slot] = null;
                    if (failed != null) {
                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webfetch", failed[0], 0, "离屏页加载失败 (webfetch page error)", false);
                        deliverHttpResult(failed[4], "{\"status\":0,\"error\":\"webfetch page error\"}");
                    }
                    pumpWebFetch();
                }
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                handleFetchMainError();
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                if (Build.VERSION.SDK_INT >= 23) return;
                handleFetchMainError();
            }
            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : webFetchOrigins[slot];
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webfetch-ssl", u, 0, "离屏拉取 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
                if (webFetchLoading[slot]) {
                    handleFetchMainError();
                } else if (webFetchCurrents[slot] != null) {
                    String cb = webFetchCurrents[slot];
                    webFetchCurrents[slot] = null;
                    webFetchCurrentUrls[slot] = null;
                    webFetchNonces[slot] = null;
                    webFetchOrigins[slot] = null;
                    deliverHttpResult(cb, "{\"status\":0,\"error\":\"webfetch ssl error\"}");
                    pumpWebFetch();
                }
            }
        });
        webFetchViews[slot] = wv;
    }

    private static String originOfUrl(String url) {
        return MirrorNativeKit.originOfUrl(url);
    }

    private static final String WEBFETCH_SCAN_USER_JS =
            "function scanUser(){try{function walkU(o,d,k){if(!o||typeof o!=='object'||d>3)return '';"
            + "var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid!==undefined&&o.uid!==null&&o.uid!==''?o.uid:(o.user_id!==undefined&&o.user_id!==null&&o.user_id!==''?o.user_id:''));"
            + "if(uid!==''&&(k==='auth_user'||k==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined||o.points!==undefined||o.credits!==undefined))return JSON.stringify(o);"
            + "if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<24;i++){var v=o[ks[i]];if(v&&typeof v==='object'){var r=walkU(v,d+1,ks[i]);if(r)return r;}}}return '';}"
            + "var keys=['auth_user','user'];try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}"
            + "for(var j=0;j<keys.length;j++){var v='';try{v=localStorage.getItem(keys[j])||'';}catch(e){}if(!v)continue;"
            + "var o=null;try{o=JSON.parse(v);}catch(e){}var u=walkU(o,0,keys[j]);if(u)return u;}"
            + "return localStorage.getItem('auth_user')||localStorage.getItem('user')||'';}catch(e){return '';}}";

    private void execWebFetchOnSlot(final int slot, final String[] req) {
        final String cbId = req[4];
        if (currentGenStale(originOfUrl(req[0]), queueItemLong(req, 6, -1L))) {
            deliverHttpResult(cbId, "{\"status\":0,\"error\":\"session switched\"}");
            pumpWebFetch();
            return;
        }
        final String nonce = genNonce();
        webFetchCurrents[slot] = cbId;
        webFetchCurrentUrls[slot] = req[0];
        webFetchNonces[slot] = nonce;
        webFetchCurrentGens[slot] = queueItemLong(req, 6, -1L);
        String js = "(function(__NONCE__,__CB__,__URL__,__METHOD__,__HDRS__,__BODY__){"
                + "function send(o){try{MuseWebFetchSink.report(__NONCE__,__CB__,JSON.stringify(o));}catch(e){}}"
                + WEBFETCH_SCAN_USER_JS
                + "var h={};try{h=JSON.parse(__HDRS__);}catch(e){}"
                + "var init={method:__METHOD__,headers:h,credentials:'include'};"
                + "if(__BODY__)init.body=__BODY__;"
                + "fetch(__URL__,init)"
                + ".then(function(r){return r.text().then(function(t){"
                + "var trunc=false;if(t&&t.length>2097152){t=t.slice(0,2097152);trunc=true;}"
                + "var dh='';try{dh=r.headers.get('date')||'';}catch(e){}"
                + "send({status:r.status,body:t,truncated:trunc,userRaw:scanUser(),date:dh});});})"
                + ".catch(function(e){send({status:0,error:String(e),userRaw:scanUser()});});"
                + "})("
                + JSONObject.quote(nonce) + ","
                + JSONObject.quote(cbId) + ","
                + JSONObject.quote(req[0]) + ","
                + JSONObject.quote(req[1]) + ","
                + JSONObject.quote(req[2]) + ","
                + JSONObject.quote(req[3]) + ")";
        try {
            webFetchViews[slot].evaluateJavascript(js, null);
        } catch (Exception e) {
            webFetchCurrents[slot] = null;
            webFetchCurrentUrls[slot] = null;
            webFetchNonces[slot] = null;
            JSONObject r = new JSONObject();
            try {
                r.put("status", 0);
                r.put("error", String.valueOf(e));
            } catch (Exception ignored) {}
            deliverHttpResult(cbId, r.toString());
            pumpWebFetch();
            return;
        }
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() {
                if (cbId.equals(webFetchCurrents[slot])) {
                    webFetchCurrents[slot] = null;
                    webFetchCurrentUrls[slot] = null;
                    webFetchNonces[slot] = null;
                    webFetchOrigins[slot] = null;
                    // R-27: destroy the view so a still-running page fetch
                    // cannot continue under the next same-origin request.
                    destroyWebFetchSlotView(slot);
                    JSONObject r = new JSONObject();
                    try {
                        r.put("status", 0);
                        r.put("error", "webfetch timeout");
                    } catch (Exception ignored) {}
                    deliverHttpResult(cbId, r.toString());
                    pumpWebFetch();
                }
            }
        }, 20000);
    }

    private void pumpWebFetch() {
        for (int slot = 0; slot < WEB_FETCH_POOL_SIZE; slot++) {
            if (webFetchCurrents[slot] != null || webFetchLoading[slot]) continue;
            if (webFetchQueue.isEmpty()) break;
            String parkedOrigin = webFetchOrigins[slot];
            String[] picked = null;
            int qSize = webFetchQueue.size();
            if (parkedOrigin != null && parkedOrigin.length() > 0 && !isWebFetchOriginBusy(parkedOrigin)) {
                for (int k = 0; k < qSize; k++) {
                    String[] cand = webFetchQueue.poll();
                    if (cand == null) break;
                    int stale = queueItemStaleState(cand, 5, 6, 4);
                    if (stale != 0) {
                        deliverHttpResult(cand[4], stale == 1
                                ? "{\"status\":0,\"error\":\"queue timeout\"}"
                                : "{\"status\":0,\"error\":\"session switched\"}");
                    } else if (picked == null && parkedOrigin.equals(originOfUrl(cand[0]))) {
                        picked = cand;
                    } else {
                        webFetchQueue.add(cand);
                    }
                }
            }
            if (picked == null) {
                qSize = webFetchQueue.size();
                for (int k = 0; k < qSize; k++) {
                    String[] cand = webFetchQueue.poll();
                    if (cand == null) break;
                    int stale = queueItemStaleState(cand, 5, 6, 4);
                    if (stale != 0) {
                        deliverHttpResult(cand[4], stale == 1
                                ? "{\"status\":0,\"error\":\"queue timeout\"}"
                                : "{\"status\":0,\"error\":\"session switched\"}");
                        continue;
                    }
                    String orig = originOfUrl(cand[0]);
                    if (picked == null && !isWebFetchOriginBusy(orig)) {
                        picked = cand;
                    } else {
                        webFetchQueue.add(cand);
                    }
                }
            }
            if (picked == null) break;
            ensureWebFetchSlot(slot);
            final int sIdx = slot;
            if (webFetchViews[sIdx] != null) {
                try { webFetchViews[sIdx].onResume(); } catch (Exception ignored) {}
            }
            final String origin = originOfUrl(picked[0]);
            final String[] reqItem = picked;
            if (origin.equals(webFetchOrigins[sIdx])) {
                execWebFetchOnSlot(sIdx, reqItem);
            } else {
                webFetchOrigins[sIdx] = origin;
                webFetchLoading[sIdx] = true;
                webFetchPendingReq[sIdx] = reqItem;
                try {
                    webFetchViews[sIdx].loadUrl(origin + "/");
                } catch (Exception e) {
                    webFetchLoading[sIdx] = false;
                    webFetchOrigins[sIdx] = null;
                    webFetchPendingReq[sIdx] = null;
                    deliverHttpResult(reqItem[4], "{\"status\":0,\"error\":\"webfetch load error\"}");
                    continue;
                }
                uiHandler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (webFetchLoading[sIdx] && webFetchPendingReq[sIdx] == reqItem) {
                            webFetchLoading[sIdx] = false;
                            webFetchOrigins[sIdx] = null;
                            webFetchPendingReq[sIdx] = null;
                            destroyWebFetchSlotView(sIdx);
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "webfetch", reqItem[0], 0, "离屏源页面加载超时 (15s)", false);
                            deliverHttpResult(reqItem[4], "{\"status\":0,\"error\":\"webfetch origin timeout\"}");
                            pumpWebFetch();
                        }
                    }
                }, 15000);
            }
        }
    }

    /* v3.9.29 webAct parallel pool: up to 3 off-screen WebViews running
     * check-in pages for DISTINCT station origins simultaneously, while
     * strictly serializing requests to the same origin to prevent Cookie /
     * DOM races. Idle slots reset to about:blank to save battery/RAM. */
    private static final int WEB_ACT_POOL_SIZE = 4;
    private final WebView[] webActViews = new WebView[WEB_ACT_POOL_SIZE];
    private final String[] webActCurrents = new String[WEB_ACT_POOL_SIZE];
    private final String[] webActNonces = new String[WEB_ACT_POOL_SIZE];
    private final String[] webActOrigins = new String[WEB_ACT_POOL_SIZE];
    private final String[] webActHints = new String[WEB_ACT_POOL_SIZE];
    private final Runnable[] webActEvalTasks = new Runnable[WEB_ACT_POOL_SIZE];
    private final long[] webActGens = new long[WEB_ACT_POOL_SIZE];
    private final boolean[] webActPromoted = new boolean[WEB_ACT_POOL_SIZE];
    private final boolean[] webActInjected = new boolean[WEB_ACT_POOL_SIZE];
    private final ArrayDeque<String[]> webActQueue = new ArrayDeque<String[]>();

    /** Receives results from any slot in the off-screen webAct pool. */
    public class WebActSink {
        @JavascriptInterface
        public void report(final String nonce, final String callbackId, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null) return;
                    int slot = findWebActSlot(callbackId);
                    if (slot < 0 || !nonce.equals(webActNonces[slot])) return;
                    if (currentGenStale(webActOrigins[slot], webActGens[slot])) {
                        finishWebActSlot(slot, callbackId,
                                "{\"cancelled\":true,\"error\":\"session switched\"}");
                        return;
                    }
                    finishWebActSlot(slot, callbackId, payload);
                }
            });
        }

        /** Temporarily promote offscreen webAct WebView to a non-interactive, near-invisible
         *  top compositor layer so Chromium runs rAF + IntersectionObserver at full rate for
         *  Cloudflare Turnstile auto-verification without requiring user taps. */
        @JavascriptInterface
        public void needVisible(final String nonce, final String callbackId, final boolean want) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null) return;
                    int slot = findWebActSlot(callbackId);
                    if (slot < 0 || !nonce.equals(webActNonces[slot])) return;
                    promoteWebActForChallenge(slot, want);
                }
            });
        }
    }

    private int findWebActSlot(String cbId) {
        for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
            if (cbId.equals(webActCurrents[i])) return i;
        }
        return -1;
    }

    private boolean isWebActOriginBusy(String origin) {
        if (origin == null || origin.length() == 0) return false;
        for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
            if (webActCurrents[i] != null && origin.equals(webActOrigins[i])) return true;
        }
        return false;
    }

    private static boolean isReadOnlyWebActHint(String hintJson) {
        if (hintJson == null || hintJson.length() == 0) return false;
        try {
            JSONObject o = new JSONObject(hintJson);
            return o.optBoolean("dry", false)
                    || o.optInt("dry", 0) == 1
                    || o.optBoolean("readBalance", false);
        } catch (Exception ignored) {
            return false;
        }
    }

    private void cancelActiveReadOnlyWebAct(String callbackId) {
        if (callbackId == null || callbackId.length() == 0) return;
        int slot = findWebActSlot(callbackId);
        if (slot < 0) return;
        boolean readOnly = isReadOnlyWebActHint(webActHints[slot]);
        if (!readOnly && webActInjected[slot]) return;
        cancelledOffscreenCbs.remove(callbackId);
        finishWebActSlot(slot, callbackId, "{\"cancelled\":true,\"preClick\":true,\"error\":\"cancelled\"}");
    }

    private void finishWebActSlot(int slot, String cbId, String payload) {
        if (webActEvalTasks[slot] != null) {
            uiHandler.removeCallbacks(webActEvalTasks[slot]);
            webActEvalTasks[slot] = null;
        }
        webActCurrents[slot] = null;
        webActNonces[slot] = null;
        webActOrigins[slot] = null;
        webActHints[slot] = null;
        webActInjected[slot] = false;
        deliverWebActResult(cbId, payload);
        pumpWebAct();
        if (webActCurrents[slot] == null && webActViews[slot] != null) {
            detachWebActSlot(slot);
        }
    }

    private void promoteWebActForChallenge(int slot, boolean want) {
        WebView wv = webActViews[slot];
        if (wv == null || rootContainer == null || offscreenHost == null) return;
        webActPromoted[slot] = want;
        try {
            if (want) {
                try { wv.getSettings().setBlockNetworkImage(false); } catch (Exception ignoredImg) {}
                if (wv.getParent() != rootContainer) {
                    if (wv.getParent() instanceof ViewGroup) {
                        ((ViewGroup) wv.getParent()).removeView(wv);
                    }
                    wv.setAlpha(0.02f);
                    wv.setClickable(false);
                    wv.setFocusable(false);
                    wv.setFocusableInTouchMode(false);
                    rootContainer.addView(wv, new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT));
                }
                wv.setVisibility(View.VISIBLE);
                wv.onResume();
            } else {
                try { wv.getSettings().setBlockNetworkImage(true); } catch (Exception ignoredImg) {}
                wv.setAlpha(1.0f);
                if (wv.getParent() != offscreenHost) {
                    if (wv.getParent() instanceof ViewGroup) {
                        ((ViewGroup) wv.getParent()).removeView(wv);
                    }
                    offscreenHost.addView(wv, new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT,
                            FrameLayout.LayoutParams.MATCH_PARENT));
                }
            }
        } catch (Exception ignored) {}
    }

    private void attachWebActSlot(int slot) {
        WebView wv = webActViews[slot];
        webActPromoted[slot] = false;
        if (wv == null || offscreenHost == null) return;
        try {
            try { wv.getSettings().setBlockNetworkImage(true); } catch (Exception ignoredImg) {}
            wv.setAlpha(1.0f);
            if (wv.getParent() != offscreenHost) {
                if (wv.getParent() instanceof ViewGroup) {
                    ((ViewGroup) wv.getParent()).removeView(wv);
                }
                offscreenHost.addView(wv, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT,
                        FrameLayout.LayoutParams.MATCH_PARENT));
            }
            wv.setVisibility(View.VISIBLE);
            wv.onResume();
        } catch (Exception ignored) {}
    }

    private void detachWebActSlot(int slot) {
        webActPromoted[slot] = false;
        WebView wv = webActViews[slot];
        if (wv == null) return;
        try { wv.setAlpha(1.0f); } catch (Exception ignored) {}
        try { wv.stopLoading(); } catch (Exception ignored) {}
        try { wv.loadUrl("about:blank"); } catch (Exception ignored) {}
        try { wv.onPause(); } catch (Exception ignored) {}
        try {
            if (wv.getParent() instanceof ViewGroup) {
                ((ViewGroup) wv.getParent()).removeView(wv);
            }
        } catch (Exception ignored) {}
    }

    private void cancelAllWebActInternal() {
        while (!webActQueue.isEmpty()) {
            String[] qItem = webActQueue.poll();
            if (qItem != null && qItem.length > 1 && qItem[1] != null) {
                deliverWebActResult(qItem[1], "{\"cancelled\":true,\"preClick\":true}");
            }
        }
        for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
            if (webActEvalTasks[i] != null) {
                uiHandler.removeCallbacks(webActEvalTasks[i]);
                webActEvalTasks[i] = null;
            }
            String cb = webActCurrents[i];
            boolean wasInjected = webActInjected[i];
            webActCurrents[i] = null;
            webActNonces[i] = null;
            webActOrigins[i] = null;
            webActHints[i] = null;
            webActInjected[i] = false;
            detachWebActSlot(i);
            if (cb != null) {
                deliverWebActResult(cb, wasInjected
                        ? "{\"cancelled\":true}"
                        : "{\"cancelled\":true,\"preClick\":true}");
            }
        }
    }

    private void deliverWebActResult(final String callbackId, final String payload) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museWebActResult && window.__museWebActResult("
                                    + JSONObject.quote(callbackId) + ", " + safeJsonObjectPayload(payload) + ")",
                            null);
                }
            }
        });
    }

    private void ensureWebActSlot(final int slot) {
        if (webActViews[slot] != null) return;
        WebView wv = new WebView(this) {
            @Override
            public boolean dispatchTouchEvent(android.view.MotionEvent ev) {
                if (webActPromoted[slot]) return false;
                return super.dispatchTouchEvent(ev);
            }
        };
        WebSettings s = wv.getSettings();
        hardenRemoteWebSettings(s);
        s.setBlockNetworkImage(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        if (webUa != null && webUa.length() > 0) {
            s.setUserAgentString(webUa);
        }
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(wv, true);
        wv.addJavascriptInterface(new WebActSink(), "MuseWebActSink");
        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                if (result != null) result.confirm();
                return true;
            }
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                if (result != null) result.confirm();
                return true;
            }
        });
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                WebResourceResponse blocked = maybeBlockOffscreenResource(req, webActPromoted[slot]);
                return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req != null ? req.getUrl() : null;
                return u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                        || WorkspaceKit.isDisallowedHostLiteral(u.getHost());
            }
            @Override
            public void onPageStarted(WebView v, String u, android.graphics.Bitmap favicon) {
                super.onPageStarted(v, u, favicon);
                String h0 = webActHints[slot];
                if (h0 != null && h0.contains("\"readBalance\":true") && u != null && !u.startsWith("about:")) {
                    try { v.evaluateJavascript(READ_BAL_NET_HOOK_JS, null); } catch (Exception ignoredHook) {}
                }
            }
            @Override
            public void onPageFinished(WebView v, String u) {
                if (webActCurrents[slot] == null) return;
                if (u == null || u.startsWith("about:")) return;
                if (webActEvalTasks[slot] != null) uiHandler.removeCallbacks(webActEvalTasks[slot]);
                final String cbId = webActCurrents[slot];
                final String nonce = webActNonces[slot];
                webActEvalTasks[slot] = new Runnable() {
                    @Override public void run() {
                        if (!cbId.equals(webActCurrents[slot]) || webActViews[slot] == null) return;
                        if (currentGenStale(webActOrigins[slot], webActGens[slot])) {
                            finishWebActSlot(slot, cbId, webActInjected[slot]
                                    ? "{\"cancelled\":true,\"error\":\"session switched\"}"
                                    : "{\"cancelled\":true,\"preClick\":true,\"error\":\"session switched\"}");
                            return;
                        }
                        try {
                            String h = webActHints[slot];
                            String hintArg = (h != null && h.length() > 0) ? safeJsonObjectPayload(h) : "null";
                            webActInjected[slot] = true;
                            webActViews[slot].evaluateJavascript(
                                    actJs() + "(" + JSONObject.quote(nonce) + "," + JSONObject.quote(cbId) + "," + hintArg + ")", null);
                        } catch (Exception e) {
                            webActInjected[slot] = false;
                            finishWebActSlot(slot, cbId, "{\"error\":\"act eval failed\",\"preClick\":true}");
                        }
                    }
                };
                uiHandler.postDelayed(webActEvalTasks[slot], 120);
            }
            private void handleActMainError() {
                if (webActCurrents[slot] != null) {
                    boolean wasInjected = webActInjected[slot];
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webact", webActOrigins[slot], 0, "签到离屏页加载失败", false);
                    finishWebActSlot(slot, webActCurrents[slot], wasInjected
                            ? "{\"error\":\"load failed\"}"
                            : "{\"error\":\"load failed\",\"preClick\":true}");
                }
            }
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "webact:" + slot, 0,
                        "离屏签到 WebView 渲染进程崩溃 didCrash=" + crashed, true);
                WebView dead = webActViews[slot];
                webActViews[slot] = null;
                if (dead != null) {
                    try {
                        if (dead.getParent() instanceof ViewGroup) ((ViewGroup) dead.getParent()).removeView(dead);
                        dead.destroy();
                    } catch (Exception ignored) {}
                }
                if (webActCurrents[slot] != null) {
                    boolean wasInjected = webActInjected[slot];
                    finishWebActSlot(slot, webActCurrents[slot], wasInjected
                            ? "{\"error\":\"render process gone\"}"
                            : "{\"error\":\"render process gone\",\"preClick\":true}");
                }
                return true;
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                String desc = (Build.VERSION.SDK_INT >= 23 && err != null && err.getDescription() != null)
                        ? err.getDescription().toString() : "";
                if (desc != null && desc.contains("ERR_ABORTED")) return;
                handleActMainError();
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                if (Build.VERSION.SDK_INT >= 23) return;
                if (desc != null && desc.contains("ERR_ABORTED")) return;
                handleActMainError();
            }
            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : webActOrigins[slot];
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webact-ssl", u, 0, "离屏签到 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
                handleActMainError();
            }
        });
        webActViews[slot] = wv;
    }

    private void pumpWebAct() {
        for (int slot = 0; slot < WEB_ACT_POOL_SIZE; slot++) {
            if (webActCurrents[slot] != null) continue;
            if (webActQueue.isEmpty()) break;
            String[] picked = null;
            int qSize = webActQueue.size();
            for (int k = 0; k < qSize; k++) {
                String[] cand = webActQueue.poll();
                if (cand == null) break;
                int stale = queueItemStaleState(cand, 3, 4, 1);
                if (stale != 0) {
                    deliverWebActResult(cand[1], stale == 1
                            ? "{\"error\":\"queue timeout\",\"preClick\":true}"
                            : "{\"cancelled\":true,\"preClick\":true,\"error\":\"session switched\"}");
                    continue;
                }
                String orig = originOfUrl(cand[0]);
                if (picked == null && !isWebActOriginBusy(orig)) {
                    picked = cand;
                } else {
                    webActQueue.add(cand);
                }
            }
            if (picked == null) break;
            ensureWebActSlot(slot);
            final int sIdx = slot;
            final String cbId = picked[1];
            webActCurrents[sIdx] = cbId;
            webActNonces[sIdx] = genNonce();
            webActOrigins[sIdx] = originOfUrl(picked[0]);
            webActHints[sIdx] = picked.length > 2 ? picked[2] : null;
            webActGens[sIdx] = queueItemLong(picked, 4, -1L);
            webActInjected[sIdx] = false;
            try {
                String origUa = MirrorNativeKit.getWebUaForOrigin(MainActivity.this, webActOrigins[sIdx]);
                if (origUa != null && origUa.length() > 0) {
                    webActViews[sIdx].getSettings().setUserAgentString(origUa);
                }
            } catch (Exception ignoredUa) {}
            attachWebActSlot(sIdx);
            try {
                webActViews[sIdx].loadUrl(picked[0]);
            } catch (Exception e) {
                finishWebActSlot(sIdx, cbId, "{\"error\":\"act load failed\",\"preClick\":true}");
                continue;
            }
            uiHandler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (cbId.equals(webActCurrents[sIdx])) {
                        boolean wasInjected = webActInjected[sIdx];
                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "webact", webActOrigins[sIdx], 0,
                                wasInjected ? "离屏签到页执行超时 (38s)" : "离屏签到页加载超时未注入 (38s)", false);
                        finishWebActSlot(sIdx, cbId, wasInjected
                                ? "{\"timeout\":true}"
                                : "{\"timeout\":true,\"preClick\":true,\"error\":\"load timeout\"}");
                    }
                }
            }, 38000);
        }
    }

    private static final String READ_BAL_NET_HOOK_JS =
            "(function(){if(window.__JZ_BAL_HOOK__)return;window.__JZ_BAL_HOOK__=1;window.__JZ_BAL_NET__=null;"
            + "var KS=['available_balance','remain_balance','remaining_credits','remaining_credit','credit_balance','available_credit','available_credits','total_credit','total_credits','balance_points','remain_quota','left_quota','compute_points','user_balance','wallet_balance','credit_amount','user_credit','user_credits','free_credit','paid_credit','gift_credit','balance','credits','credit','points','score','coins','coin','quota'];"
            + "var SUBS=['data','user','wallet','account','quota_info','balance_info','credit_info','credits_info','profile','info','result','stats','summary'];"
            + "function pNum(v){if(v==null||v===''||typeof v==='boolean')return null;var n=Number(String(v).replace(/,/g,'').trim());return (isFinite(n)&&n>=0&&n<1e8)?n:null;}"
            + "function iUnit(k,cur){var t=String(cur||'')+' '+String(k||'');if(/\\$|USD/i.test(t))return 'USD';if(/[¥￥]|CNY|RMB/i.test(t))return 'CNY';if(/token/i.test(t))return 'TOKENS';if(/point|credit|score|coin|quota/i.test(t))return 'POINTS';return 'USD';}"
            + "function eatJson(txt,url){if(!txt||txt.length<2||txt.length>220000||txt.charAt(0)!=='{')return;if(/\\/(login|signin|register|logout|pricing|models|config|status|public|rank|leaderboard)(?:[/?#]|$)/i.test(String(url||'')))return;try{var j=JSON.parse(txt);if(!j||typeof j!=='object'||j.success===false)return;if(typeof j.code==='number'&&j.code!==0&&j.code!==200)return;var best=window.__JZ_BAL_NET__;var cur='';function wk(o,d){if(!o||typeof o!=='object'||d>4)return;if(!cur&&typeof o.currency==='string')cur=o.currency;for(var i=0;i<KS.length;i++){var k=KS[i];if(o[k]!=null&&o[k]!==''){var v=pNum(o[k]);if(v!=null){if(k==='quota'&&v>=10000){var qpu=Number(o.quota_per_unit)||500000;if(v>=50000){v=v/qpu;cur='USD';}}var sc=145-i*2+(v>0?45:-60)+(/credit|wallet|balance|user|profile|info|account|me/i.test(String(url||''))?28:0);if(!best||sc>best.sc||(best.v===0&&v>0))best={v:v,unit:iUnit(k,cur),label:'api:'+k,sc:sc};}}}for(var s=0;s<SUBS.length;s++){if(o[SUBS[s]]&&typeof o[SUBS[s]]==='object')wk(o[SUBS[s]],d+1);}}wk(j,0);if(best)window.__JZ_BAL_NET__=best;}catch(e){}}"
            + "try{var of=window.fetch;if(of)window.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'';return of.apply(this,arguments).then(function(r){try{if(r&&r.ok)r.clone().text().then(function(t){eatJson(t,u);});}catch(e){}return r;});};}catch(e){}"
            + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__jbu=u;return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{if(this.status>=200&&this.status<300)eatJson(this.responseText||'',this.__jbu||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}"
            + "})();";

    // ==ACT-JS-BEGIN==
    static String ACT_JS_1 =
            "(function(__NONCE__,CB,H){if(window.__JZ_ACT_CB__===CB)return;window.__JZ_ACT_CB__=CB;var dn=0,D=document;"
            + "function rp(o){if(dn)return;dn=1;o=o||{};try{if(o.pagePoints==null&&typeof scanPagePoints==='function'){var _pp=scanPagePoints();if(_pp!=null)o.pagePoints=_pp;}if(o.netPts==null&&typeof net!=='undefined'&&net&&net.pts!=null)o.netPts=net.pts;}catch(eP){}try{MuseWebActSink.report(__NONCE__,CB,JSON.stringify(o));}catch(e){}}if(!H&&CB.indexOf('__H__')>0){try{var x=CB.split('__H__')[1],u='';for(var i=0;i<x.length;i+=2)u+='%'+x.substr(i,2);H=JSON.parse(decodeURIComponent(u));}catch(e){}}var DRY=!!(H&&H.dry),READ_BAL=!!(H&&H.readBalance);if(H&&H.spUnsupported&&H.spUnsupported.length){rp({clicked:false,notSubmitted:true,spUnsupported:H.spUnsupported,text:'stationpack unsupported primitive, not submitted'});return;}"
            + "function vs(e,_d){if(!e||e.nodeType!==1)return 0;var p=e,w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var isFix=0;while(p&&p.nodeType===1){if(p.hidden||(p.getAttribute&&p.getAttribute('aria-hidden')==='true'))return 0;try{var s=w.getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return 0;if(s.position==='fixed')isFix=1;if(p===e&&s.pointerEvents==='none'&&!e.disabled&&!(e.getAttribute&&e.getAttribute('aria-disabled')==='true')&&e.tagName!=='BUTTON'&&e.tagName!=='INPUT')return 0;}catch(ex){}if(p.tagName==='BODY')break;p=p.parentElement;}if(w.innerWidth>40){var r=e.getClientRects?e.getClientRects():[1];if(!r||!r.length)return 0;var b=e.getBoundingClientRect();if(b.width<1||b.height<1)return 0;if(b.right<=0||b.left>=w.innerWidth)return 0;if(isFix&&(b.bottom<=0||b.top>=w.innerHeight))return 0;}if(e.ownerDocument&&e.ownerDocument!==D&&!(_d>6)){try{var it=docFrameItem(e.ownerDocument);if(it&&it.frame&&!vs(it.frame,(_d||0)+1))return 0;}catch(ex2){}}return 1;}"
            + "function isDis(e){if(!e)return 0;if(e.disabled||e.getAttribute('aria-disabled')==='true')return 1;var cl=String((typeof e.className==='string'?e.className:(e.getAttribute&&e.getAttribute('class')))||'');if(/(?:^|\\s)(?:is-disabled|disabled|ant-btn-disabled|n-button--disabled|semi-button-disabled|el-button--disabled|btn-disabled)(?:\\s|$)/i.test(cl))return 1;try{var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var csDis=w.getComputedStyle(e);if(csDis.pointerEvents==='none'&&(csDis.cursor==='not-allowed'||parseFloat(csDis.opacity)<0.6))return 1;}catch(ex){}return 0;}"
            + "function safeClick(e){if(!e)return 0;try{e.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(ex1){try{e.scrollIntoView(true);}catch(ex2){}}var vw=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cx=0,cy=0;try{var b=e.getBoundingClientRect();cx=b.left+b.width/2;cy=b.top+b.height/2;}catch(ex3){}try{if(typeof vw.PointerEvent==='function'){e.dispatchEvent(new vw.PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1,isPrimary:true,pointerType:'touch'}));}e.dispatchEvent(new vw.MouseEvent('mousedown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1}));if(typeof vw.PointerEvent==='function'){e.dispatchEvent(new vw.PointerEvent('pointerup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0,isPrimary:true,pointerType:'touch'}));}e.dispatchEvent(new vw.MouseEvent('mouseup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0}));if(typeof e.click==='function'){e.click();}else{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0}));}return 1;"
            + "}catch(ex4){try{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,view:vw}));return 1;}catch(ex5){return 0;}}}"
            + "function tx(e){return String(e&&(e.innerText||e.textContent||e.value||e.getAttribute('aria-label')||e.getAttribute('title'))||'').replace(/\\s+/g,' ').trim();}"
            + "function allDocsMeta(){var now=Date.now();try{if(typeof __metaCache!=='undefined'&&__metaCache&&now-__metaAt<200)return __metaCache;}catch(eC){}var docs=[],frames=[],cross=0,blind=0,notReady=0,depthHit=0,seen=[],q=[{doc:D,depth:0,ox:0,oy:0,frame:null}];while(q.length){var it=q.shift(),doc=it.doc;if(!doc||seen.indexOf(doc)>=0)continue;seen.push(doc);docs.push(doc);frames.push(it);try{if(!doc.body||(doc.readyState&&doc.readyState!=='complete'))notReady++;}catch(eR){notReady++;}var ifs=[];try{ifs=doc.querySelectorAll?doc.querySelectorAll('iframe'):[];}catch(eQ){ifs=[];}if(it.depth>=5){if(ifs.length)depthHit=1;continue;}for(var i=0;i<ifs.length;i++){var f=ifs[i],cd=null;try{cd=f.contentDocument;}catch(eX){cd=null;}if(!cd||!cd.body){var src='';try{src=String(f.src||(f.getAttribute&&f.getAttribute('src'))||'');}catch(eS){}if(src&&src!=='about:blank'){cross++;if(!/challenges\\.cloudflare|turnstile|hcaptcha|recaptcha|captcha/i.test(src))blind++;}continue;}if(seen.indexOf(cd)>=0)continue;var r={left:0,top:0};try{r=f.getBoundingClientRect();}catch(eB){}try{var _src2=String(f.src||(f.getAttribute&&f.getAttribute('src'))||'');if(_src2&&_src2!=='about:blank'&&r.width>=120&&r.height>=80&&cd.body&&!cd.body.children.length&&!String(cd.body.innerText||cd.body.textContent||'').trim())notReady++;}catch(eE){}q.push({doc:cd,depth:it.depth+1,ox:it.ox+(r.left||0)+(f.clientLeft||0),oy:it.oy+(r.top||0)+(f.clientTop||0),frame:f});"
            + "}}var meta={docs:docs,frames:frames,cross:cross,blind:blind,notReady:notReady,depthHit:depthHit};try{__metaCache=meta;__metaAt=now;}catch(eW){}return meta;}\n"
            + "function allDocs(){var ds=allDocsMeta().docs;try{if(H&&Array.isArray(H.framePath)&&H.framePath.length&&ds.length>1){var last=H.framePath[H.framePath.length-1]||{};var score=function(d){try{var fe=d&&d.defaultView&&d.defaultView.frameElement;if(!fe)return 0;var sc=0;if(last.sel){try{if(fe.matches&&fe.matches(last.sel))sc+=2;}catch(eM){}}if(last.src){var fs=String(fe.src||(fe.getAttribute&&fe.getAttribute('src'))||'');if(fs&&fs.indexOf(String(last.src).replace(/^https?:\\/\\/[^/]+/,''))>=0)sc+=1;}return sc;}catch(eS){return 0;}};ds=ds.slice().sort(function(a,b){return score(b)-score(a);});}}catch(eF){}return ds;}\n"
            + "function docFrameItem(doc){var fr=allDocsMeta().frames;for(var i=0;i<fr.length;i++)if(fr[i].doc===doc)return fr[i];return null;}\n"
            + "function topRect(e){if(!e)return{left:0,top:0,right:0,bottom:0,width:0,height:0};var r=e.getBoundingClientRect();var it=(e.ownerDocument&&e.ownerDocument!==D)?docFrameItem(e.ownerDocument):null;var ox=it?it.ox:0,oy=it?it.oy:0;return{left:r.left+ox,top:r.top+oy,right:r.right+ox,bottom:r.bottom+oy,width:r.width,height:r.height};}\n"
            + "function normRegion(raw){if(!raw||typeof raw!=='object')return null;var x=Number(raw.x),y=Number(raw.y),w=Number(raw.w),h=Number(raw.h);if(!isFinite(x)||!isFinite(y)||!isFinite(w)||!isFinite(h))return null;if(w<0.02||h<0.015||x<-0.01||y<-0.01||x>1||y>1||x+w>1.01||y+h>1.01)return null;"
            + "function r3(n){return Math.round(Math.max(0,Math.min(1,n))*1000)/1000;}var out={x:r3(x),y:r3(y),w:r3(w),h:r3(h)};var sy=Number(raw.sy);if(isFinite(sy)&&sy>=0&&sy<100000)out.sy=Math.round(sy);return out;}\n"
            + "function inCkRegion(e,reg){reg=normRegion(reg);if(!e||!reg)return 0;var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var r=topRect(e),cx=(r.left+r.width/2)/vw,cy=(r.top+r.height/2)/vh;if(cx<reg.x||cx>reg.x+reg.w||cy<reg.y||cy>reg.y+reg.h)return 0;var full=(r.left/vw>=reg.x-0.01&&(r.left+r.width)/vw<=reg.x+reg.w+0.01&&r.top/vh>=reg.y-0.01&&(r.top+r.height)/vh<=reg.y+reg.h+0.01)?2:1;return full;}\n"
            + "function isRealControl(e){if(!e)return 0;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(e.tagName==='BUTTON'||r==='button')return 1;if(e.tagName==='INPUT'){var tp=String((e.getAttribute&&e.getAttribute('type'))||'').toLowerCase();return(tp==='button'||tp==='submit'||tp==='')?1:0;}if(e.tagName==='A'){var hr=String((e.getAttribute&&e.getAttribute('href'))||'');return(hr&&hr.indexOf('javascript:')!==0)?1:0;}return 0;}\n"
            + "function isBadAncestor(e){if(!e)return 0;var n=e;while(n&&n.nodeType===1){var r=String((n.getAttribute&&n.getAttribute('role'))||'').toLowerCase();if(r==='tabpanel')return 0;if(r==='tab'||r==='tablist'||r==='menu'||r==='menubar'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio'||r==='navigation'||r==='complementary')return 1;if(n.tagName==='NAV'||n.tagName==='ASIDE'||n.tagName==='HEADER')return 1;if(/^H[1-6]$/.test(n.tagName||'')&&!isRealControl(e)&&!structKind(e))return 1;var cl=String(typeof n.className==='string'?n.className:'');if(cl&&/(?:^|[-_\\s])(sidebar|sidenav|navbar|tab-item|menu-item|tabs-nav|tablist)(?:[-_\\s]|$)/i.test(cl)&&!/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl))return 1;if(n.tagName==='BODY')break;n=n.parentElement;}return 0;}\n"
            + "function waitWord(){try{if(H&&H.text)return String(H.text);if(H&&H.anchor&&H.anchor.kw)return String(H.anchor.kw).split(/[\\/|]/)[0];}catch(e){}return'签到按钮';}\n"
            + "function regionPrompt(){return'没找到『'+waitWord()+'』，请圈出点击区域';}\n"
            + "function exactStable(){var meta=allDocsMeta();var elapsed=Date.now()-startAt;var sig=meta.docs.length+'/'+meta.cross+'/'+meta.notReady;try{sig+='/'+(((D.body&&D.body.innerText)||'').length>>6);}catch(eS){}var now=Date.now();try{if(__exactMissSig!==sig){__exactMissSig=sig;__exactMissAt=now;}}catch(eM){}if(meta.notReady)return 0;try{if(chDom()&&!cf())return 0;}catch(eC){}try{if(hasSkeleton())return 0;}catch(eK){}try{if(typeof __exactForce!=='undefined'&&__exactForce)return 1;}catch(eF){}if(elapsed>=6000)return 1;var missAt=0;try{missAt=__exactMissAt||0;}catch(eA){}return(elapsed>=1600&&missAt&&now-missAt>=800)?1:0;}\n"
            + "function resolveExactTarget(c){if(!c)return null;if(isRealControl(c)||structKind(c))return c;var n=c;for(var d=0;d<4&&n;d++){n=n.parentElement;if(!n||n.nodeType!==1)break;if(isRealControl(n)||structKind(n))return n;if(n.tagName==='BODY')break;}if(c.getAttribute&&(c.getAttribute('onclick')||(c.getAttribute('tabindex')!==null&&c.getAttribute('tabindex')!=='-1')))return c;if((c.tagName==='DIV'||c.tagName==='LI'||c.tagName==='SUMMARY')&&isOperable(c))return c;return null;}\n"
            + "function findCustomExact(){if(!H||!H.text)return null;var want=String(H.text).replace(/\\s+/g,'').toLowerCase();if(!want)return null;var list;try{list=qaAll(INTER_SEL+',div,span,summary,li');}catch(e){return null;}var en=[],dis=[],seenT=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'').toLowerCase();if(!s||s!==want)continue;var target=resolveExactTarget(c);if(!target||seenT.indexOf(target)>=0)continue;if(isBadAncestor(target)||inTabTitle(target)||isTabLike(target))continue;if(isTried(target))continue;seenT.push(target);var tr=topRect(target);var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var inView=(tr.bottom>0&&tr.top<vh&&tr.right>0&&tr.left<vw)?0:1;var cand={e:target,t:tx(target)||t,nav:0,by:'exact-text',kind:structKind(target)||btnKind(target),inIf:target.ownerDocument!==D,_iv:inView,_ord:i};if(isDis(target)){cand.dis=1;dis.push(cand);}else en.push(cand);}"
            + "function cmp(a,b){return(a._iv-b._iv)||(a._ord-b._ord);}en.sort(cmp);dis.sort(cmp);var pick=en[0]||dis[0]||null;if(pick){delete pick._iv;delete pick._ord;}return pick;}\n"
            + "function normCustomTxt(s){return String(s||'').replace(/[\\s，。、；：！？·•\\-—_()（）\\[\\]【】「」『』'\"“”‘’.,:;!?|\\/\\\\+*#$¥￥€£%🎁]/g,'').toLowerCase();}function customVariantKind(s,want){if(!s||!want||s===want)return '';if(/明细|记录|历史|详情|说明|规则|列表|累计|总计|查看/.test(s))return '';var core=want.replace(/^(立即|马上|点击|今日|每日|去|一键)/,'');if(AL.test(s)&&(s.indexOf(core)>=0||s.indexOf(want)>=0))return 'already';if(BD.test(s))return '';var extra='';if(s.indexOf(want)>=0)extra=s.replace(want,'');else if(want.indexOf(s)>=0)extra=want.replace(s,'');else return '';if(!extra)return '';if(/^(额度|奖励|福利|积分|金币|礼包|红包|刀|元|立即|马上|点击|今日|每日|去|现在|一键|usd|cny|[0-9]+)+$/i.test(extra))return 'variant';return '';}function findCustomVariant(){if(!H||!H.text)return null;var want=normCustomTxt(H.text);if(!want)return null;var list;try{list=qaAll(INTER_SEL+',div,span,summary,li');}catch(e){return null;}var en=[],dis=[],al=[],seenT=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c))continue;var texts=[tx(c)];try{var _al=c.getAttribute&&c.getAttribute('aria-label');if(_al)texts.push(_al);var _ti=c.getAttribute&&c.getAttribute('title');if(_ti)texts.push(_ti);}catch(eA){}var kind='',t='';for(var j=0;j<texts.length;j++){var s=normCustomTxt(texts[j]);if(!s||s.length>24)continue;var k=customVariantKind(s,want);if(k){kind=k;t=texts[j];break;}}if(!kind)continue;var target=resolveExactTarget(c);if(!target||seenT.indexOf(target)>=0)continue;if(isBadAncestor(target)||inTabTitle(target)||isTabLike(target))continue;if(isTried(target))continue;if(kind==='already'&&!isRealControl(target)&&!structKind(target)&&!isDis(target))continue;seenT.push(target);var cand={e:target,t:tx(target)||t,nav:0,by:'custom-variant',kind:structKind(target)||btnKind(target),inIf:target.ownerDocument!==D,_ord:i};if(kind==='already'){cand.al=1;al.push(cand);}else if(isDis(target)){cand.dis=1;dis.push(cand);}else en.push(cand);}function cmp(a,b){return a._ord-b._ord;}en.sort(cmp);dis.sort(cmp);al.sort(cmp);var pick=en[0]||al[0]||dis[0]||null;if(pick)delete pick._ord;return pick;}\n"
            + "function regionBtnIn(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(e){return null;}var cands=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isTried(c))continue;var role=String((c.getAttribute&&c.getAttribute('role'))||'').toLowerCase();if(role==='tab'||role==='menuitem'||role==='tablist')continue;if(/^H[1-6]$/.test(c.tagName||'')||inTabTitle(c)||isBadAncestor(c))continue;var real=isRealControl(c)||structKind(c);if(!real&&!((c.tagName==='DIV'||c.tagName==='LI')&&isOperable(c)))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36)continue;if(DEL_BD.test(s)||AL.test(s))continue;var inside=inCkRegion(c,reg);if(!inside)continue;var r=topRect(c);cands.push({e:c,t:t,nav:0,by:'region-custom',kind:structKind(c)||btnKind(c),inIf:c.ownerDocument!==D,dis:isDis(c)?1:0,_in:inside,_real:real?1:0,_area:r.width*r.height,_ord:i});}var pool=cands.filter(function(a){return!cands.some(function(b){return a!==b&&b.e.contains&&a.e.contains&&a.e.contains(b.e)&&b._real;});});if(!pool.length)return null;pool.sort(function(a,b){if(b._real!==a._real)return b._real-a._real;if(a._area>=b._area*2)return-1;"
            + "if(b._area>=a._area*2)return 1;return(b._in-a._in)||(b._area-a._area)||(a._ord-b._ord);});var pick=pool[0];delete pick._in;delete pick._real;delete pick._area;delete pick._ord;if(!pick.dis)delete pick.dis;return pick;}\n"
            + "function regionAlreadyIn(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(e){return null;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||isBadAncestor(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>42||!AL.test(s))continue;if(!inCkRegion(c,reg))continue;if(isRealControl(c)||structKind(c)||isDis(c))return{e:c,t:t,alTxt:1,by:'region-already'};}return null;}\n"
            + "function deepElFromPoint(px,py){var curDoc=D,cx=px,cy=py,hit=null;for(var dep=0;dep<6&&curDoc&&curDoc.elementFromPoint;dep++){hit=curDoc.elementFromPoint(cx,cy);if(!hit)return null;while(hit&&hit.shadowRoot&&hit.shadowRoot.elementFromPoint){var sh=hit.shadowRoot.elementFromPoint(cx,cy);if(!sh||sh===hit)break;hit=sh;}if(hit&&hit.tagName==='IFRAME'){try{var cd=hit.contentDocument;if(cd&&cd.elementFromPoint){var fr=hit.getBoundingClientRect();cx-=fr.left+(hit.clientLeft||0);cy-=fr.top+(hit.clientTop||0);curDoc=cd;continue;}}catch(eIf){}}break;}return hit;}\n"
            + "function regionPointCand(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var px=(reg.x+reg.w/2)*vw,py=(reg.y+reg.h/2)*vh;var hit=deepElFromPoint(px,py);if(!hit||hit.nodeType!==1||hit===D.body||hit===D.documentElement)return null;var ctl=(hit.closest)?hit.closest('button,a,[role=button],input[type=button],input[type=submit]'):null;var el=(ctl&&vs(ctl)&&inCkRegion(ctl,reg))?ctl:hit;if(!vs(el)||isTried(el)||inTabTitle(el)||isBadAncestor(el))return null;var t=tx(el),s=t.replace(/\\s+/g,'');if(DEL_BD.test(s))return null;if(AL.test(s))return{e:el,t:t,alTxt:1,by:'region-point'};if(isDis(el))return{e:el,t:t||'圈选区域',dis:1,by:'region-point'};return{e:el,t:t||'圈选区域',nav:0,by:'region-point',kind:structKind(el)||btnKind(el),inIf:el.ownerDocument!==D};}catch(e){return null;}}\n"
            + "function scanPagePoints(){try{var raw=bodyAll();if(!raw||raw.length<4)return null;var lines=raw.split(/[\\r\\n]+/).map(function(x){return x.replace(/\\s+/g,' ').trim();}).filter(Boolean);var POS=/^(?:当前积分|可用积分|剩余积分|我的积分|积分余额|积分账户|current\\s*points?|available\\s*points?|points?\\s*balance)/i;var NEG=/累计|已用|已消耗|流水|变动|明细|规则|说明|总计|抽奖|兑换/i;for(var i=0;i<lines.length&&i<300;i++){var ln=lines[i];if(ln.length>64||NEG.test(ln))continue;if(!POS.test(ln))continue;var m1=ln.match(/(?:当前积分|可用积分|剩余积分|我的积分|积分余额|points?\\s*balance)[^\\d]{0,12}(\\d[\\d,]*(?:\\.\\d{1,4})?)/i);if(m1){var v1=parseFloat(m1[1].replace(/,/g,''));if(isFinite(v1)&&v1>=0&&v1<1e9)return v1;}for(var j=1;j<=3&&i+j<lines.length;j++){var nl=lines[i+j];if(/^\\d[\\d,]*(?:\\.\\d{1,4})?(?:\\s*积分)?$/.test(nl)){var v2=parseFloat(nl.replace(/[^0-9.]/g,''));if(isFinite(v2)&&v2>=0&&v2<1e9)return v2;}}}var m3=raw.match(/变动后余额\\s*[:：]?\\s*(\\d[\\d,]*(?:\\.\\d{1,4})?)/);if(m3){var v3=parseFloat(m3[1].replace(/,/g,''));if(isFinite(v3)&&v3>=0&&v3<1e9)return v3;}}catch(ePt){}return null;}"
            + "function walkRoots(root,out){if(!root)return;out.push(root);try{var all=root.querySelectorAll('*');for(var i=0;i<all.length;i++)if(all[i].shadowRoot)walkRoots(all[i].shadowRoot,out);}catch(e){}}"
            + "function qaAll(sel){var out=[],ds=allDocs(),roots=[];for(var d=0;d<ds.length;d++)walkRoots(ds[d],roots);for(var i=0;i<roots.length;i++){try{var nl=roots[i].querySelectorAll(sel);for(var j=0;j<nl.length;j++)out.push(nl[j]);}catch(e){}}return out;}"
            + "function bodyAll(){var ds=allDocs(),s='';for(var i=0;i<ds.length;i++){try{s+=' '+((ds[i].body&&ds[i].body.innerText)||'');}catch(e){}}return s;}"
            + "function hasSkeleton(){var sk=qaAll('.ant-spin-spinning,.el-loading-mask,.n-spin-body,[aria-busy=true],[class*=skeleton i]');for(var i=0;i<sk.length;i++)if(vs(sk[i])){var b=sk[i].getBoundingClientRect();if(b.width>=60&&b.height>=40)return 1;}return 0;}var scrollStage=0;"
            + "function tryScrollScan(){if(scrollStage>=3)return 0;var docH=(D.documentElement&&D.documentElement.scrollHeight)||0,vh=window.innerHeight||800;if(docH<=vh+120)return 0;scrollStage++;var y=scrollStage===1?Math.round(docH*0.42):(scrollStage===2?Math.round(docH*0.82):0);try{window.scrollTo(0,y);}catch(e){}return 1;}var CH_SEL=\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey],[id*='cf-chl-widget'],[id*='turnstile' i],[class*='turnstile' i]\";var CH_RE=/安全验证|请完成安全验证|安全校验|人机校验|Cloudflare\\s*人机|Turnstile\\s*token|请验证您是真人|请完成验证|人机验证|Verify you are human|Checking your browser/i;var CH_ERR=/turnstile|captcha|安全验证|人机验证|人机校验|请完成验证/i;var LOAD_RE=/^(加载中|载入中|loading|正在加载|请稍候)[\\.…]*$/i;var chScr=0,chT0=0,chDone=0,chMs=0;"
            + "function cf(){var a=qaAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');for(var i=0;i<a.length;i++)if(String(a[i].value||'').trim().length>=10)return 1;return 0;}"
            + "function hasCfField(){var a=qaAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');return a.length>0?1:0;}"
            + "function chDom(){if(hasCfField()&&!cf())return 1;var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++)if(vs(c[i]))return 1;var dls=qaAll('[role=dialog],[class*=modal],[class*=dialog],[role=alert],[class*=toast],[class*=message]');for(var j=0;j<dls.length;j++){if(vs(dls[j])&&CH_RE.test(tx(dls[j])))return 1;}return 0;}"
            + "function scrollCh(){if(chScr)return;var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++){if(vs(c[i])){chScr=1;try{c[i].scrollIntoView({block:'center',inline:'center'});}catch(e){try{c[i].scrollIntoView();}catch(e2){}}return;}}var m=qaAll('[role=dialog],[class*=modal],[class*=dialog]');for(var j=0;j<m.length;j++){if(vs(m[j])&&CH_RE.test(tx(m[j]))){chScr=1;try{m[j].scrollIntoView({block:'center'});}catch(e){}return;}}}var chVisOn=0;"
            + "function setChVis(on){var v=on?1:0;if(chVisOn===v)return;chVisOn=v;try{if(window.MuseWebActSink&&MuseWebActSink.needVisible)MuseWebActSink.needVisible(__NONCE__,CB,!!v);}catch(e){}}"
            + "function ch(){var d=chDom(),tok=cf();if(d&&!chT0)chT0=Date.now();if(tok){setChVis(0);if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}if(d){setChVis(1);scrollCh();return 1;}setChVis(0);if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}"
            + "function isLg(){if(/\\/(login|sign-?in|auth\\/)/i.test((location.pathname||'')+' '+(location.hash||'')))return 1;var pw=D.querySelector('input[type=password]');return !!(pw&&vs(pw));}"
            + "function hasLoadingBtn(){var bs=qaAll('button,[role=button]');for(var i=0;i<bs.length;i++){if(vs(bs[i])&&LOAD_RE.test(tx(bs[i])))return 1;}return 0;}var CL=/签到|领取|打卡|福利|补满|check[\\s-]?in|daily\\s?check|claim/i;var EXACT=/^(签到|领取|打卡|立即领取|立即签到|点击签到|每日签到|马上签到|领取额度|领取福利|补满额度|每日打卡|check[\\s-]?in|claim|claim\\s?now)$/i;var STRONG=/立即签到|点击签到|每日签到|马上签到|签到领|打卡签到|领取今日|领取奖励|立即领取|领取额度|每日打卡|check[\\s-]?in|claim\\s?now/i;var AL=/已签到|已领取|已打卡|签到完成|已连续签到|明日再来|明天再来|今日已签|今日已领|已完成签到|已补满|余额已满|额度已满|今日已满|用掉.{0,6}再来领|无可领|无需领取|暂不可领|已领完|already.*check|claimed/i;"
            + "function pickPageStatus(bt,btnT){try{var out=[];var b=String(btnT||'').replace(/\\s+/g,' ').trim();if(b&&b!=='disabled-btn'&&b!=='page-text'&&b!=='quota-zero'&&b.length<=24)out.push(b);var s=String(bt||'');var m=s.match(/(余额已满|额度已满|已补满|今日已满|用掉[^\\n，。,.]{0,10}再来领|暂不可领|暂停签到|维护中|今日已签到|今日已领|明日再来|明天再来|未达标[^\\n，。,.]{0,12}|已领完|无需领取|当前不可签到|不可领取)/);if(m&&m[1]){var h=m[1].trim();if(out.indexOf(h)<0&&(!b||b.indexOf(h)<0))out.unshift(h);}if(!out.length){var t0=pt();if(t0&&t0.length<=36)out.push(t0);}return out.join(' · ').slice(0,36);}catch(e){return '';}}function strongAlTxt(t){var s=String(t||'').replace(/\\s+/g,' ').trim();if(!s||s.length>40)return false;if(s.length>24&&/[\u4e00-\u9fff]/.test(s))return false;if(/尚未|未签到|未领取|未打卡|还没有|没签到|昨日|昨天|明细|记录|历史|公告|说明|规则|详情|列表|累计/.test(s))return false;if(/not (already|checked|claimed|signed)|unclaimed|not yet|yesterday/i.test(s))return false;var m=s.match(/^(今日已签到|今日已领取|今日已领|已完成今日签到|今日签到完成)/);if(m){var r=s.slice(m[1].length);return r.length<=10&&(r===''||/^[\\s，。,.!！:：+＋]/.test(r));}var e=s.match(/^(already checked in today|already claimed today|checked in today|claimed today.s reward)/i);if(e){var r2=s.slice(e[1].length);return r2.length<=10&&(r2===''||/^[\\s,.!]/.test(r2));}return false;}function strongAl(t,dis){if(strongAlTxt(t))return true;var x=String(t||'').replace(/\\s+/g,'');return !!dis&&/^(已签到|已打卡|今日已签)$/.test(x);}function inBadCtx(e){try{var c=e,n=0;while(c&&c.nodeType===1&&n<6){var cl=String(typeof c.className==='string'?c.className:'')+' '+String(c.id||'');if(/announce|notice|history|record|news|article/i.test(cl))return 1;c=c.parentElement;n++;}}catch(x){}return 0;}function isStatusCtx(e){if(!e)return 0;if(isRealControl(e)||structKind(e)||isDis(e))return 1;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='status'||r==='alert')return 1;if(e.getAttribute&&e.getAttribute('aria-live'))return 1;var cl=String(typeof e.className==='string'?e.className:'')+' '+String(e.id||'');if(/status|state|result|checkin|sign|claim|reward|daily/i.test(cl))return 1;return 0;}function hasClickableCkBtn(){try{var ex=findCustomExact();if(ex&&!ex.dis)return 1;var vr=findCustomVariant();if(vr&&!vr.dis&&!vr.al)return 1;}catch(x){}var list;try{list=qaAll(INTER_SEL+',div,span');}catch(x){return 0;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||inTabTitle(c)||isTabLike(c)||inNav(c)||isBadAncestor(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||AL.test(s)||BD.test(s))continue;if(EXACT.test(s)||STRONG.test(s))return 1;if((isRealControl(c)||structKind(c))&&(CL.test(s)||userHit(s)))return 1;}return 0;}function strongAlreadyStruct(){if(hasClickableCkBtn())return false;var list;try{list=qaAll(INTER_SEL+',div,span,[role=status],[role=alert]');}catch(x){return false;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||inNav(c)||isBadAncestor(c)||inBadCtx(c))continue;var t=tx(c);if(!t||t.length>40)continue;if(!strongAl(t,isDis(c)))continue;if(!isStatusCtx(c))continue;return true;}return false;}function strongAlEl(e,t){return !!(e&&!inBadCtx(e)&&isStatusCtx(e)&&strongAl(t,isDis(e))&&!hasClickableCkBtn());}var OK=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|补满成功|已补满|补足成功|额度已发放|奖励已发放|发放成功|恭喜获得|check[\\s-]?in.*success|claimed.*success/i;var BD=/退出|注销|删除|重置|logout|delete|说明|规则|记录|历史|日志|排行|新窗口|打开|加入|邀请|教程|文档|保存|修改|更新|编辑|取消|关闭|返回|设置|评论|推广|发帖|转发|抽奖|兑换|购买|充值|支付|订阅/i;var DEL_BD=/退出|注销|删除|logout|delete/i;var SUB_P=/福利|活动|奖励|任务|积分|资产|钱包|余额|个人|账户|账号|中心|更多|菜单|功能|签到|其他|welfare|reward|bonus|activity|account|wallet|profile|more|menu/i;"
            + "var INTER_SEL='button,a,[role=button],[role=menuitem],[role=tab],[role=menuitemcheckbox],[role=menuitemradio],input[type=button],input[type=submit],.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,[class*=menu-item i],[class*=nav-item i],[class*=tab-item i]';"
            + "function inNav(e){if(!e)return 0;var r=String(e.getAttribute&&e.getAttribute('role')||'').toLowerCase();if(r==='menuitem'||r==='tab'||r==='menuitemcheckbox'||r==='menuitemradio')return 1;var cl=String(e.className||'');if(/menu-item|submenu-title|nav-item|navigation-item|navigation-sub-title|tab-item/i.test(cl))return 1;return !!(e.closest&&e.closest('nav,aside,header,[role=menu],[role=menubar],[role=tablist],.ant-menu,.el-menu,.n-menu,.semi-navigation,[class*=sidebar i],[class*=sidenav i],[class*=menu i],[class*=navbar i]'));}"
            + "function isActTab(e){if(!e)return 0;if(e.getAttribute&&((e.getAttribute('aria-selected')==='true')||(e.getAttribute('aria-current')==='page')||(e.getAttribute('data-state')==='active')))return 1;var t0=tx(e);if(t0&&(t0.charAt(0)==='✓'||t0.charAt(0)==='✔'))return 1;return 0;}"
            + "function elKey(e){if(!e)return '';return (e.tagName||'')+'|'+(e.id||'')+'|'+tx(e).slice(0,24)+'|'+(e.getAttribute&&e.getAttribute('href')||'');}"
            + "function claimableNum(s){var m=String(s||'').match(/(?:可领|今天可领|今日可领)[^\\d$¥]{0,8}[$¥]?\\s*([0-9]+(?:\\.[0-9]+)?)/);return m?parseFloat(m[1]):null;}"
            + "function normFuz(s){return String(s||'').toLowerCase().replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[\\s+\\-·•:：_]/g,'');}"
            + "function splitKw(s){return String(s||'').split(/[\\/|｜,，、\\n]+/).map(function(x){return x.trim();}).filter(Boolean);}"
            + "function elCtxText(e){if(!e||e.nodeType!==1)return '';var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var own=tx(e),cur=e.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var raw=tx(cur);if(own)raw=raw.split(own).join(' ').replace(/\\s+/g,' ').trim();if(raw&&raw.length>=2&&raw.length<=160)return raw.slice(0,90);cur=cur.parentElement;}return '';}"
            + "function ctxOverlap(a,b){var na=normFuz(a),nb=normFuz(b);if(!na||!nb)return 0;if(na.indexOf(nb)>=0||nb.indexOf(na)>=0)return 30;var hits=0,tot=0;for(var i=0;i+2<=nb.length&&tot<16;i+=2){tot++;if(na.indexOf(nb.substr(i,2))>=0)hits++;}return tot?(hits/tot>=0.45?22:(hits/tot>=0.25?12:0)):0;}"
            + "function posScore(e,pos){if(!e||!pos||typeof pos.rx!=='number'||typeof pos.ry!=='number')return {sc:0,dist:9};var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var docH=Math.max(vh,(e.ownerDocument&&e.ownerDocument.documentElement&&e.ownerDocument.documentElement.scrollHeight)||vh);var b=e.getBoundingClientRect();var ex=(b.left+b.width/2)/vw,ey=(b.top+b.height/2)/vh,epy=(b.top+b.height/2+(w.scrollY||0))/docH;var dy=pos.fix?Math.abs(ey-pos.ry):Math.min(Math.abs(ey-pos.ry),typeof pos.py==='number'?Math.abs(epy-pos.py):9);var dist=Math.sqrt(Math.pow(ex-pos.rx,2)+Math.pow(dy,2));var sc=dist<0.08?28:(dist<0.18?18:(dist<0.30?10:0));if(sc&&typeof pos.rw==='number'&&typeof pos.rh==='number'){if(Math.abs(b.width/vw-pos.rw)<0.12&&Math.abs(b.height/vh-pos.rh)<0.06)sc+=6;}return {sc:sc,dist:dist};}var WEAK_ACT=/^(立即签到|马上签到|点击签到|确认签到|开始签到|签到领取|领取奖励|立即领取|领取今日奖励|领取额度|领取福利|补满额度|claim\\s*now|check[-\\s]?in\\s*now)$/i;var WEAK_LBL=/^(每日签到|签到中心|签到页面|签到记录|签到日历|daily\\s*check[-\\s]?in)$/i;var triedEls=[];var __metaCache=null,__metaAt=0,__exactMissAt=0,__exactMissSig='',__exactForce=0,__regionCleared=0,__regionJustPicked=0;"
            + "function markTried(e){if(e&&triedEls.indexOf(e)<0)triedEls.push(e);}"
            + "function isTried(e){if(!e)return 0;for(var i=0;i<triedEls.length;i++){var t=triedEls[i];if(t===e)return 1;try{if(t.contains&&t.contains(e)&&structKind(t)){var eReal=(e.tagName==='BUTTON'||e.tagName==='A'||e.tagName==='INPUT'||(e.getAttribute&&e.getAttribute('role')==='button'));var tReal=(t.tagName==='BUTTON'||t.tagName==='A'||t.tagName==='INPUT'||(t.getAttribute&&t.getAttribute('role')==='button'));if(eReal&&!tReal)continue;return 1;}}catch(ex){}}return 0;}"
            + "function structKind(e){if(!e)return '';var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(e.tagName==='BUTTON'||e.tagName==='INPUT'||r==='button')return 'button';var cl=String(typeof e.className==='string'?e.className:'');if(/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl))return 'button';if(e.tagName==='A')return 'link';return '';}"
            + "function inTabTitle(e){if(!e)return 0;var structBtn=structKind(e)==='button';var n=e;while(n&&n.nodeType===1){var cl=String(typeof n.className==='string'?n.className:'');var r=String((n.getAttribute&&n.getAttribute('role'))||'').toLowerCase();if(r==='tabpanel'||/(?:tabpanel|tab[-_]?(?:panel|pane|content)|tabs[-_]+content|tabpane)/i.test(cl))return 0;if(r==='tab'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio'||r==='tablist')return 1;if(n===e||!structBtn){if(n.getAttribute&&n.getAttribute('aria-selected')==='true')return 1;if(/^H[1-6]$/.test(n.tagName||''))return 1;if(cl&&!/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl)&&/(?:^|[-_\\s])(tab|tabs|tablist|segmented|title|heading)(?:[-_\\s]|$)/i.test(cl))return 1;}if(n.tagName==='BODY')break;n=n.parentElement;}return 0;}"
            + "function isOperable(e){if(!e||inTabTitle(e))return 0;if(structKind(e))return 1;try{var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;return w.getComputedStyle(e).cursor==='pointer'?1:0;}catch(ex){return 0;}}"
            + "function customTag(){var parts=[];try{if(H&&H.text)parts.push('自定义配置『'+H.text+'』('+(H.textSrc||'ckBtnText')+(H.textFrom?'·'+H.textFrom:'')+')');if(H&&H.sel)parts.push('自定义选择器配置『'+String(H.sel).slice(0,32)+'』('+(H.selSrc||'ckBtnSelector')+(H.selFrom?'·'+H.selFrom:'')+')');if(H&&H.anchor&&H.anchor.kw)parts.push('模糊词配置『'+H.anchor.kw+'』('+(H.kwSrc||'ckBtnAnchor.kw')+(H.kwFrom?'·'+H.kwFrom:'')+')');if(H&&H.steps&&H.steps.length)parts.push('含'+H.steps.length+'步菜单');}catch(ex){}return parts.length?parts.join('·'):'无自定义候选词';}"
            + "function srcTag(by){return {'exact-text':'手填全等','exact-kw':'模糊词全等','contains':'自定义包含','region':'区域候选','generic':'通用候选','btn':'通用候选','div':'通用候选','anchor':'锚点定位','kw':'锚点定位','pos':'位置锚点','sel':'自定义选择器','text':'手填词','nav':'菜单导航'}[by]||'通用候选';}"
            + "function elDesc(e){if(!e)return '';var cl=String(typeof e.className==='string'?e.className:'').trim().split(/\\s+/).filter(Boolean).slice(0,3).join('.');return String(e.tagName||'').toLowerCase()+(e.id?'#'+String(e.id).slice(0,24):'')+(cl?'.'+cl.slice(0,40):'');}var disSeen=[];"
            + "function disWait(e){if(!e)return 0;var now=Date.now();for(var i=0;i<disSeen.length;i++){if(disSeen[i].e===e){if(!isDis(e)){disSeen.splice(i,1);return 0;}return now-disSeen[i].t<1500?1:0;}}if(!isDis(e))return 0;disSeen.push({e:e,t:now});return 1;}"
            + "function exactCustomBtn(){if(H&&H.text)return findCustomExact();var handNorm='';var kwNorms=[];try{if(H&&H.text)handNorm=String(H.text).replace(/\\s+/g,'').toLowerCase();if(H&&H.anchor&&H.anchor.kw)kwNorms=splitKw(H.anchor.kw).map(function(w){return String(w||'').replace(/\\s+/g,'').toLowerCase();}).filter(Boolean);}catch(ex){}if(!handNorm&&!kwNorms.length)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex2){return null;}var layers=[null,null,null,null];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||isTried(c))continue;if(c.tagName==='A'&&(inNav(c)||isTabLike(c)))continue;if(isTabLike(c)&&structKind(c)!=='button')continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>40)continue;var sl=s.toLowerCase(),layer=0,by='',containsHand=0;if(handNorm&&sl===handNorm){layer=1;by='exact-text';}else if(kwNorms.indexOf(sl)>=0){layer=2;by='exact-kw';}else if(structKind(c)){if(handNorm&&sl.indexOf(handNorm)>=0){layer=3;by='contains';containsHand=1;}else{for(var wi=0;wi<kwNorms.length;wi++)if(sl.indexOf(kwNorms[wi])>=0){layer=3;by='contains';break;}}}if(!layer)continue;if(layer!==1&&(BD.test(s)||AL.test(s)))continue;"
            + "var p=(structKind(c)?200:0)+candScore(c,s)+(containsHand?50:0);var slot=layers[layer]||(layers[layer]={en:null,enP:-1e9,dis:null,disP:-1e9});if(isDis(c)){if(p>slot.disP){slot.disP=p;slot.dis={e:c,t:t,kind:structKind(c)||btnKind(c),nav:0,by:by,dis:1};}}else if(p>slot.enP){slot.enP=p;slot.en={e:c,t:t,kind:structKind(c)||btnKind(c),nav:0,by:by};}}for(var li=1;li<=3;li++){var sl2=layers[li];if(sl2&&sl2.en)return sl2.en;if(sl2&&sl2.dis)return sl2.dis;}return null;}"
            + "function regionBtnOf(ref){if(!ref)return null;var levels=[],node=ref;for(var d=0;d<7&&node;d++){levels.push(node);if(node.tagName==='BODY')break;node=node.parentElement;}"
            + "function collect(root,structOnly){var list;try{list=root&&root.querySelectorAll?root.querySelectorAll(INTER_SEL+',div,span'):[];}catch(ex){list=[];}var out=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||c===ref||!vs(c)||inTabTitle(c)||isBadAncestor(c)||isTried(c))continue;if(structOnly&&!structKind(c))continue;if(!structKind(c)&&!isOperable(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36)continue;out.push({e:c,t:t,s:s,dis:isDis(c),bad:(BD.test(s)||AL.test(s))?1:0});}return out.filter(function(a){return !out.some(function(b){if(a===b||!a.e.contains||!b.e.contains)return false;var aReal=(a.e.tagName==='BUTTON'||a.e.tagName==='A'||a.e.tagName==='INPUT'||(a.e.getAttribute&&a.e.getAttribute('role')==='button'));var bReal=(b.e.tagName==='BUTTON'||b.e.tagName==='A'||b.e.tagName==='INPUT'||(b.e.getAttribute&&b.e.getAttribute('role')==='button'));if(b.e.contains(a.e)&&bReal&&!aReal)return true;if(a.e.contains(b.e)&&structKind(b.e)&&!aReal)return true;return false;});});}var best=null,bestP=-1e9,bestD=1e18,firstOps=null;"
            + "function scan(ops){for(var i=0;i<ops.length;i++){var a=ops[i];if(a.dis||a.bad)continue;if(a.e.tagName==='A'&&(inNav(a.e)||isTabLike(a.e)))continue;if(!structKind(a.e)&&hasBtnDesc(a.e))continue;var p=candScore(a.e,a.s);var rel=(p>=40||userHit(a.s)||WEAK_ACT.test(a.s)||WEAK_LBL.test(a.s)||STRONG.test(a.s)||EXACT.test(a.s)||CL.test(a.s));if(!rel)continue;var dist=elDist(ref,a.e);if(p>bestP||(p===bestP&&dist<bestD)){bestP=p;bestD=dist;best={e:a.e,t:a.t,kind:structKind(a.e)||btnKind(a.e),nav:0,by:'region'};}}}for(var li=0;li<levels.length;li++){var ops=collect(levels[li],0);if(firstOps===null&&ops.length)firstOps=ops;scan(ops);}if(best)return best;if(firstOps&&firstOps.length===1){var only=firstOps[0];if(!only.dis&&!only.bad&&!(only.e.tagName==='A'&&(inNav(only.e)||isTabLike(only.e)))&&!(!structKind(only.e)&&hasBtnDesc(only.e)))return {e:only.e,t:only.t,kind:structKind(only.e)||btnKind(only.e),nav:0,by:'region'};}return null;}"
            + "function isTabLike(e){if(!e)return 0;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='tab'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio')return 1;if(e.getAttribute&&(e.getAttribute('aria-selected')==='true'||e.getAttribute('aria-current')==='page'))return 1;var cl=String(typeof e.className==='string'?e.className:'');if(e.tagName==='BUTTON'||e.tagName==='INPUT')return /(?:^|[-_\\s])(tab|tabs|segmented)(?:[-_\\s]|$)/i.test(cl)&&!/button|btn/i.test(cl)?1:0;if(/^H[1-6]$/.test(e.tagName||''))return 1;if(/(?:^|[-_\\s])(tab|tabs|menu|nav|segmented)(?:[-_\\s]|$)/i.test(cl)&&!/button|btn/i.test(cl))return 1;try{if(inNav(e))return 1;}catch(ex){}return 0;}"
            + "function btnKind(e){if(!e)return 'none';var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='tab'||r==='menuitem')return 'tab';if(/^H[1-6]$/.test(e.tagName||''))return 'title';if(e.tagName==='BUTTON'||e.tagName==='INPUT'||r==='button')return 'button';if(e.tagName==='A')return 'link';return String(e.tagName||'div').toLowerCase();}"
            + "function userKws(){var out=[];try{if(typeof H!=='undefined'&&H){if(H.text)out=out.concat(splitKw(H.text));if(H.anchor&&H.anchor.kw)out=out.concat(splitKw(H.anchor.kw));if(H.steps)for(var i=0;i<H.steps.length;i++){var st=H.steps[i];if(st&&st.text)out=out.concat(splitKw(st.text));if(st&&st.kw)out=out.concat(splitKw(st.kw));}}}catch(ex){}var seen={},res=[];for(var j=0;j<out.length;j++){var k=String(out[j]||'').replace(/\\s+/g,'').toLowerCase();if(k&&!seen[k]){seen[k]=1;res.push(k);}}return res;}"
            + "function userHit(s){s=String(s||'').replace(/\\s+/g,'').toLowerCase();if(!s)return 0;var ks=userKws(),best=0;for(var i=0;i<ks.length;i++){var k=ks[i];if(s===k)return 2;if(s.indexOf(k)>=0||(s.length>=2&&k.indexOf(s)>=0))best=1;}return best;}"
            + "function candScore(e,s){s=String(s||'').replace(/\\s+/g,'');if(!e||!s)return -999;if(isTried(e))return -999;if(inTabTitle(e))return -999;var uh=userHit(s);var weak=WEAK_ACT.test(s)?8:(/^(签到|领取|打卡|每日打卡)$/.test(s)?6:(WEAK_LBL.test(s)?4:(STRONG.test(s)?5:(EXACT.test(s)?5:(CL.test(s)?3:0)))));if(!uh&&!weak)return -999;var k=btnKind(e);var p=(uh===2?200:(uh===1?160:0))+weak;if(k==='button')p+=50;else if(k==='link')p+=36;else if(k==='tab'||k==='title')p-=60;else p+=10;if(isTabLike(e)&&k!=='tab'&&k!=='title')p-=20;return p;}"
            + "function isStructInter(c){if(structKind(c))return 1;if(c.tagName==='BUTTON'||c.tagName==='A'||c.tagName==='INPUT'||(c.getAttribute&&c.getAttribute('role')==='button'))return 1;var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}return cur==='pointer'?1:0;}"
            + "function hasBtnDesc(c){try{var nl=c.querySelectorAll?c.querySelectorAll('button,input,[role=button]'):[];for(var i=0;i<nl.length;i++){var d=nl[i];if(d!==c&&!isTabLike(d)&&(d.tagName==='BUTTON'||d.tagName==='INPUT'||(d.getAttribute&&d.getAttribute('role')==='button')))return 1;}}catch(ex){}return 0;}"
            + "function findStructBtn(root,exclude){var list;try{list=root&&root.querySelectorAll?root.querySelectorAll(INTER_SEL+',div,span'):qaAll(INTER_SEL+',div,span');}catch(ex){return null;}var best=null,bestP=39;for(var i=0;i<list.length;i++){var c=list[i];if(!c||c===exclude||!vs(c)||isDis(c)||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;if(!isStructInter(c))continue;if(c.tagName!=='BUTTON'&&c.tagName!=='INPUT'&&c.tagName!=='A'&&hasBtnDesc(c))continue;var p=candScore(c,s);if(p>bestP){bestP=p;best=c;}}return best?{e:best,t:tx(best),nav:0,kind:btnKind(best),by:'generic'}:null;}"
            + "function elDist(a,b){try{var ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();var dx=(ra.left+ra.width/2)-(rb.left+rb.width/2),dy=(ra.top+ra.height/2)-(rb.top+rb.height/2);return Math.sqrt(dx*dx+dy*dy);}catch(ex){return 1e9;}}"
            + "function findStructBtns(){var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex){return [];}var out=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||isTried(c)||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),ss=t.replace(/\\s+/g,'');if(!ss||ss.length>36||BD.test(ss)||AL.test(ss))continue;if(!isStructInter(c))continue;if(!structKind(c)&&hasBtnDesc(c))continue;var p=candScore(c,ss);if(p>=40)out.push({e:c,t:t,nav:0,kind:btnKind(c),p:p,by:'generic'});}return out;}"
            + "function findNextCand(ref){var _ex=exactCustomBtn();if(_ex)return _ex.dis?null:_ex;if(H&&H.text)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex){return null;}var best=null,bestP=0,bestD=1e18;for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||isTried(c)||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),ss=t.replace(/\\s+/g,'');if(!ss||ss.length>36||BD.test(ss)||AL.test(ss))continue;if(!isStructInter(c))continue;if(!structKind(c)&&hasBtnDesc(c))continue;var p=candScore(c,ss);if(p<40)continue;var d=ref?elDist(ref,c):0;if(p>bestP||(p===bestP&&d<bestD)){bestP=p;bestD=d;best={e:c,t:t,nav:0,kind:structKind(c)||btnKind(c),by:'generic'};}}if(!best&&ref){var reg=regionBtnOf(ref);if(reg)return reg;}return best;}"
            + "function preferStructBtn(cand){if(!cand||!cand.e)return cand;var s=String(cand.t||tx(cand.e)||'').replace(/\\s+/g,'');var k=btnKind(cand.e);if(!isTabLike(cand.e)&&(k==='button'||k==='link')){cand.kind=k;return cand;}var _exactTxt=!!(H&&H.text&&s.toLowerCase()===String(H.text).replace(/\\s+/g,'').toLowerCase());if(!inTabTitle(cand.e)&&!isTabLike(cand.e)&&k!=='tab'&&k!=='title'&&!hasBtnDesc(cand.e)&&(_exactTxt||(userHit(s)===2&&!WEAK_LBL.test(s)&&!WEAK_ACT.test(s))||(userHit(s)&&isOperable(cand.e)))){cand.kind=structKind(cand.e)||k;return cand;}var _reg=regionBtnOf(cand.e);if(_reg&&_reg.e!==cand.e)return _reg;var node=cand.e;for(var d=0;d<5&&node;d++){node=node.parentElement;if(!node)break;var inner=findStructBtn(node,cand.e);if(inner&&inner.e!==cand.e){var inNode=findStructBtns().filter(function(a){try{return node.contains&&node.contains(a.e);}catch(ex){return false;}});if(inNode.length<=1)return inner;break;}}var acts=findStructBtns();if(acts.length===1)return acts[0];if(acts.length>1){acts.sort(function(a,b){return elDist(cand.e,a.e)-elDist(cand.e,b.e);});var d0=elDist(cand.e,acts[0].e),d1=elDist(cand.e,acts[1].e);if(d0<700&&d1>d0+40)return acts[0];}cand.kind=btnKind(cand.e);"
            + "return cand;}"
            + "function ckRetryDecision(o){o=o||{};if(!o.clicked)return 'wait';if((o.rawHits||0)>0||(o.netHits||0)>(o.preHits||0))return 'hold-ambiguous';if(o.stateChanged)return 'hold-ambiguous';if((o.attempts||0)>=3)return 'hold-ambiguous';if((o.elapsedMs||0)>=6000)return 'retry-next';return 'wait';}"
            + "function innerBtnOf(e){if(!e||!e.querySelectorAll)return null;var best=null,bestP=-1,bestL=999;var nl=e.querySelectorAll(INTER_SEL+',div,span,summary,li');for(var i=0;i<nl.length;i++){var c=nl[i];if(c===e||!vs(c)||isDis(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;var inter=!!structKind(c);if(!inter){var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}if(cur!=='pointer')continue;}var p=candScore(c,s);if(p<50&&!(btnKind(c)==='link'&&p>=40))continue;if(p>bestP||(p===bestP&&s.length<bestL)){bestP=p;bestL=s.length;best=c;}}return best;}"
            + "function innerDisOf(e){if(!e||!e.querySelectorAll)return null;var best=null,bestP=-1,bestL=999;var nl=e.querySelectorAll(INTER_SEL+',div,span,summary,li');for(var i=0;i<nl.length;i++){var c=nl[i];if(c===e||!vs(c)||!isDis(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;var inter=!!structKind(c);if(!inter){var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}if(cur!=='pointer')continue;}var p=candScore(c,s);if(p<50&&!(btnKind(c)==='link'&&p>=40))continue;if(p>bestP||(p===bestP&&s.length<bestL)){bestP=p;bestL=s.length;best=c;}}return best;}"
            + "function isCardLike(e){var s=tx(e).replace(/\\s+/g,'');if(EXACT.test(s))return 0;return (s.length>16||(e.children&&e.children.length>0&&STRONG.test(s)))?1:0;}"
            + "function ckClickGate(o){o=o||{};if(o.btnDisabled)return 'wait';if(o.challenge&&!o.token)return 'wait';if(o.delayMs>0&&o.elapsedMs<o.delayMs)return 'wait';if(o.needVisible&&!o.token&&!o.chDone&&!o.challenge&&o.elapsedMs<5000)return 'wait';return 'click';}"
            + "function findByAnchor(anc,fallbackTxt,isStep){if(!anc&&!fallbackTxt)return null;var kws=splitKw((anc&&anc.kw)||'');if(!kws.length&&fallbackTxt)kws=splitKw(fallbackTxt);var wantCtx=(anc&&anc.ctx)||'';var wantPos=(anc&&anc.pos)||null;if(!kws.length&&!wantCtx&&!wantPos)return null;var cands=qaAll(INTER_SEL+',summary,li,div,span');var best=null,bestSc=0,bestBy='anchor',bestAl=null;for(var i=0;i<cands.length;i++){var e=cands[i];if(!vs(e))continue;if(!isStep&&(inTabTitle(e)||isBadAncestor(e)))continue;var tag=e.tagName;if(tag==='DIV'||tag==='SPAN'||tag==='LI'){if(e.children.length>4)continue;var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cur='';try{cur=w.getComputedStyle(e).cursor||'';}catch(ex){}if(cur!=='pointer'&&!e.querySelector('svg,i,img'))continue;}var t=tx(e);if(t.length>48)continue;if(DEL_BD.test(t.replace(/\\s+/g,'')))continue;var sc=0,hitKw=0,hitCtx=0;if(kws.length&&t){var nt=normFuz(t),tl=t.toLowerCase();for(var ki=0;ki<kws.length;ki++){var k=kws[ki],kl=k.toLowerCase(),nk=normFuz(k);if(tl===kl){sc=Math.max(sc,55);hitKw=1;}else if(tl.indexOf(kl)>=0){sc=Math.max(sc,44);hitKw=1;}else if(nk.length>=2&&nt.indexOf(nk)>=0){sc=Math.max(sc,36);hitKw=1;"
            + "}}}if(wantCtx){var cs=ctxOverlap(elCtxText(e),wantCtx);if(cs){sc+=cs;hitCtx=1;}}var ps=wantPos?posScore(e,wantPos):{sc:0,dist:9};sc+=ps.sc;if(!isStep&&hitKw){var _bk=btnKind(e);if(_bk==='button')sc+=30;else if(_bk==='tab'||_bk==='title')sc-=40;if(isTabLike(e)&&_bk!=='tab'&&_bk!=='title')sc-=20;}var ok=(hitKw&&sc>=36)||(hitCtx&&ps.sc>=18&&sc>=34)||(!kws.length&&ps.dist<=0.10&&ps.sc>=28);if(!ok)continue;if(!isStep&&(isDis(e)||AL.test(t.replace(/\\s+/g,'')))){if(!bestAl&&sc>=40)bestAl={e:e,t:t||'已签到'};continue;}if(sc>bestSc){bestSc=sc;best=e;bestBy=hitKw?(hitCtx||ps.sc>=18?'anchor':'kw'):(hitCtx?'anchor':'pos');}}if(best){var _inner=innerBtnOf(best);if(_inner)return {e:_inner,t:tx(_inner),by:bestBy};var _innerDis=innerDisOf(best);if(_innerDis&&!isStep)return {a:{e:_innerDis,t:tx(_innerDis)||'已签到'}};if(!isStep){var _regB=regionBtnOf(best);if(_regB)return {e:_regB.e,t:_regB.t,by:'region'};}if(!isStep&&isCardLike(best))return {cardOnly:{e:best,t:tx(best)}};return {e:best,t:tx(best)||(kws[0]||'anchor'),by:bestBy};}if(bestAl)return {a:bestAl};if(wantPos&&!kws.length){try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);"
            + "var hit=D.elementFromPoint(wantPos.rx*vw,wantPos.ry*vh);if(hit&&hit.closest)hit=hit.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,li,input[type=button],input[type=submit]')||hit;if(hit&&vs(hit)&&!DEL_BD.test(tx(hit).replace(/\\s+/g,''))){var hcur='';try{hcur=window.getComputedStyle(hit).cursor||'';}catch(ex2){}var hr0=hit.getAttribute&&hit.getAttribute('role');if(hit.tagName==='BUTTON'||hit.tagName==='A'||hr0==='button'||hr0==='menuitem'||hr0==='tab'||hcur==='pointer'||(isStep&&hit.querySelector&&hit.querySelector('svg,i,img'))){if(!isStep&&(isDis(hit)||AL.test(tx(hit).replace(/\\s+/g,''))))return {a:{e:hit,t:tx(hit)||'已签到'}};return {e:hit,t:tx(hit)||'pos-btn',by:'pos'};}}}catch(ex3){}}return null;}";
    static String ACT_JS_2 =
            "function findStepEl(st){if(!st)return null;var ds=allDocs();if(st.sel){for(var i=0;i<ds.length;i++){try{var q=ds[i].querySelector(st.sel);if(q&&vs(q)){var qt=tx(q);var uniq=ds[i].querySelectorAll(st.sel).length===1;if(uniq||!st.text||!qt||qt.indexOf(st.text)>=0||st.text.indexOf(qt)>=0)return q;}}catch(e){}}}var mAnc=findByAnchor(st,st.text||'',1);if(mAnc&&mAnc.e)return mAnc.e;if(st.text){var best=null,bestL=999;var c1=qaAll(INTER_SEL+',summary,li');for(var j=0;j<c1.length;j++){var he=c1[j];if(!vs(he))continue;var ht=tx(he);if(!ht||ht.length>42)continue;if(ht===st.text||ht.indexOf(st.text)>=0){if(ht.length<bestL){bestL=ht.length;best=he;}}}if(best)return best;var c2=qaAll('div,span');for(var k=0;k<c2.length;k++){var de=c2[k];if(!vs(de)||de.children.length>3)continue;var dt=tx(de);if(dt&&dt.length<=32&&(dt===st.text||dt.indexOf(st.text)>=0)&&dt.length<bestL){bestL=dt.length;best=de;}}if(best)return best;}if(st.text){var stNorm=String(st.text).replace(/\\s+/g,'').toLowerCase();var c3=qaAll(INTER_SEL+',summary,li,div,span');for(var n3=0;n3<c3.length;n3++){var e3=c3[n3];if(!vs(e3)||(e3.children&&e3.children.length>4))continue;var t3=tx(e3).replace(/\\s+/g,'').toLowerCase();if(t3&&t3.length<=36&&(t3===stNorm||t3.indexOf(stNorm)>=0))return e3;}}if(st.pos&&typeof st.pos.rx==='number'&&typeof st.pos.ry==='number'){try{var vwS=Math.max(1,window.innerWidth||390),vhS=Math.max(1,window.innerHeight||800);var hS=D.elementFromPoint(st.pos.rx*vwS,st.pos.ry*vhS);if(hS&&hS.closest)hS=hS.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,li')||hS;if(hS&&vs(hS)&&hS!==D.body&&hS!==D.documentElement)return hS;}catch(ePs){}}if(st.sel){for(var m=0;m<ds.length;m++){try{var q2=ds[m].querySelector(st.sel);if(q2&&vs(q2))return q2;}catch(e){}}}return null;}var clickedNavs={},expandedSubs={},subExpCnt=0,clickedDrawers={},drawerOpened=0;"
            + "function ensureRegionScroll(reg){if(!reg||!(reg.sy>0))return;if(window.__jzRegScr&&Math.abs((window.scrollY||0)-reg.sy)<=16)return;try{window.scrollTo(0,reg.sy);if(Math.abs((window.scrollY||0)-reg.sy)<=16)window.__jzRegScr=1;}catch(eRs){}}"
            + "function scRaw(){var ds=allDocs(),waitEn=0,cardOnly0=null;if(H&&H.text){var _exF=findCustomExact();if(_exF&&_exF.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_exF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_exF.e,t:_exF.t}};}if(_exF)return{c:_exF,a:null};if(!exactStable())return{c:null,a:null,loading:1,waitExact:1};if(H.sel){for(var _di=0;_di<ds.length;_di++){try{var _nl=ds[_di].querySelectorAll(H.sel);for(var _qi=0;_qi<_nl.length;_qi++){var _q=_nl[_qi];if(!_q||!vs(_q)||isBadAncestor(_q)||inTabTitle(_q)||isTried(_q))continue;var _qt=tx(_q),_qn=_qt.replace(/\\s+/g,'').toLowerCase(),_hn=String(H.text).replace(/\\s+/g,'').toLowerCase();if(_qn&&_qn.indexOf(_hn)<0&&_hn.indexOf(_qn)<0)continue;if(AL.test(_qt))return{c:null,a:{e:_q,t:_qt,alTxt:1}};if(isDis(_q)){if(chDom()||disWait(_q))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_q,t:_qt||H.text}};}return{c:{e:_q,t:_qt||H.text,nav:0,by:'sel',kind:structKind(_q)||btnKind(_q),inIf:_di>0},a:null};}}catch(eSel){}}}if(H.region){if(typeof ensureRegionScroll==='function')ensureRegionScroll(H.region);var _rgF=regionBtnIn(H.region);if(_rgF&&_rgF.dis){if(chDom()||disWait(_rgF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgF.e,t:_rgF.t}};"
            + "}if(_rgF)return{c:_rgF,a:null};var _rgAlF=typeof regionAlreadyIn==='function'?regionAlreadyIn(H.region):null;if(_rgAlF)return{c:null,a:_rgAlF};var _rgPtF=typeof regionPointCand==='function'?regionPointCand(H.region):null;if(_rgPtF&&_rgPtF.alTxt)return{c:null,a:_rgPtF};if(_rgPtF&&_rgPtF.dis){if(chDom()||disWait(_rgPtF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgPtF.e,t:_rgPtF.t}};}if(_rgPtF)return{c:_rgPtF,a:null};}var _vrF=findCustomVariant();if(_vrF&&_vrF.al)return{c:null,a:{e:_vrF.e,t:_vrF.t,alTxt:1}};if(_vrF&&_vrF.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_vrF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_vrF.e,t:_vrF.t}};}if(_vrF)return{c:_vrF,a:null};return{c:null,a:null,needRegion:1,blind:allDocsMeta().blind};}if(H&&H.region){if(typeof ensureRegionScroll==='function')ensureRegionScroll(H.region);var _rgOnly=regionBtnIn(H.region);if(_rgOnly&&_rgOnly.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_rgOnly.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgOnly.e,t:_rgOnly.t}};}if(_rgOnly)return{c:_rgOnly,a:null};var _rgAl=typeof regionAlreadyIn==='function'?regionAlreadyIn(H.region):null;if(_rgAl)return{c:null,a:_rgAl};var _rgPt=typeof regionPointCand==='function'?regionPointCand(H.region):null;if(_rgPt&&_rgPt.alTxt)return{c:null,a:_rgPt};if(_rgPt&&_rgPt.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_rgPt.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgPt.e,t:_rgPt.t}};}if(_rgPt)return{c:_rgPt,a:null};}if(H&&H.sel){for(var di=0;di<ds.length;di++){try{var nl=ds[di].querySelectorAll(H.sel);var q=nl.length?nl[0]:null;if(q&&vs(q)&&!inTabTitle(q)&&!(H.text&&tx(q)&&tx(q).replace(/\\s+/g,'').indexOf(String(H.text).replace(/\\s+/g,''))<0&&!structKind(q)&&!isOperable(q))){var qt=tx(q)||'';if(LOAD_RE.test(qt))return{c:null,a:null,loading:1};var qd=isDis(q);var normQt=qt.replace(/\\d+/g,'#'),normHt=String(H.text||'').replace(/\\d+/g,'#');var txtOk=(nl.length===1)||!H.text||!qt||qt.indexOf(H.text)>=0||normQt.indexOf(normHt)>=0||AL.test(qt);if(txtOk&&H.text&&qt){var _qN=qt.replace(/\\s+/g,'').toLowerCase(),_hN=String(H.text).replace(/\\s+/g,'').toLowerCase();if(_qN&&_hN&&_qN.indexOf(_hN)<0&&_hN.indexOf(_qN)<0){var _exS=exactCustomBtn();if(_exS&&_exS.by==='exact-text'&&_exS.e!==q&&!(q.contains&&q.contains(_exS.e))&&!(_exS.e.contains&&_exS.e.contains(q)))txtOk=0;}}if(txtOk){if(AL.test(qt))return{c:null,a:{e:q,t:qt||H.text||'已签到',alTxt:1}};if(qd){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(q))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:q,t:qt||H.text||'已签到'}};"
            + "}if(!DEL_BD.test(qt.replace(/\\s+/g,''))){var _iq=innerBtnOf(q);var _iqd=_iq?null:innerDisOf(q);if(_iqd&&isCardLike(q)){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_iqd))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_iqd,t:tx(_iqd)||qt||H.text||'已签到'}};}return{c:{e:_iq||q,t:(_iq?tx(_iq):qt)||H.text||'custom',by:'sel',nav:0,inIf:di>0},a:null};}}}}catch(e){}}}var _exB=exactCustomBtn();if(_exB&&_exB.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_exB.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_exB.e,t:_exB.t}};}if(_exB)return{c:_exB,a:null};if(H&&H.anchor){var ma=findByAnchor(H.anchor,H.text||'',0);if(ma&&ma.cardOnly)cardOnly0=ma.cardOnly;if(ma&&ma.e)return{c:{e:ma.e,t:ma.t,by:ma.by||'anchor',nav:0,inIf:ma.e.ownerDocument!==D},a:null};if(ma&&ma.a){if(AL.test(String(ma.a.t||'').replace(/\\s+/g,'')))return{c:null,a:Object.assign({alTxt:1},ma.a)};if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(ma.a.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:ma.a};}}if(H&&H.text){var bestH=null,bestHL=999,bestHP=-9999;var c1=qaAll(INTER_SEL);for(var j=0;j<c1.length;"
            + "j++){var he=c1[j];if(!vs(he)||isTabLike(he)||inTabTitle(he)||btnKind(he)==='title')continue;var ht=tx(he);if(!ht||ht.length>40)continue;if(ht.indexOf(H.text)>=0){var hd=isDis(he);if(AL.test(ht))return{c:null,a:{e:he,t:ht,alTxt:1}};if(hd){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(he))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:he,t:ht}};}var _hp=candScore(he,ht);if(_hp>bestHP||(_hp===bestHP&&ht.length<bestHL)){bestHP=_hp;bestHL=ht.length;bestH={e:he,t:ht,by:'text',nav:0,inIf:he.ownerDocument!==D};}}}if(bestH)return{c:bestH,a:null};var c2=qaAll('div,span');for(var j2=0;j2<c2.length;j2++){var he2=c2[j2];if(!vs(he2)||he2.children.length>2||inTabTitle(he2)||isTried(he2))continue;var ht2=tx(he2);if(ht2&&ht2.length<=30&&ht2.indexOf(H.text)>=0&&!AL.test(ht2)&&!isDis(he2)&&!innerDisOf(he2)&&ht2.length<bestHL){bestHL=ht2.length;bestH={e:he2,t:ht2,by:'text',nav:0,inIf:he2.ownerDocument!==D};}}if(bestH)return{c:bestH,a:null};}var es=qaAll(INTER_SEL),best=null,bestP=-1,a=null;for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s))continue;var d=isDis(e);"
            + "if(AL.test(s)){if(!a||inNav(a.e))a={e:e,t:t,alTxt:1};continue;}if(d&&(EXACT.test(s)||userHit(s))){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))){waitEn=1;continue;}if(!a)a={e:e,t:t+'(已不可点)'};continue;}if(!d&&(CL.test(s)||userHit(s))){var hr=String(e.getAttribute&&e.getAttribute('href')||'');var isLink=(e.tagName==='A'&&hr&&hr!=='#'&&hr.indexOf('javascript:')!==0);var nav=(inNav(e)||isLink||isActTab(e)||btnKind(e)==='tab')?1:0;if(nav&&(clickedNavs[elKey(e)]||isActTab(e)))continue;var p=nav?20:candScore(e,s);if(e.ownerDocument!==D)p+=5;if(p>bestP){bestP=p;best={e:e,t:t,by:nav?'nav':'btn',nav:nav,inIf:e.ownerDocument!==D};}}}if(a&&a.alTxt&&!inNav(a.e)&&best&&best.nav){best=null;}if(!best&&!a&&waitEn)return{c:null,a:null,loading:1,waitEnable:1};if(!best&&!a){var dvs=qaAll('div,span');for(var k=0;k<dvs.length;k++){var de=dvs[k];if(!vs(de)||de.children.length>2||inNav(de)||inTabTitle(de)||isBadAncestor(de)||isTried(de))continue;var dt=tx(de),w=dt.replace(/\\s+/g,'');if(!w||w.length>16||BD.test(w))continue;var dw=(de.ownerDocument&&de.ownerDocument.defaultView)||window;var cur='';try{cur=dw.getComputedStyle(de).cursor||'';"
            + "}catch(ex){}if(cur!=='pointer'&&!EXACT.test(w))continue;if(AL.test(w)||isDis(de)){if(AL.test(w)){a={e:de,t:dt,alTxt:1};break;}if(EXACT.test(w)&&!chDom()&&(Date.now()-startAt>=Math.max(preDelayMs,6000))){a={e:de,t:dt};break;}continue;}var _dDis=innerDisOf(de);if(_dDis){a={e:_dDis,t:tx(_dDis)||dt};break;}if(CL.test(w)||userHit(w)){best={e:de,t:dt,by:'div',nav:0,inIf:de.ownerDocument!==D};break;}}}if(!best&&!a&&cardOnly0)return{c:null,a:null,cardOnly:cardOnly0};return{c:best,a:a};}"
            + "function sc(){var r=scRaw();if(r&&r.cardOnly&&!r.c){var _exC=exactCustomBtn();var altC=(_exC&&!_exC.dis)?_exC:(regionBtnOf(r.cardOnly.e)||findNextCand(r.cardOnly.e));if(altC)return{c:altC,a:r.a};}if(r&&r.c&&!r.c.nav){if(isTried(r.c.e)){var alt=findNextCand(r.c.e);if(alt)return{c:alt,a:r.a};return{c:null,a:r.a,triedOnly:1};}if(r.c.by!=='exact-text'&&r.c.by!=='region-custom'&&r.c.by!=='region-point'&&r.c.by!=='custom-variant')r.c=preferStructBtn(r.c);if(r.c&&isTried(r.c.e)){var alt2=findNextCand(r.c.e);if(alt2)r.c=alt2;else return{c:null,a:r.a,triedOnly:1};}}return r;}"
            + "function tryExpandMenu(){if(subExpCnt<2){var subs=qaAll('[aria-expanded=false],[data-state=closed],.ant-menu-submenu-title,.el-sub-menu__title,.semi-navigation-sub-title,.n-submenu>.n-menu-item-content');for(var i=0;i<subs.length;i++){var se=subs[i];if(!vs(se))continue;var st=tx(se),ss=st.replace(/\\s+/g,'');if(!ss||ss.length>24||BD.test(ss)||!SUB_P.test(ss))continue;var sk=elKey(se);if(expandedSubs[sk])continue;expandedSubs[sk]=1;subExpCnt++;safeClick(se);return 1;}}if(drawerOpened<2){var drs=qaAll('button[aria-label*=menu i],[role=button][aria-label*=menu i],button[aria-label*=菜单],[role=button][aria-label*=菜单],button[aria-label*=导航],[class*=hamburger i],[class*=menu-toggle i],[class*=menu-btn i],[class*=sidebar-toggle i],[class*=nav-toggle i],.semi-navigation-collapse-btn');for(var j=0;j<drs.length;j++){var de=drs[j];if(!vs(de)||isDis(de))continue;var dt=tx(de);if(dt&&BD.test(dt))continue;var dk='d:'+elKey(de)+':'+j;if(clickedDrawers[dk])continue;clickedDrawers[dk]=1;drawerOpened++;safeClick(de);return 1;"
            + "}var hBtns=qaAll('header button,header [role=button],header a,nav button,nav [role=button],[class*=header i] button,[class*=header i] [role=button],[class*=topbar i] button,[class*=navbar i] button,[class*=navbar i] [role=button]');for(var k=0;k<hBtns.length;k++){var hb=hBtns[k];if(!vs(hb)||isDis(hb))continue;var ht=tx(hb);if(ht&&!/^[☰≡]+$/.test(ht))continue;if(!ht&&!hb.querySelector('svg,i,img'))continue;var hMeta=(String(hb.getAttribute&&hb.getAttribute('aria-label')||'')+' '+String(hb.getAttribute&&hb.getAttribute('title')||'')+' '+String(typeof hb.className==='string'?hb.className:'')).toLowerCase();if(/avatar|user|profile|account|notif|bell|lang|theme|dark|light|close|back|logout|退出/.test(hMeta))continue;var r=hb.getBoundingClientRect();var ww=((hb.ownerDocument&&hb.ownerDocument.defaultView)||window).innerWidth||390;if(r.width>=18&&r.width<=68&&r.height>=18&&r.height<=68&&r.top<100&&r.left<140&&navd===0){var hk='h:'+Math.round(r.left)+':'+Math.round(r.top);if(clickedDrawers[hk])continue;clickedDrawers[hk]=1;drawerOpened++;safeClick(hb);return 1;}}}return 0;"
            + "}var PUB_SFX={'com.cn':1,'net.cn':1,'org.cn':1,'gov.cn':1,'edu.cn':1,'co.uk':1,'org.uk':1,'com.hk':1,'com.tw':1,'co.jp':1,'com.au':1,'pages.dev':1,'workers.dev':1,'vercel.app':1,'netlify.app':1,'github.io':1,'onrender.com':1,'zeabur.app':1,'hf.space':1,'fly.dev':1,'railway.app':1};"
            + "function regDom(h){h=String(h||'').toLowerCase().replace(/^\\[|\\]$/g,'');if(!h)return '';if(/^(\\d+\\.){3}\\d+$/.test(h)||h.indexOf(':')>=0)return h;var ps=h.split('.');if(ps.length<=2)return h;var t2=ps.slice(-2).join('.');return PUB_SFX[t2]?ps.slice(-3).join('.'):t2;}"
            + "function sameSiteHost(u){try{var pu=new URL(u,location.href);var h1=(location.hostname||'').toLowerCase(),h2=(pu.hostname||'').toLowerCase();if(!h1||!h2)return 0;if(h1===h2)return 1;return regDom(h1)===regDom(h2)?1:0;}catch(e){return 0;}}"
            + "function findFrameUrl(){var bad=/challenges\\.cloudflare|turnstile|hcaptcha|recaptcha|captcha|google\\.com|youtube|about:|javascript:/i;var ifs=D.querySelectorAll('iframe[src]');for(var i=0;i<ifs.length;i++){var src=String(ifs[i].src||ifs[i].getAttribute('src')||'').trim();if(/^https?:\\/\\//i.test(src)&&!bad.test(src)&&src!==location.href&&sameSiteHost(src)){var accessible=0;try{var cd=ifs[i].contentDocument;if(cd&&cd.body&&tx(cd.body).length>20)accessible=1;}catch(e){}if(!accessible)return src;}}var ls=D.querySelectorAll('a[href]');for(var j=0;j<ls.length;j++){var a=ls[j],at=tx(a),hr=String(a.href||'').trim();if(/^https?:\\/\\//i.test(hr)&&!bad.test(hr)&&hr!==location.href&&sameSiteHost(hr)&&/新窗口打开|在新窗口打开|open\\s+in\\s+new/i.test(at))return hr;}return '';}"
            + "function pt(){var n=qaAll('[class*=toast],[class*=message],[class*=alert],[role=alert],[class*=notify],[class*=snack]'),o=[];for(var i=0;i<n.length;i++)if(vs(n[i])){var t=tx(n[i]);if(t)o.push(t);}return o.join(' · ');}"
            + "function mok(){var m=qaAll('[role=dialog] button,[class*=modal] button,[class*=dialog] button,[class*=popup] button');for(var i=0;i<m.length;i++){var b=m[i];if(!vs(b)||isDis(b))continue;if(/^(确认|确定|提交|继续|签到|立即签到|领取|验证|确认签到|confirm|submit|ok|verify)$/i.test(tx(b).replace(/\\s+/g,''))){safeClick(b);return 1;}}return 0;}var armedClick=0;var net={ok:0,al:0,alUrl:'',exp:0,err:'',chErr:0,amt:null,quota:null,pts:null,amtExplicit:0,msg:'',hits:0,raw:0,req:null};var clickAttempts=0,lastClickTxt='',lastClickKind='',lastClickBy='',lastClickDesc='';var IGN=/cdn-cgi\\/|sentry|analytics|collect|telemetry|heartbeat|ping|gtag|clarity/i;var CAP=/turnstile|captcha|cf_token|g-recaptcha|h-captcha/i;var BADREQ=/\\/(logout|login|sign-?in|refresh|auth\\/|oauth|pay|order|delete|password|token|key|log|event|track|stat|profile|setting|upload|chat|completions|responses)/i;var CKURL=/check[_-]?in|sign[_-]?in|attendance|welfare|claim|reward|bonus|daily|clock|grant|qiandao|\\/sign(?:$|\\/|\\?|_in_reward)/i;"
            + "function absU(w,u){try{return new URL(String(u||''),(w&&w.location&&w.location.href)||location.href).href;}catch(e){return String(u||'');}}"
            + "function pathQ(w,u){try{var pu=new URL(String(u||''),(w&&w.location&&w.location.href)||location.href);return (pu.pathname+pu.search).toLowerCase();}catch(e){return String(u||'').toLowerCase();}}"
            + "function saveReq(w,u,m,rb,ct,isSem){if(net.req||chT0||cf()||net.chErr)return;if(m==='GET'&&!isSem)return;var au=absU(w,u),pq=pathQ(w,u);if(!/^https?:\\/\\//i.test(au))return;if(BADREQ.test(pq)&&!CKURL.test(pq))return;var bs=typeof rb==='string'?rb.slice(0,500):'';if(CAP.test(pq)||CAP.test(bs))return;if(!CKURL.test(pq)&&!isSem)return;if(m==='GET'&&!CKURL.test(pq))return;net.req={url:au,method:m,body:bs,ct:ct||''};}"
            + "function noteRaw(w,u,m){if(!armedClick)return;var pq=pathQ(w,u),ml=String(m||'GET').toUpperCase();if(IGN.test(pq)||/turnstile|captcha|challenges\\.cloudflare/i.test(pq))return;if(BADREQ.test(pq)&&!CKURL.test(pq))return;if(ml!=='GET'||CKURL.test(pq))net.raw=(net.raw||0)+1;}"
            + "var wakeTk=null;function eatNet(w,u,m,st,body,rb,ct){if(!armedClick)return;var pq=pathQ(w,u),ml=String(m||'GET').toUpperCase();if(IGN.test(pq)||(BADREQ.test(pq)&&!CKURL.test(pq)))return;if(ml==='GET'&&!CKURL.test(pq))return;net.hits++;var j=null;try{j=JSON.parse(body||'');}catch(e){}var msg=(j&&(j.message||j.msg||(j.error&&j.error.message)))||'';var bStr=String(msg||body||'').slice(0,300);if(st===401||st===403){if(j||/unauth|login|登录|失效/i.test(bStr)){net.exp=1;if(wakeTk)wakeTk();}return;}var nc0=function(o){return !!(o&&(o.checked_in===false||o.checked_in_today===false||o.claimed_today===false||o.signed_today===false||o.today_signed===false||o.has_checked_in===false||o.claimed===false));};var explNc=nc0(j)||nc0(j&&j.data)||nc0(j&&j.data&&j.data.stats);if(!explNc&&/already|claimed|已签|已领|已补满|已满|重复签到|明天再来|明日再来/i.test(bStr)){net.al=1;net.alUrl=absU(w,u);net.msg=msg;if(ml!=='GET')saveReq(w,u,ml,rb,ct,1);if(wakeTk)wakeTk();return;}if(st===409){net.err=msg||'HTTP 409 冲突，待核验';if(wakeTk)wakeTk();return;}if(CH_ERR.test(bStr)){net.chErr=1;return;}if(st>=200&&st<300){if(j&&(j.success===false||(typeof j.code==='number'&&j.code!==0))){net.err=msg||('错误码 '+j.code);if(wakeTk)wakeTk();return;}var d=(j&&j.data&&typeof j.data==='object')?j.data:(j||{});var gotAmt=0;var qk=['quota_awarded','quota'];for(var qi=0;qi<qk.length;qi++)if(d[qk[qi]]!=null&&isFinite(Number(d[qk[qi]]))){net.quota=Number(d[qk[qi]]);if(qk[qi]==='quota_awarded')net.amtExplicit=1;gotAmt=1;break;}if(net.quota==null){var pk=['points_awarded','reward_points','awarded_points','points_added','earned_points'];for(var pi=0;pi<pk.length;pi++)if(d[pk[pi]]!=null&&isFinite(Number(d[pk[pi]]))){net.pts=Number(d[pk[pi]]);gotAmt=1;break;}var ak=['amount','reward','bonus','granted','added','claimed_amount','credit'];if(net.pts==null)for(var ai=0;ai<ak.length;ai++)if(d[ak[ai]]!=null&&isFinite(Number(d[ak[ai]]))){if(/积分|point/i.test(bStr)||/points?/i.test(pq)){net.pts=Number(d[ak[ai]]);}else{net.amt=Number(d[ak[ai]]);"
            + "if(ak[ai]!=='credit')net.amtExplicit=1;}gotAmt=1;break;}}if(net.pts==null){var pmT=bStr.match(/[+＋]?\\s*(\\d+(?:\\.\\d+)?)\\s*积分/);if(pmT){net.pts=parseFloat(pmT[1]);gotAmt=1;}}if(ml==='GET'&&!gotAmt&&!OK.test(bStr))return;if(!CKURL.test(pq)&&!gotAmt&&!OK.test(bStr))return;net.ok=1;net.msg=msg;saveReq(w,u,ml,rb,ct,gotAmt||OK.test(bStr)||/success|claimed|ok/i.test(msg));if(wakeTk)wakeTk();return;}if(st>=400){net.err=msg||('HTTP '+st);if(wakeTk)wakeTk();}}"
            + "function armWin(w){if(!w||w.__ACT_NET__)return;w.__ACT_NET__=1;try{if(w.document&&!w.document.__JZ_FORM__){w.document.__JZ_FORM__=1;w.document.addEventListener('submit',function(ev){try{var f=ev.target;noteRaw(w,(f&&f.action)||location.href,'POST');}catch(e){}},true);}}catch(e){}try{if(w.navigator&&w.navigator.sendBeacon&&!w.navigator.__JZ_BEACON__){var ob=w.navigator.sendBeacon.bind(w.navigator);w.navigator.__JZ_BEACON__=1;w.navigator.sendBeacon=function(u,d){noteRaw(w,u,'POST');return ob(u,d);};}}catch(e){}try{var of=w.fetch;if(of)w.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'',m=(o&&o.method)||(i&&i.method)||'GET',rb=(o&&typeof o.body==='string')?o.body:'',ct='';try{if(o&&o.headers){if(typeof o.headers.get==='function')ct=o.headers.get('content-type')||'';else ct=o.headers['Content-Type']||o.headers['content-type']||'';}}catch(e){}noteRaw(w,u,m);return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){eatNet(w,u,m,r.status,t,rb,ct);});}catch(e){}return r;});};}catch(e){}try{var xo=w.XMLHttpRequest.prototype.open,xs=w.XMLHttpRequest.prototype.send,xh=w.XMLHttpRequest.prototype.setRequestHeader;"
            + "w.XMLHttpRequest.prototype.open=function(m,u){this.__am=m;this.__au=u;this.__act='';return xo.apply(this,arguments);};w.XMLHttpRequest.prototype.setRequestHeader=function(k,v){if(String(k||'').toLowerCase()==='content-type')this.__act=String(v||'');return xh.apply(this,arguments);};w.XMLHttpRequest.prototype.send=function(b){noteRaw(w,this.__au,this.__am);var rb=typeof b==='string'?b:'';this.addEventListener('load',function(){try{eatNet(w,this.__au,this.__am,this.status,this.responseText||'',rb,this.__act);}catch(e){}});return xs.apply(this,arguments);};}catch(e){}}"
            + "function armAll(){var ds=allDocs();for(var i=0;i<ds.length;i++){try{armWin(ds[i].defaultView);}catch(e){}}}armAll();var steps=(H&&Array.isArray(H.steps))?H.steps.slice(0,4):[];var stKey='__act_st_'+CB,stepIdx=0,stepWait=0,stepsDone=0,stepTicks=0;"
            + "function readStepIdx(){var v=0;try{v=parseInt(sessionStorage.getItem(stKey)||'0',10)||0;}catch(e){}if(!v){try{var wn=String(window.name||'');if(wn.indexOf('__JZST_:'+CB+':')===0)v=parseInt(wn.split(':')[2]||'0',10)||0;}catch(e){}}return v;}"
            + "function saveStepIdx(v){try{sessionStorage.setItem(stKey,String(v));}catch(e){}try{window.name='__JZST_:'+CB+':'+v;}catch(e){}}stepIdx=readStepIdx();stepsDone=stepIdx;var startAt=Date.now(),lastHref=location.href,preDelayMs=(H&&Number(H.delayMs)>0)?Math.min(30000,Number(H.delayMs)):0,needVis=!!(H&&(H.needVisible||H.resume)),chWaitN=(H&&Number(H.chWaitSec)>0)?Math.max(5,Math.min(30,Math.round(Number(H.chWaitSec)))):14;var tr=0,cw=0,navd=0,sawDisBtn=0;"
            + "function snapAlKeys(){var m={},es=qaAll(INTER_SEL+',div,span');for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e);if(t&&t.length<=36&&AL.test(t.replace(/\\s+/g,'')))m[elKey(e)]=1;}return m;}"
            + "function wt(ct,el0,preNum,inIf,preAlKeys){var pw=0,sc0=0,pc=0,cfW=0,preHits=net.hits,postCkW=0,wtAt=Date.now(),wtHref=location.href,wtTok=cf(),tkT=null;function schedTk(ms){if(tkT){clearTimeout(tkT);tkT=null;}if(!dn)tkT=setTimeout(tk,ms);}wakeTk=function(){if(!dn&&armedClick)schedTk(80);};"
            + "function tk(){pw++;armAll();var t=pt(),b=bodyAll(),h=OK.test(t),s2=sc();var postNum=claimableNum(b);var dropped=(preNum!=null&&preNum>0&&postNum!=null&&postNum<=0.0001);var dis=!!(el0&&(!el0.isConnected||isDis(el0)));var newAl=!!(s2.a&&(!preAlKeys||!preAlKeys[elKey(s2.a.e)]||dis));var chPend=ch()||(CH_ERR.test(t)&&!cf());var hasTok=cf();var passed=!!(chDone||cw>0);if(net.exp){rp({found:true,clicked:true,needLogin:true,chPassed:passed,chMs:chMs,text:net.msg||t||ct});return;}if(net.al||(newAl&&!chPend&&!h&&!net.ok)){rp({found:true,clicked:true,already:true,netAlready:!!net.al,netAlUrl:net.alUrl||'',successHint:h||dropped,netAmt:net.amt||(dropped?preNum:null),netQuota:net.quota,netPts:net.pts,netReq:(passed||net.chErr)?null:net.req,chPassed:passed,chMs:chMs,viaIframe:!!inIf,stepsUsed:stepsDone,navUsed:navd,text:net.msg||t||ct});return;}if(net.ok||h||dropped){rp({found:true,clicked:true,already:!!newAl,successHint:true,netOk:!!net.ok,netAmt:net.amt||(dropped?preNum:null),netQuota:net.quota,netPts:net.pts,netAmtExplicit:!!net.amtExplicit,netMsg:net.msg,netReq:(passed||net.chErr)?null:net.req,btnDis:dis,chPassed:passed,chMs:chMs,viaIframe:!!inIf,stepsUsed:stepsDone,navUsed:navd,text:net.msg||t||ct});return;"
            + "}if(net.err&&!chPend&&!net.chErr){rp({found:true,clicked:true,netErr:net.err,chPassed:passed,chMs:chMs,text:net.err||t||ct});return;}if(!chPend&&!net.err&&!net.chErr&&ckRetryDecision({clicked:true,rawHits:net.raw||0,netHits:net.hits,preHits:preHits,elapsedMs:Date.now()-wtAt,stateChanged:!!(h||newAl||dis||dropped||net.ok||net.al||location.href!==wtHref||(hasTok&&!wtTok)),attempts:clickAttempts})==='retry-next'){if(!pc&&mok()){pc=1;schedTk(1000);return;}markTried(el0);armedClick=0;tr=0;setTimeout(go,300);return;}if(chPend){if(!sc0){sc0=1;preHits=net.hits;}if(pw<16){schedTk(1000);return;}rp({challenge:true,found:true,clicked:true,href:location.href,text:ct});return;}if(sc0||hasTok||net.chErr){cfW++;if(cfW<3&&net.hits<=preHits&&pw<36){schedTk(1100);return;}if(!pc&&net.hits<=preHits&&mok()){pc=1;postCkW=0;schedTk(1200);return;}if(postCkW<5&&pw<38){postCkW++;schedTk(900);return;}}if(pw>=2&&!pc&&net.hits<=preHits&&mok()){pc=1;schedTk(1000);return;}if(pw<((net.raw>0||net.hits>preHits)?14:12)){schedTk(450);return;"
            + "}rp({found:true,clicked:true,already:false,successHint:false,netHits:net.hits,rawHits:net.raw||0,attempts:clickAttempts,clickedText:lastClickTxt,clickedKind:lastClickKind,clickedBy:lastClickBy,clickedDesc:lastClickDesc,noReq:!!(!(net.raw||0)&&net.hits<=preHits),btnDis:dis,chPassed:passed,chMs:chMs,viaIframe:!!inIf,stepsUsed:stepsDone,navUsed:navd,text:t||ct});}schedTk(360);}"
            + "function parseBalNum(s){if(s==null||s==='')return null;var m=String(s).replace(/,/g,'').match(/-?\\d+(?:\\.\\d+)?/);if(!m)return null;var v=parseFloat(m[0]);return (isFinite(v)&&v>=0&&v<1e8)?v:null;}"
            + "function inferBalUnit(lbl,raw){var t=(String(lbl||'')+' '+String(raw||''));if(/\\$|USD|美元|美金/i.test(t))return 'USD';if(/[¥￥]|CNY|RMB|人民币|元\\b/i.test(t))return 'CNY';if(/tokens?/i.test(t))return 'TOKENS';if(/积分|点数|算力|能量|星币|金币|credit|point|coin|score/i.test(t))return 'POINTS';return /[¥￥]/.test(String(raw||''))?'CNY':(/\\$/.test(String(raw||''))?'USD':'POINTS');}"
            + "function isReadBalLogin(){var u=(location.pathname||'')+' '+(location.hash||'');if(/\\/(login|sign-?in|oauth\\/login)(?:[/?#]|$)/i.test(u))return 1;var bt=bodyAll();if(/退出登录|注销|个人中心|可用余额|当前余额|剩余积分|剩余额度|算力|余额|CREDIT|my\\s+account|sign\\s*out|logout/i.test(bt))return 0;var pw=D.querySelector('input[type=password]');if(pw&&vs(pw)){var btns=qaAll('button,input[type=submit]');for(var i=0;i<btns.length;i++){if(vs(btns[i])&&/^(登录|立即登录|账号登录|sign\\s*in|log\\s*in)$/i.test(tx(btns[i])))return 1;}}return 0;}"
            + "function scanStorageBal(){var best=null,ks=['available_balance','remain_balance','remaining_credits','remaining_credit','credit_balance','available_credit','total_credit','balance_points','remain_quota','left_quota','compute_points','balance','credits','credit','points','score','coins','coin'];"
            + "function walk(o,d){if(!o||typeof o!=='object'||d>3)return;for(var i=0;i<ks.length;i++){var k=ks[i];if(o[k]!=null&&o[k]!==''){var v=parseBalNum(o[k]);if(v!=null){var sc=95-i*2+(v>0?35:-50);if(!best||sc>best.sc||(best.v===0&&v>0))best={v:v,unit:inferBalUnit(k,''),label:'ls:'+k,sc:sc};}}}var subs=['data','user','wallet','account','quota','profile','info'];for(var j=0;j<subs.length;j++){if(o[subs[j]]&&typeof o[subs[j]]==='object')walk(o[subs[j]],d+1);}}var sts=[window.localStorage,window.sessionStorage];for(var si=0;si<sts.length;si++){try{var st=sts[si];if(!st)continue;for(var i=0;i<st.length&&i<60;i++){var key=st.key(i),val=st.getItem(key);if(!val||val.length>120000||val.charAt(0)!=='{')continue;try{walk(JSON.parse(val),0);}catch(eJ){}}}catch(eS){}}return best;}"
            + "function scanDomBal(){try{if(H&&H.domBalanceSelector){var selEl=document.querySelector(String(H.domBalanceSelector).slice(0,200));if(selEl){var selTxt=(selEl.innerText||selEl.textContent||'').trim();var selNum=selTxt.match(/-?\\d[\\d,]*(?:\\.\\d+)?/);if(selNum){var selV=parseBalNum(selNum[0]);if(selV!=null){var selScale=Number(H.domBalanceScale)>0?Number(H.domBalanceScale):1;return{v:selV*selScale,unit:String(H.domBalanceCurrency||''),label:'sp:selector',sc:999};}}}}}catch(eSel){}var raw=bodyAll();if(!raw||raw.length<4)return null;var NEG_LBL=/累计|已用|已消耗|历史消费|总消耗|总充值|历史充值|累计充值|单价|花费|消费额|位用户|签到人数|排名|排行|used|spent|consumed|total\\s*cost|price/i;var POS=/(CREDIT\\s*余额|可用余额|当前余额|账户余额|剩余余额|钱包余额|剩余额度|可用额度|当前额度|剩余积分|可用积分|当前积分|我的积分|积分余额|剩余点数|可用点数|点数余额|剩余算力|可用算力|当前算力|算力余额|我的余额|我的算力|available\\s*balance|current\\s*balance|account\\s*balance|remaining\\s*credits?|credit\\s*balance|available\\s*credits?|余额|积分|点数|算力|星币|金币|额度|credits?|balance|points?|quota)/i;var NUM_RE=/([¥￥$]?\\s*\\d[\\d,]*(?:\\.\\d{1,6})?\\s*(?:USD|CNY|RMB|美元|元|积分|点数|算力|tokens?)?)/i;var best=null;"
            + "function consider(lbl,prefixCtx,numStr,bonus){if(!lbl||!numStr||NEG_LBL.test(lbl)||NEG_LBL.test(prefixCtx||''))return;var v=parseBalNum(numStr);if(v==null)return;var hasSym=/[¥￥$]|USD|CNY|积分|点数|算力|token/i.test(numStr);var hasDec=/\\.\\d{1,6}/.test(numStr);if(!hasSym&&!hasDec&&v>=2020&&v<=2035&&Math.floor(v)===v&&bonus<58)return;var u=inferBalUnit(lbl,numStr);var sc=bonus+(hasSym?28:0)+(hasDec?18:0)+(v>0?32:-45)+(lbl.length>=4?18:0);if(!best||sc>best.sc||(best.v===0&&v>0))best={v:v,unit:u,label:lbl.slice(0,24),sc:sc};}var lines=raw.split(/[\\r\\n]+/).map(function(x){return x.replace(/\\s+/g,' ').trim();}).filter(Boolean);for(var i=0;i<lines.length&&i<400;i++){var ln=lines[i];if(ln.length>140)continue;var pm=ln.match(POS);if(pm){var pre=ln.slice(Math.max(0,pm.index-10),pm.index);var after=ln.slice(pm.index+pm[0].length).replace(/^[:：\\s]+/,'').slice(0,48);var nm=after.match(NUM_RE);if(nm){consider(pm[0],pre,nm[1],68);continue;}if(i+1<lines.length&&lines[i+1].length<=40){var nm2=lines[i+1].match(NUM_RE);if(nm2)consider(pm[0],pre,nm2[1],62);}if(i+2<lines.length&&lines[i+2].length<=32&&/^[¥￥$]?\\s*\\d[\\d,]*(?:\\.\\d{1,6})?/.test(lines[i+2])){var nm2b=lines[i+2].match(NUM_RE);"
            + "if(nm2b)consider(pm[0],pre,nm2b[1],56);}if(i>0&&lines[i-1].length<=32){var nm3=lines[i-1].match(NUM_RE);if(nm3&&/^[¥￥$]?\\s*\\d[\\d,]*(?:\\.\\d{1,6})?/.test(lines[i-1]))consider(pm[0],pre,nm3[1],48);}}}return best;}"
            + "function readBalGo(){var pth=location.pathname||'/';if(ch()){if(cw<12){cw++;setTimeout(readBalGo,1000);return;}rp({readBalance:true,ok:false,challenge:true,url:pth,href:location.href});return;}if(hasSkeleton()&&tr<12){tr++;setTimeout(readBalGo,550);return;}tr++;if(isReadBalLogin()&&tr>=3){rp({readBalance:true,ok:false,needLogin:true,url:pth});return;}var bt=bodyAll();var netB=window.__JZ_BAL_NET__||null;var domB=scanDomBal();var stB=scanStorageBal();var cands=[netB,domB,stB].filter(Boolean);var best=null;for(var ci=0;ci<cands.length;ci++){var c=cands[ci];if(!best){best=c;continue;}if(best.v===0&&c.v>0){best=c;continue;}if(best.v>0&&c.v===0)continue;if(c.sc>best.sc)best=c;}var ckDone=!!(bt&&AL.test(bt));if(best&&(best.v>0||tr>=9)){rp({readBalance:true,ok:true,value:best.v,unit:best.unit,label:best.label,checkedIn:ckDone,url:pth});return;}if(tr<15){setTimeout(readBalGo,550);return;}rp({readBalance:true,ok:false,checkedIn:ckDone,url:pth});}if(READ_BAL){setTimeout(readBalGo,450);return;}"
            + "function go(){armAll();if(location.href!==lastHref){lastHref=location.href;startAt=Date.now();chScr=0;__exactForce=0;__regionJustPicked=0;__exactMissAt=0;__exactMissSig='';window.__jzRegScr=0;}var pth=location.pathname||'/';var sPre=(stepIdx<steps.length)?{c:null,a:null}:sc();if(sPre.waitEnable)sawDisBtn=1;if(stepIdx>=steps.length&&sPre.a&&sPre.a.alTxt&&!sPre.c&&tr>=2){rp({dry:DRY,triggerable:true,found:true,already:true,strongAlready:strongAlEl(sPre.a.e,sPre.a.t),strongStruct:strongAlEl(sPre.a.e,sPre.a.t),btnEnabled:false,btnDisabled:!!isDis(sPre.a.e),clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:sPre.a.t,pageStatus:pickPageStatus(bodyAll(),sPre.a.t),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}var _chNow=ch();if(_chNow&&!hasCfField()&&sPre.c&&!sPre.c.nav&&(sawDisBtn||(Date.now()-startAt>=Math.max(preDelayMs,5500)))){_chNow=0;setChVis(0);if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}}if(_chNow){if(cw<chWaitN){cw++;setTimeout(go,1000);return;}rp({dry:DRY,triggerable:false,challenge:true,found:false,clicked:false,url:pth,href:location.href});return;}if(hasSkeleton()&&tr<8){tr++;setTimeout(go,600);return;}if(stepIdx<steps.length&&stepTicks<28){stepTicks++;var curSt=steps[stepIdx],stEl=findStepEl(curSt);if(stEl){stepWait=0;stepIdx++;stepsDone++;saveStepIdx(stepIdx);safeClick(stEl);setTimeout(go,850);return;}stepWait++;"
            + "var sChk=sc();if(stepWait>=4&&((stepIdx+1<steps.length&&findStepEl(steps[stepIdx+1]))||(sChk.c&&!sChk.c.nav)||sChk.a)){stepIdx++;stepWait=0;saveStepIdx(stepIdx);setTimeout(go,220);return;}if(stepWait<8){setTimeout(go,550);return;}stepIdx++;stepWait=0;saveStepIdx(stepIdx);}tr++;var s=sc();if(s.needRegion&&!s.c){if(DRY&&tr<14){tryExpandMenu();tryScrollScan();setTimeout(go,650);return;}rp({dry:DRY,triggerable:false,found:false,needRegion:true,clicked:false,stepsUsed:stepsDone,navUsed:navd,text:regionPrompt(),customTag:customTag(),pageStatus:pickPageStatus(bodyAll(),''),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}if(s.triedOnly){rp({found:true,clicked:true,noReq:true,netHits:0,rawHits:0,attempts:clickAttempts,clickedText:lastClickTxt,clickedKind:lastClickKind,clickedBy:lastClickBy,clickedDesc:lastClickDesc,chPassed:!!(chDone||cw>0),chMs:chMs,url:pth,text:'已点击「'+lastClickTxt+'」('+lastClickKind+'·'+srcTag(lastClickBy)+'·'+lastClickDesc+')后未观测到签到请求·已试'+clickAttempts+'个候选仍无响应，请手动点击签到按钮· '+customTag()+'（候选词以你的自定义为准，内置词仅弱参考）',customTag:customTag()});return;}if(s.cardOnly&&!s.c&&!s.a){if(tr<(DRY?10:20)){setTimeout(go,650);return;"
            + "}rp({dry:DRY,triggerable:false,found:true,cardOnly:true,btnEnabled:false,btnDisabled:false,clicked:false,matchedBy:'anchor',stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:s.cardOnly.t+'· '+customTag(),customTag:customTag(),pageStatus:pickPageStatus(bodyAll(),s.cardOnly.t),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}if(DRY&&s.waitEnable&&tr>=8){rp({dry:true,triggerable:false,found:true,waitEnable:true,btnEnabled:false,btnDisabled:true,clicked:false,matchedBy:'btn',stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:'签到按钮（待人机验证后启用）· '+customTag(),customTag:customTag(),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}if(s.loading||s.waitEnable||(hasLoadingBtn()&&!s.c&&!s.a)){if(tr<24){setTimeout(go,650);return;}}if(s.c){if(s.c.nav&&navd<3){navd++;clickedNavs[elKey(s.c.e)]=1;startAt=Date.now();safeClick(s.c.e);setTimeout(go,1200);return;"
            + "}if(DRY){rp({dry:true,triggerable:!isDis(s.c.e),found:true,btnEnabled:!isDis(s.c.e),btnDisabled:isDis(s.c.e),clicked:false,matchedBy:s.c.by,viaIframe:!!s.c.inIf,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:s.c.t,pageStatus:pickPageStatus(bodyAll(),s.c.t),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}if(ckClickGate({needVisible:needVis,challenge:ch(),token:cf(),chDone:chDone,btnDisabled:isDis(s.c.e),delayMs:preDelayMs,elapsedMs:Date.now()-startAt})!=='click'){setChVis(1);if(tr<40+Math.ceil(preDelayMs/700)){setTimeout(go,700);return;}rp({challenge:true,found:true,clicked:false,href:location.href,text:'安全验证等待超时· '+customTag(),customTag:customTag()});return;}var preN=claimableNum(bodyAll()),preAl=snapAlKeys();var targetE=s.c.e,targetT=s.c.t,targetIf=s.c.inIf,targetBy=s.c.by||'';try{targetE.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(e){try{targetE.scrollIntoView(true);}catch(e2){}}setTimeout(function(){if(dn)return;net={ok:0,al:0,alUrl:'',exp:0,err:'',chErr:0,amt:null,quota:null,pts:null,amtExplicit:0,msg:'',hits:0,raw:0,req:null};armedClick=1;clickAttempts++;lastClickTxt=targetT;lastClickKind=btnKind(targetE);lastClickBy=targetBy;lastClickDesc=elDesc(targetE);"
            + "if(!safeClick(targetE)){rp({found:true,clicked:false,text:targetT});return;}wt(targetT,targetE,preN,targetIf,preAl);},180);return;}if(s.a&&s.a.alTxt&&tr>=5){rp({dry:DRY,triggerable:true,found:true,already:true,strongAlready:strongAlEl(s.a.e,s.a.t),strongStruct:strongAlEl(s.a.e,s.a.t),btnEnabled:false,btnDisabled:!!isDis(s.a.e),clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:s.a.t,pageStatus:pickPageStatus(bodyAll(),s.a.t),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}if(s.a&&!s.a.alTxt&&tr>=8){rp({dry:DRY,triggerable:false,found:true,alreadyHint:true,strongAlready:strongAlEl(s.a&&s.a.e,s.a&&s.a.t),strongStruct:strongAlEl(s.a&&s.a.e,s.a&&s.a.t),btnEnabled:false,btnDisabled:true,clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:(s.a&&s.a.t?s.a.t:'disabled-btn'),pageStatus:pickPageStatus(bodyAll(),s.a&&s.a.t),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}var _btAct=bodyAll();if(!s.c&&!s.a&&tr>=3&&strongAlreadyStruct()){rp({dry:DRY,triggerable:true,found:true,alreadyHint:true,strongAlready:true,strongStruct:true,btnEnabled:false,btnDisabled:false,clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:'page-text',pageStatus:pickPageStatus(_btAct,''),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;"
            + "}var _onCkAct=/每日签到|DAILY\\s+CHECK-?IN|签到前需完成|正在读取当前登录用户|今日已签到|立即签到/i.test(_btAct);if(!_onCkAct&&tr>=2&&tryExpandMenu()){setTimeout(go,850);return;}if(tr>=4&&tryScrollScan()){setTimeout(go,700);return;}if(tr>=2){var fu=findFrameUrl();var jk='__act_j_'+CB;var jumped=0;try{jumped=sessionStorage.getItem(jk)==='1'?1:0;}catch(e){}if(fu&&!jumped){try{sessionStorage.setItem(jk,'1');}catch(e){}location.href=fu;return;}}if(isLg()&&tr>=3){rp({dry:DRY,triggerable:false,needLogin:true,found:false,clicked:false,url:pth});return;}if(tr>=7){var bt=bodyAll();var cn0=claimableNum(bt);if(cn0!=null&&cn0<=0.0001){rp({dry:DRY,triggerable:true,found:true,already:true,btnEnabled:false,btnDisabled:false,clicked:false,text:'quota-zero',pageStatus:pickPageStatus(bt,''),chPassed:!!(chDone||cw>0),chMs:chMs,url:pth});return;}}if(tr<26){setTimeout(go,550);return;}rp({dry:DRY,triggerable:false,found:false,btnEnabled:false,btnDisabled:false,clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,pageStatus:pickPageStatus(bodyAll(),''),url:pth});}setTimeout(go,110);})";
    static String actJs() { return ACT_JS_1 + ACT_JS_2; }
    static String loginJs() { return LOGIN_JS; }
    static String loginPwJs() { return LOGIN_PW_JS; }
    // ==ACT-JS-END==

    /* v2.5.4 webLs state: a fifth off-screen WebView (same shared
     * CookieManager / DOM storage) that reads and writes a station
     * origin's localStorage directly. This is what makes the Sub2
     * token-refresh path safe: the page side reads the refresh token
     * the station's own frontend currently holds (read-current, never
     * a stale stored copy — presenting a stale token can get the whole
     * token family revoked upstream), and after a successful refresh
     * writes the new token pair back so the station's frontend and
     * this app never drift apart. Results via __museWebLsResult. */
    private WebView webLsView;
    private final ArrayDeque<String[]> webLsQueue = new ArrayDeque<String[]>();
    private String webLsCurrent = null;
    private String webLsNonce = null;
    private volatile String webLsExpectedOrigin = "";
    private volatile String webLsReqToken = "";
    private String webLsOp = "";
    private String webLsPairs = "";
    private String webLsCurrentOrigin = "";
    private long webLsCurrentGen = -1L;
    // R-26: strict FIFO for webLs despite async DNS validation reordering.
    private final AtomicLong webLsSeqCounter = new AtomicLong(0L);
    private long webLsNextSeqToRun = 1L;

    /** Receives results from the off-screen WebView used by webLs. */
    public class WebLsSink {
        @JavascriptInterface
        public void report(final String nonce, final String callbackId, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null || !callbackId.equals(webLsCurrent) || !nonce.equals(webLsNonce)) return;
                    boolean stale = currentGenStale(webLsCurrentOrigin, webLsCurrentGen);
                    webLsCurrent = null;
                    webLsNonce = null;
                    deliverWebLsResult(callbackId,
                            stale ? "{\"error\":\"session switched\"}" : payload);
                    pumpWebLs();
                }
            });
        }
    }

    private void deliverWebLsResult(final String callbackId, final String payload) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museWebLsResult && window.__museWebLsResult("
                                    + JSONObject.quote(callbackId) + ", " + safeJsonObjectPayload(payload) + ")",
                            null);
                }
            }
        });
    }

    private void ensureWebLsView() {
        if (webLsView != null) return;
        webLsView = new WebView(this);
        WebSettings s = webLsView.getSettings();
        hardenRemoteWebSettings(s);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webLsView, true);
        webLsView.addJavascriptInterface(new WebLsSink(), "MuseWebLsSink");
        webLsView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                try {
                    if (req != null && req.isForMainFrame() && req.getUrl() != null) {
                        String uStr = req.getUrl().toString();
                        String exp = webLsExpectedOrigin;
                        if (exp.length() > 0 && uStr.startsWith(exp + "/__muse_ls_sandbox")) {
                            Map<String, String> hdrs = new HashMap<String, String>();
                            hdrs.put("Cache-Control", "no-store, no-cache, must-revalidate");
                            return new WebResourceResponse("text/html", "UTF-8", 200, "OK", hdrs,
                                    new ByteArrayInputStream("<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>".getBytes("UTF-8")));
                        }
                    }
                } catch (Exception ignored) {}
                WebResourceResponse blocked = maybeBlockOffscreenResource(req, false);
                if (blocked != null) return blocked;
                return super.shouldInterceptRequest(v, req);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req != null ? req.getUrl() : null;
                if (u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                        || WorkspaceKit.isDisallowedHostLiteral(u.getHost())) return true;
                if (webLsExpectedOrigin.length() > 0 && !webLsExpectedOrigin.equals(originOfUrl(u.toString()))) {
                    return true;
                }
                return false;
            }
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "webls", 0,
                        "localStorage 离屏 WebView 渲染进程退出 didCrash=" + crashed, true);
                WebView dead = webLsView;
                webLsView = null;
                if (dead != null) {
                    try {
                        if (dead.getParent() instanceof ViewGroup) ((ViewGroup) dead.getParent()).removeView(dead);
                        dead.destroy();
                    } catch (Exception ignored) {}
                }
                if (webLsCurrent != null) {
                    String cbId = webLsCurrent;
                    webLsCurrent = null;
                    webLsNonce = null;
                    deliverWebLsResult(cbId, "{\"error\":\"render process gone\"}");
                    pumpWebLs();
                }
                return true;
            }
            @Override
            public void onPageFinished(WebView v, String u) {
                if (webLsCurrent == null) return;
                if (u == null || u.startsWith("about:")) return;
                String reqTok = webLsReqToken;
                if (reqTok.length() > 0 && u.contains("/__muse_ls_sandbox") && !u.contains("r=" + reqTok)) {
                    return;
                }
                if (webLsExpectedOrigin.length() > 0 && !webLsExpectedOrigin.equals(originOfUrl(u))) {
                    String cbId = webLsCurrent;
                    webLsCurrent = null;
                    webLsNonce = null;
                    deliverWebLsResult(cbId, "{\"error\":\"origin mismatch\"}");
                    pumpWebLs();
                    return;
                }
                final String cbId = webLsCurrent;
                final String nonce = webLsNonce;
                final String op = webLsOp;
                final String pairs = webLsPairs;
                uiHandler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (!cbId.equals(webLsCurrent) || webLsView == null) return;
                        if (currentGenStale(webLsCurrentOrigin, webLsCurrentGen)) {
                            webLsCurrent = null;
                            webLsNonce = null;
                            try { webLsView.stopLoading(); webLsView.loadUrl("about:blank"); }
                            catch (Exception ignored) {}
                            deliverWebLsResult(cbId, "{\"error\":\"session switched\"}");
                            pumpWebLs();
                            return;
                        }
                        if (webLsExpectedOrigin.length() > 0 && !webLsExpectedOrigin.equals(originOfUrl(webLsView.getUrl()))) {
                            webLsCurrent = null;
                            webLsNonce = null;
                            deliverWebLsResult(cbId, "{\"error\":\"origin mismatch\"}");
                            pumpWebLs();
                            return;
                        }
                        try {
                            String callJs;
                            if ("capture".equals(op)) {
                                callJs = LS_CAPTURE_JS + "(" + JSONObject.quote(nonce) + "," + JSONObject.quote(cbId) + ")";
                            } else {
                                callJs = LS_WRITE_JS + "(" + JSONObject.quote(nonce) + "," + JSONObject.quote(cbId) + ","
                                        + JSONObject.quote(pairs == null ? "" : pairs) + ")";
                            }
                            webLsView.evaluateJavascript(callJs, null);
                        } catch (Exception e) {
                            webLsCurrent = null;
                            webLsNonce = null;
                            deliverWebLsResult(cbId, "{\"error\":\"ls eval failed\"}");
                            pumpWebLs();
                        }
                    }
                }, 50);
            }
            private void handleLsMainError() {
                if (webLsCurrent != null) {
                    String cbId = webLsCurrent;
                    webLsCurrent = null;
                    webLsNonce = null;
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webls", webLsOp, 0, "localStorage 离屏页加载失败", false);
                    deliverWebLsResult(cbId, "{\"error\":\"ls load failed\"}");
                    pumpWebLs();
                }
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                handleLsMainError();
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                if (Build.VERSION.SDK_INT >= 23) return;
                handleLsMainError();
            }
            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : webLsExpectedOrigin;
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webls-ssl", u, 0, "localStorage 离屏页 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
                handleLsMainError();
            }
        });
    }

    private void pumpWebLs() {
        if (webLsCurrent != null) return;
        String[] req = null;
        // R-26: run strictly in bridge-call order. Async DNS validation can
        // enqueue later calls first; wait for the expected sequence, but
        // give up waiting after 10s so a lost validation callback cannot
        // stall the queue forever.
        while (true) {
            if (webLsQueue.isEmpty()) return;
            String[] expected = null;
            String[] lowest = null;
            long lowestSeq = Long.MAX_VALUE;
            int qn = webLsQueue.size();
            for (int k = 0; k < qn; k++) {
                String[] cand = webLsQueue.poll();
                if (cand == null) break;
                long seq = queueItemLong(cand, 6, -1L);
                if (seq == webLsNextSeqToRun) expected = cand;
                if (seq >= 0 && seq < lowestSeq) { lowestSeq = seq; lowest = cand; }
                webLsQueue.add(cand);
            }
            String[] chosen = expected;
            if (chosen == null && lowest != null) {
                long enqueuedAt = queueItemLong(lowest, 4, 0L) - WEB_LS_QUEUE_TTL_MS;
                if (lowestSeq < webLsNextSeqToRun) {
                    chosen = lowest;
                } else if (System.currentTimeMillis() - enqueuedAt > 10000L) {
                    webLsNextSeqToRun = lowestSeq;
                    chosen = lowest;
                } else {
                    uiHandler.postDelayed(new Runnable() {
                        @Override public void run() { pumpWebLs(); }
                    }, 1000L);
                    return;
                }
            }
            if (chosen == null) return;
            webLsQueue.remove(chosen);
            long chosenSeq = queueItemLong(chosen, 6, -1L);
            if (chosenSeq >= webLsNextSeqToRun) webLsNextSeqToRun = chosenSeq + 1;
            int stale = queueItemStaleState(chosen, 4, 5, 3);
            /* 批二: 写/清操作 epoch 复核(开跑前最后一刻) */
            if (stale == 0 && "write".equals(chosen[1])) {
                long ep = queueItemLong(chosen, 7, -1L);
                if (ep >= 0L && ep != sessionEpochOf(originOfUrl(chosen[0]))) stale = 2;
            }
            if (stale != 0) {
                deliverWebLsResult(chosen[3], stale == 1
                        ? "{\"error\":\"queue timeout\"}"
                        : "{\"error\":\"session switched\"}");
                continue;
            }
            req = chosen;
            break;
        }
        final String[] freq = req;
        ensureWebLsView();
        webLsCurrent = freq[3];
        webLsNonce = genNonce();
        webLsExpectedOrigin = originOfUrl(freq[0]);
        webLsCurrentOrigin = webLsExpectedOrigin;
        webLsCurrentGen = queueItemLong(freq, 5, -1L);
        webLsReqToken = String.valueOf(System.nanoTime());
        webLsOp = freq[1];
        webLsPairs = freq[2];
        final String cbId = freq[3];
        final String targetUrl = (webLsExpectedOrigin.length() > 0)
                ? (webLsExpectedOrigin + "/__muse_ls_sandbox?r=" + webLsReqToken)
                : freq[0];
        try {
            webLsView.loadUrl(targetUrl);
        } catch (Exception e) {
            webLsCurrent = null;
            webLsNonce = null;
            deliverWebLsResult(cbId, "{\"error\":\"ls load failed\"}");
            pumpWebLs();
            return;
        }
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() {
                if (cbId.equals(webLsCurrent)) {
                    webLsCurrent = null;
                    webLsNonce = null;
                    if (webLsView != null) {
                        try { webLsView.stopLoading(); webLsView.loadUrl("about:blank"); }
                        catch (Exception ignored) {}
                    }
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "webls", freq[0], 0, "localStorage 离屏读写超时 (20s)", false);
                    deliverWebLsResult(cbId, "{\"error\":\"ls timeout\"}");
                    pumpWebLs();
                }
            }
        }, 20000);
    }

    // ==LS-CAPTURE-JS-BEGIN==
    static final String LS_CAPTURE_JS =
            "(function(__NONCE__,CB){"
            + "function ls(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}"
            + "var S={token:ls('auth_token'),refresh:ls('refresh_token'),userRaw:'',userId:'',bearer:''};var keys=['auth_user','user'];try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}for(var j=0;j<keys.length;j++){var v=ls(keys[j]);if(!v)continue;var o=null;try{o=JSON.parse(v);}catch(e){}if(o&&typeof o==='object'){if(!S.userId&&o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1'&&(keys[j]==='auth_user'||keys[j]==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined)){S.userId=String(o.id);S.userRaw=v;}var tk=o.token||o.access_token||'';if(tk&&!S.bearer)S.bearer=String(tk);}}if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user');S.bearer=S.token||ls('access_token')||ls('token')||S.bearer||'';"
            + "try{MuseWebLsSink.report(__NONCE__,CB,JSON.stringify(S));}catch(e){}})";
    // ==LS-CAPTURE-JS-END==
    // ==LS-WRITE-JS-BEGIN==
    // J-42/W11 + P1-9: preserve exact list, unlisted token-ish keys
    // (refresh/token/bearer/jwt/session/auth segments, api_key excluded),
    // and any entry whose JSON value nests a refresh/access token
    // (whole entry kept+refilled). Ordinary/lookalike keys still cleared.
    static final String LS_WRITE_JS =
            "(function(__NONCE__,CB,__PAIRS__){var P={};try{P=JSON.parse(__PAIRS__||'{}');}catch(e){}var rb={},ok=true,ca=false,psWait=[];var _KEEP={'refresh_token':1,'access_token':1,'auth_token':1,'token':1,'bearer':1,'bearer_token':1,'jwt':1,'auth_user':1,'user':1,'session_id':1,'sid':1,'session':1,'user_session':1,'refreshToken':1,'accessToken':1,'authToken':1,'id_token':1};function _tokKey(k){var lk=String(k||'').toLowerCase();if(/api[_-]?key|apikey|secret|password|passwd|csrf|xsrf/.test(lk))return 0;return /(^|[._-])(refresh|access|auth|id)?[_-]?(token|bearer|jwt)([._-]|$)|(^|[._-])(session|sid|credential)([._-]|$)/.test(lk)||/refresh|bearer/.test(lk)?1:0;}function _nestedTok(v,d){if(!v||typeof v!=='object'||d>3)return 0;for(var kk in v){var vv=v[kk];if(typeof vv==='string'&&vv.length>=10&&/^(refresh_?token|access_?token|auth_?token|token|bearer|jwt|refreshToken|accessToken|authToken|id_token)$/i.test(kk))return 1;if(vv&&typeof vv==='object'&&_nestedTok(vv,d+1))return 1;}return 0;}function _keepEntry(k,v){if(_KEEP[k])return 1;if(v==null)return 0;var sv=String(v);if(sv.length>65536)return 0;if(_tokKey(k)&&sv.length>=10)return 1;if(sv.charAt(0)==='{'||sv.charAt(0)==='['){try{return _nestedTok(JSON.parse(sv),0);}catch(eP){return 0;}}return 0;}function _clearStore(st,keep){var kept={},keptN=0;if(keep){try{for(var i=0;i<st.length&&keptN<32;i++){var kn=st.key(i);if(kn&&_keepEntry(kn,st.getItem(kn))){kept[kn]=st.getItem(kn);keptN++;}}}catch(eK){}}st.clear();if(keep){try{for(var rk in kept){if(kept[rk]!=null)st.setItem(rk,kept[rk]);}}catch(eK2){}}}var _keepLs=!!P.__preserveRefresh,_keepSs=!!(P.__preserveSessionTokens||P.__preserveSessionStorageTokens||P.__preserveRefresh);try{if(P.__clearAll){ca=true;try{_clearStore(localStorage,_keepLs);}catch(e1){ok=false;}try{_clearStore(sessionStorage,_keepSs);}catch(e2){ok=false;}try{var cs=(document.cookie||'').split(';');var hn=location.hostname||'';var segs=hn.split('.');var doms=['',hn,'.'+hn];for(var si=1;si<=segs.length-2;si++){doms.push('.'+segs.slice(si).join('.'));doms.push(segs.slice(si).join('.'));}var ps=['/','/api','/api/user','/api/v1','/api/admin','/admin','/admin/user-info','/console','/auth','/login','/dashboard'];for(var ci=0;ci<cs.length;ci++){var cn=cs[ci].split('=')[0].trim();if(!cn)continue;for(var pi=0;pi<ps.length;pi++){for(var di=0;di<doms.length;di++){var dm=doms[di]?('; domain='+doms[di]):'';document.cookie=cn+'=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path='+ps[pi]+dm;document.cookie=cn+'=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path='+ps[pi]+dm+'; secure';}}}}catch(e3){}try{if(window.caches&&caches.keys)psWait.push(caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k).catch(function(){});}));}).catch(function(){}));}catch(e4){}try{if(window.indexedDB&&indexedDB.databases)psWait.push(indexedDB.databases().then(function(dbs){dbs.forEach(function(db){if(db&&db.name)try{indexedDB.deleteDatabase(db.name);}catch(e){}});}).catch(function(){}));}catch(e5){}rb.__cleared=localStorage.length;}if(P.__clearLsOnly){try{_clearStore(localStorage,_keepLs);}catch(eL1){}try{_clearStore(sessionStorage,_keepSs);}catch(eL2){}}for(var k in P){if(k==='__clearAll'||k==='__clearLsOnly'||k==='__preserveRefresh'||k==='__preserveSessionTokens'||k==='__preserveSessionStorageTokens')continue;if(k==='__clearSess'||k==='__clearSessionStorage'){try{_clearStore(sessionStorage,_keepSs);}catch(se){}continue;}var v=P[k];if(v===null||v===''){localStorage.removeItem(k);rb[k]=localStorage.getItem(k);if(rb[k]!==null)ok=false;}else{localStorage.setItem(k,String(v));rb[k]=localStorage.getItem(k)||'';if(rb[k]!==String(v))ok=false;}}}catch(e){ok=false;}function done(){try{MuseWebLsSink.report(__NONCE__,CB,JSON.stringify({ok:ok,readback:rb}));}catch(e){}}if(psWait.length){var settled=0;function fin(){if(settled)return;settled=1;done();}Promise.all(psWait).then(fin,fin);setTimeout(fin,250);}else{done();}})";
    // ==LS-WRITE-JS-END==

    /* v2.5.1 webCopyKey state: a fourth off-screen WebView (same shared
     * CookieManager / DOM storage as the other three) that opens a
     * station's token-management page and captures full keys from the
     * page itself — for New API forks whose batch/keys answer cannot be
     * trusted (the page's own reveal/copy controls are the ground
     * truth). Capture order inside COPY_JS: key already visible in the
     * row's DOM text → click the row's reveal/eye control and re-read →
     * click the row's copy control with clipboard writes intercepted
     * in-page. If a copy click happened but the in-page hook saw no
     * write, COPY_JS reports clipboardPending and the sink performs the
     * one allowed system-clipboard read (this feature only, this
     * moment only) before delivering the final result. Before each run
     * the pump plants an anti-stale marker in the clipboard, and the
     * sink refuses any read that still equals the marker, so stale
     * clipboard content can never pose as a captured key. Requests are
     * pumped serially; results return via __museWebCopyResult. */
    private WebView webCopyView;
    private final ArrayDeque<String[]> webCopyQueue = new ArrayDeque<String[]>();
    private String webCopyCurrent = null;
    private String webCopyNonce = null;
    private Runnable webCopyEvalTask = null;
    private long webCopyStartedAt = 0L;
    private String webCopyCurrentOrigin = "";
    private long webCopyCurrentGen = -1L;

    /** Receives results from the off-screen WebView used by webCopyKey. */
    public class WebCopySink {
        @JavascriptInterface
        public void report(final String nonce, final String callbackId, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null || !callbackId.equals(webCopyCurrent) || !nonce.equals(webCopyNonce)) return;
                    if (currentGenStale(webCopyCurrentOrigin, webCopyCurrentGen)) {
                        webCopyCurrent = null;
                        webCopyNonce = null;
                        deliverWebCopyResult(callbackId,
                                "{\"ok\":false,\"rows\":false,\"reason\":\"session-switched\"}");
                        pumpWebCopy();
                        return;
                    }
                    boolean pending = false;
                    try { pending = new JSONObject(payload).optBoolean("clipboardPending", false); }
                    catch (Exception ignored) {}
                    webCopyCurrent = null;
                    webCopyNonce = null;
                    if (pending) {
                        deliverWebCopyResult(callbackId, clipboardAssistResult());
                    } else {
                        deliverWebCopyResult(callbackId, payload);
                    }
                    pumpWebCopy();
                }
            });
        }
    }

    private String clipboardAssistResult() {
        String clip = "";
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null
                    && cm.getPrimaryClip().getItemCount() > 0) {
                boolean fresh = true;
                if (Build.VERSION.SDK_INT >= 26 && cm.getPrimaryClipDescription() != null) {
                    long ts = cm.getPrimaryClipDescription().getTimestamp();
                    if (ts > 0L && ts < webCopyStartedAt - 1000L) fresh = false;
                }
                if (fresh) {
                    CharSequence t = cm.getPrimaryClip().getItemAt(0).getText();
                    if (t != null) clip = t.toString().trim();
                }
            }
        } catch (Exception ignored) {}
        try {
            boolean hasKnownPrefix = clip.matches("^(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}$")
                    || clip.matches("^(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}$")
                    || clip.matches("^(?:AIza[0-9A-Za-z_\\-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})$");
            if (hasKnownPrefix && clip.length() <= 200 && !clip.contains("*")) {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                JSONArray arr = new JSONArray();
                arr.put(clip);
                o.put("keys", arr);
                o.put("via", "native-clipboard");
                o.put("rows", true);
                return o.toString();
            }
        } catch (Exception ignored) {}
        return "{\"ok\":false,\"rows\":true,\"reason\":\"nocapture\"}";
    }

    private void deliverWebCopyResult(final String callbackId, final String payload) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museWebCopyResult && window.__museWebCopyResult("
                                    + JSONObject.quote(callbackId) + ", " + safeJsonObjectPayload(payload) + ")",
                            null);
                }
            }
        });
    }

    private void ensureWebCopyView() {
        if (webCopyView != null) return;
        webCopyView = new WebView(this);
        WebSettings s = webCopyView.getSettings();
        hardenRemoteWebSettings(s);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webCopyView, true);
        webCopyView.addJavascriptInterface(new WebCopySink(), "MuseWebCopySink");
        webCopyView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                WebResourceResponse blocked = maybeBlockOffscreenResource(req, true);
                return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req != null ? req.getUrl() : null;
                return u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                        || WorkspaceKit.isDisallowedHostLiteral(u.getHost());
            }
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "webcopy", 0,
                        "密钥采集离屏 WebView 渲染进程退出 didCrash=" + crashed, true);
                WebView dead = webCopyView;
                webCopyView = null;
                if (dead != null) {
                    try {
                        if (dead.getParent() instanceof ViewGroup) ((ViewGroup) dead.getParent()).removeView(dead);
                        dead.destroy();
                    } catch (Exception ignored) {}
                }
                if (webCopyEvalTask != null) { uiHandler.removeCallbacks(webCopyEvalTask); webCopyEvalTask = null; }
                if (webCopyCurrent != null) {
                    String cbId = webCopyCurrent;
                    webCopyCurrent = null;
                    webCopyNonce = null;
                    deliverWebCopyResult(cbId, "{\"ok\":false,\"rows\":false,\"reason\":\"render-crash\"}");
                    pumpWebCopy();
                }
                return true;
            }
            @Override
            public void onPageStarted(WebView v, String u, android.graphics.Bitmap favicon) {
                super.onPageStarted(v, u, favicon);
                if (webCopyCurrent != null && u != null && !u.startsWith("about:")) {
                    try { v.evaluateJavascript(COPY_NET_HOOK_JS, null); } catch (Exception ignored) {}
                }
            }
            @Override
            public void onPageFinished(WebView v, String u) {
                if (webCopyCurrent == null) return;
                if (u == null || u.startsWith("about:")) return;
                try { v.evaluateJavascript(COPY_NET_HOOK_JS, null); } catch (Exception ignored) {}
                if (webCopyEvalTask != null) uiHandler.removeCallbacks(webCopyEvalTask);
                final String cbId = webCopyCurrent;
                final String nonce = webCopyNonce;
                webCopyEvalTask = new Runnable() {
                    @Override public void run() {
                        if (!cbId.equals(webCopyCurrent) || webCopyView == null) return;
                    if (currentGenStale(webCopyCurrentOrigin, webCopyCurrentGen)) {
                        webCopyCurrent = null;
                        webCopyNonce = null;
                        try { webCopyView.stopLoading(); webCopyView.loadUrl("about:blank"); }
                        catch (Exception ignored) {}
                        deliverWebCopyResult(cbId,
                                "{\"ok\":false,\"rows\":false,\"reason\":\"session-switched\"}");
                        pumpWebCopy();
                        return;
                    }
                        try {
                            webCopyView.evaluateJavascript(
                                    COPY_JS + "(" + JSONObject.quote(nonce) + "," + JSONObject.quote(cbId) + ")", null);
                        } catch (Exception e) {
                            webCopyCurrent = null;
                            webCopyNonce = null;
                            deliverWebCopyResult(cbId,
                                    "{\"ok\":false,\"rows\":false,\"reason\":\"eval-failed\"}");
                            pumpWebCopy();
                        }
                    }
                };
                uiHandler.postDelayed(webCopyEvalTask, 1600);
            }
            private void handleCopyMainError() {
                if (webCopyCurrent != null) {
                    String cbId = webCopyCurrent;
                    webCopyCurrent = null;
                    webCopyNonce = null;
                    if (webCopyEvalTask != null) uiHandler.removeCallbacks(webCopyEvalTask);
                    deliverWebCopyResult(cbId, "{\"ok\":false,\"rows\":false,\"reason\":\"load-failed\"}");
                    pumpWebCopy();
                }
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                handleCopyMainError();
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                if (Build.VERSION.SDK_INT >= 23) return;
                handleCopyMainError();
            }
            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : "webcopy";
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webcopy-ssl", u, 0, "密钥采集离屏页 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
                handleCopyMainError();
            }
        });
    }

    private void pumpWebCopy() {
        if (webCopyCurrent != null) return;
        String[] pickedReq = null;
        while (true) {
            String[] cand = webCopyQueue.poll();
            if (cand == null) break;
            int stale = queueItemStaleState(cand, 2, 3, 1);
            if (stale != 0) {
                deliverWebCopyResult(cand[1], stale == 1
                        ? "{\"ok\":false,\"rows\":false,\"reason\":\"queue-timeout\"}"
                        : "{\"ok\":false,\"rows\":false,\"reason\":\"session-switched\"}");
                continue;
            }
            pickedReq = cand;
            break;
        }
        final String[] req = pickedReq;
        if (req == null) {
            if (webCopyView != null) { try { webCopyView.loadUrl("about:blank"); } catch (Exception ignored) {} }
            return;
        }
        ensureWebCopyView();
        webCopyCurrent = req[1];
        webCopyNonce = genNonce();
        webCopyCurrentOrigin = originOfUrl(req[0]);
        webCopyCurrentGen = queueItemLong(req, 3, -1L);
        webCopyStartedAt = System.currentTimeMillis();
        final String cbId = req[1];
        try {
            webCopyView.loadUrl(req[0]);
        } catch (Exception e) {
            webCopyCurrent = null;
            webCopyNonce = null;
            deliverWebCopyResult(cbId, "{\"ok\":false,\"rows\":false,\"reason\":\"load-failed\"}");
            pumpWebCopy();
            return;
        }
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() {
                if (cbId.equals(webCopyCurrent)) {
                    if (webCopyEvalTask != null) { uiHandler.removeCallbacks(webCopyEvalTask); webCopyEvalTask = null; }
                    webCopyCurrent = null;
                    webCopyNonce = null;
                    if (webCopyView != null) {
                        try { webCopyView.stopLoading(); webCopyView.loadUrl("about:blank"); }
                        catch (Exception ignored) {}
                    }
                    deliverWebCopyResult(cbId, "{\"timeout\":true}");
                    pumpWebCopy();
                }
            }
        }, 45000);
    }

    private static final String COPY_NET_HOOK_JS =
            "(function(){if(window.__jzCopyNetHook)return;window.__jzCopyNetHook=1;window.__jzCopyNetKeys=window.__jzCopyNetKeys||[];"
            + "function fullKey(s){if(!s)return null;var t=String(s).trim();if(t.length<12||t.length>260||/\\*{3,}|•{3,}/.test(t))return null;"
            + "var m=t.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=t.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "if(/^[A-Za-z0-9_\\-]{32,200}$/.test(t)&&/[A-Za-z]/.test(t)&&/[0-9]/.test(t))return t;return null;}"
            + "function add(k){var fk=fullKey(k);if(fk&&window.__jzCopyNetKeys.indexOf(fk)<0&&window.__jzCopyNetKeys.length<20)window.__jzCopyNetKeys.push(fk);}"
            + "function scanObj(o,dep){if(!o||dep>5)return;if(typeof o==='string'){var fk=fullKey(o);if(fk&&/^(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_]/i.test(fk))add(fk);return;}"
            + "if(Array.isArray(o)){for(var i=0;i<o.length&&i<100;i++)scanObj(o[i],dep+1);return;}"
            + "if(typeof o==='object'){var ks=Object.keys(o);for(var j=0;j<ks.length&&j<60;j++){var kk=ks[j],vv=o[kk];"
            + "if(typeof vv==='string'&&/(key|token|secret)/i.test(kk)&&!/(refresh|access_token|session|csrf|jwt|bearer|id_token)/i.test(kk)){add(vv);}else if(typeof vv==='object'&&vv){scanObj(vv,dep+1);}}}}"
            + "function eat(t){if(!t||t.length<12||t.length>400000)return;try{scanObj(JSON.parse(t),0);}catch(e){}}"
            + "try{var of=window.fetch;if(of){window.fetch=function(){return of.apply(this,arguments).then(function(r){try{if(r.status>=200&&r.status<300){r.clone().text().then(eat).catch(function(){});}}catch(e){}return r;});};}}catch(e){}"
            + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__cu=u;return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{if(this.status>=200&&this.status<300)eat(this.responseText||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}"
            + "})();";

    // ==COPY-JS-BEGIN==
    private static final String COPY_JS =
            "(function(__NONCE__,CB){var done=false;function report(o){if(done)return;done=true;try{MuseWebCopySink.report(__NONCE__,CB,JSON.stringify(o||{}));}catch(e){}}"
            + "function vis(el){if(!el||el.nodeType!==1)return false;var p=el;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return false;try{var s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}if(window.innerWidth>40){var r=el.getClientRects();if(!r||!r.length)return false;}return true;}"
            + "function txt(el){var t=(el&&(el.value||el.innerText||el.textContent))||'';return String(t).replace(/\\s+/g,' ').trim();}"
            + "function fullKeyIn(text){if(!text)return null;var s=String(text);if(/\\*{3,}|•{3,}/.test(s))return null;"
            + "var m=s.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=s.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=s.match(/[A-Za-z0-9_\\-]{40,200}/);if(m&&/[A-Za-z]/.test(m[0])&&/[0-9]/.test(m[0]))return m[0];return null;}"
            + "function hasMask(text){return /\\*{3,}|•{3,}/.test(text||'');}"
            + "function hasKeyLike(text){return /(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_][A-Za-z0-9]/i.test(text||'');}"
            + "function attrText(el){if(!el||!el.getAttribute)return '';var parts=[];['value','data-clipboard-text','data-copy','data-key','data-token','title'].forEach(function(a){var v=el.getAttribute(a);if(v)parts.push(v);});if(el.value)parts.push(String(el.value));return parts.join(' ');}"
            + "function harvestDirect(root){var found=[];function push(k){if(k&&found.indexOf(k)<0&&found.length<12)found.push(k);}"
            + "if(Array.isArray(window.__jzCopyNetKeys)){for(var ni=0;ni<window.__jzCopyNetKeys.length;ni++)push(fullKeyIn(window.__jzCopyNetKeys[ni]));}"
            + "var els=(root||document).querySelectorAll('input,textarea,code,pre,[data-clipboard-text],[data-copy],[data-key],[data-token]');"
            + "for(var i=0;i<els.length&&found.length<12;i++){var el=els[i];var at=attrText(el);if(at)push(fullKeyIn(at));if(el.tagName==='CODE'||el.tagName==='PRE'){var tx=txt(el);if(tx&&tx.length<=400)push(fullKeyIn(tx));}}"
            + "return found;}"
            + "function findRows(){var out=[];var all=document.querySelectorAll('tr,li,[class*=row],[class*=Row],[class*=item],[class*=Item],[class*=card],[class*=Card],[class*=token],[class*=Token],[class*=key],[class*=Key],[class*=panel],[class*=box],section,article');"
            + "for(var i=0;i<all.length;i++){var el=all[i];if(!vis(el))continue;var t=txt(el)+' '+attrText(el);if(!t||t.length>700)continue;if(hasMask(t)||hasKeyLike(t)||el.querySelector('input[readonly],code,pre,[data-clipboard-text],[data-copy]')){"
            + "if(hasMask(t)||hasKeyLike(t)||/复制|拷贝|copy|api.?key|密钥|令牌/i.test(t))out.push(el);}}return out;}"
            + "function isLogin(){if(/login|sign-?in/i.test(location.pathname))return true;var pw=document.querySelector('input[type=password]');return !!pw&&!findRows().length&&!harvestDirect(document).length;}"
            + "var REVEAL=/显示|查看|揭示|展开|show|reveal|eye|visible/i;var COPYRE=/复制|拷贝|copy/i;"
            + "function findBtn(row,re){var els=row.querySelectorAll('button,a,[role=button],span,i,svg');for(var i=0;i<els.length;i++){var el=els[i];var lab=txt(el)+' '+(el.getAttribute('title')||'')+' '+(el.getAttribute('aria-label')||'');if(re.test(lab)){var host=el.closest?el.closest('button,a,[role=button]'):null;return host||el;}}return null;}"
            + "var captured=null;"
            + "function armCapture(){try{if(navigator.clipboard&&navigator.clipboard.writeText&&!navigator.clipboard.__museArmed){var orig=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=function(t){captured=String(t||'');try{return orig(t);}catch(e){return Promise.resolve();}};navigator.clipboard.__museArmed=true;}}catch(e){}try{if(!document.__museExecArmed){var oe=document.execCommand.bind(document);document.execCommand=function(cmd){if(String(cmd).toLowerCase()==='copy'){var ae=document.activeElement;var sel='';try{sel=String(window.getSelection()||'');}catch(e){}captured=(ae&&ae.value)?String(ae.value):sel;}return oe.apply(document,arguments);};document.__museExecArmed=true;}}catch(e){}try{if(!document.__museCopyEvArmed){document.addEventListener('copy',function(ev){try{var t='';if(ev.clipboardData&&ev.clipboardData.getData)t=ev.clipboardData.getData('text/plain')||'';if(!t){var ae=document.activeElement;t=(ae&&ae.value)?String(ae.value):String(window.getSelection()||'');}if(t)captured=t;}catch(e){}},true);document.__museCopyEvArmed=true;}}catch(e){}}"
            + "var tries=0;function attempt(){tries++;if(isLogin()){report({ok:false,login:true});return;}"
            + "var direct=harvestDirect(document);if(direct.length){report({ok:true,keys:direct,via:(window.__jzCopyNetKeys&&window.__jzCopyNetKeys.length)?'net':'dom',rows:true});return;}"
            + "var rs=findRows();if(!rs.length){if(tries<7){setTimeout(attempt,900);return;}report({ok:false,rows:false,reason:'norows'});return;}"
            + "var keys=[],via='',pendingCopy=false,idx=0;"
            + "function pushKey(k,v){if(k&&keys.indexOf(k)<0){keys.push(k);if(!via)via=v;}}"
            + "function finish(){var netNow=harvestDirect(document);for(var ni=0;ni<netNow.length;ni++)pushKey(netNow[ni],'net');if(keys.length){report({ok:true,keys:keys,via:via||'dom',rows:true});return;}if(pendingCopy){report({clipboardPending:true,rows:true});return;}report({ok:false,rows:true,reason:'nocapture'});}"
            + "function tryCopy(row,cont){var cp=findBtn(row,COPYRE);if(!cp){cont();return;}armCapture();captured=null;try{cp.click();}catch(e){}setTimeout(function(){var k=captured?fullKeyIn(captured):null;if(!k){var dh=harvestDirect(row);if(dh.length)k=dh[0];}if(k){pushKey(k,'clipboard');}else if(captured===null){pendingCopy=true;}cont();},650);}"
            + "function nextRow(){if(idx>=rs.length||keys.length>=10){finish();return;}var row=rs[idx++];var dh0=harvestDirect(row);if(dh0.length){for(var d0=0;d0<dh0.length;d0++)pushKey(dh0[d0],'dom');nextRow();return;}var k=fullKeyIn(txt(row)+' '+attrText(row));if(k){pushKey(k,'dom');nextRow();return;}var rv=findBtn(row,REVEAL);if(rv){try{rv.click();}catch(e){}setTimeout(function(){var dh1=harvestDirect(row);if(dh1.length){for(var d1=0;d1<dh1.length;d1++)pushKey(dh1[d1],'dom');nextRow();return;}var k2=fullKeyIn(txt(row)+' '+attrText(row));if(k2){pushKey(k2,'dom');nextRow();return;}tryCopy(row,nextRow);},750);return;}tryCopy(row,nextRow);}nextRow();}setTimeout(attempt,400);})";
    // ==COPY-JS-END==

/* v2.3.8 webLogin state: a third off-screen WebView (sharing the login
     * window's CookieManager / DOM storage — never a separate store) that
     * drives a station's login page by itself: clicks the GitHub button,
     * follows the OAuth return, clicks authorize, and captures what the
     * site stored, exactly like the login window's probe does. The moment
     * a human-only step appears (password / 2FA / Turnstile / unknown
     * page / timeout) it stops and reports stage:'human' with a reason —
     * the page side then marks the station 需本人重新登录 and leaves the
     * visible login window as the manual entry. Requests are pumped
     * serially; each terminal result returns via __museWebLoginResult.
     * NOTE: this only runs while the app is open — a fully closed app
     * does nothing; there is no system background service behind it. */
    private WebView webLoginView;
    private final ArrayDeque<String[]> webLoginQueue = new ArrayDeque<String[]>();
    private String webLoginCurrent = null;
    private String webLoginNonce = null;
    private String webLoginOriginHost = "";
    private String webLoginCurrentOrigin = "";
    private String webLoginOAuthPref = "auto";
    private String webLoginAcctKey = "";

    /** J-24: empty/explicit-global acctKey normalizes to "" (no identity);
     *  OAuth save/restore then no-op instead of using a shared slot. */
    private static String normalizeWebLoginAcctKey(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        if (t.length() == 0 || "__global__".equals(t) || "__oauth_global__".equals(t)) return "";
        // 无碰撞编码：% 先编码，分隔/控制字符百分号编码，a|b 与 a_b 不撞槽
        t = t.replace("%", "%25").replace("|", "%7C").replace("\r", "%0D").replace("\n", "%0A").replace("\u0000", "%00");
        if (t.length() > 128) {
            try {
                byte[] h = java.security.MessageDigest.getInstance("SHA-256").digest(t.getBytes("UTF-8"));
                StringBuilder sb = new StringBuilder("h:");
                for (byte b : h) sb.append(String.format("%02x", b & 0xff));
                t = sb.toString();
            } catch (Exception eH) { t = t.substring(0, 128); }
        }
        return MirrorNativeKit.isValidAcctKey(t) ? t : "";
    }
    private long webLoginCurrentGen = -1L;
    private int webLoginActed = 0;
    private int webLoginWaitCount = 0;
    private int webLoginChallengeCount = 0;
    private String webLoginLastWaitUrl = null;
    private Runnable webLoginEvalTask = null;
    private Runnable webLoginTimeoutTask = null;
    private long webLoginStartedAt = 0L;
    private volatile boolean webLoginPromoted = false;
    private LinearLayout webLoginOverlay = null;
    private TextView webLoginOverlayTitle = null;
    private boolean webLoginOverlayNight = false;
    private final ConcurrentHashMap<String, String[]> webLoginPwCreds =
            new ConcurrentHashMap<String, String[]>();

    private void rescheduleWebLoginTimeout(final String cbId, long delayMs) {
        if (webLoginTimeoutTask != null) {
            uiHandler.removeCallbacks(webLoginTimeoutTask);
            webLoginTimeoutTask = null;
        }
        if (cbId == null || cbId.length() == 0) return;
        /* 总上限 240s 硬顶与 JS armTimer 同口径：进度/验证页续期
           也不得越过，实际生效帽 = min(不活动预算, 总上限剩余) */
        if (webLoginStartedAt > 0L) {
            long remainCap = 240000L - (System.currentTimeMillis() - webLoginStartedAt);
            if (remainCap < delayMs) delayMs = Math.max(0L, remainCap);
        }
        webLoginTimeoutTask = new Runnable() {
            @Override public void run() {
                if (cbId.equals(webLoginCurrent)) {
                    if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
                    webLoginTimeoutTask = null;
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    demoteWebLoginOverlay();
                    String stuckUrl = "";
                    if (webLoginView != null) {
                        try { stuckUrl = webLoginView.getUrl() != null ? webLoginView.getUrl() : ""; } catch (Exception ignored) {}
                        try { webLoginView.stopLoading(); webLoginView.loadUrl("about:blank"); } catch (Exception ignored) {}
                    }
                    String stuckHost = MirrorNativeKit.hostOfUrl(stuckUrl);
                    String detailHint = (stuckHost != null && stuckHost.length() > 0 && !stuckHost.equalsIgnoreCase(webLoginOriginHost))
                            ? ("停留在 " + stuckHost + " 响应超时") : "";
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin", webLoginOriginHost, 0,
                            "自动重登流程超时" + (stuckHost != null && stuckHost.length() > 0 ? (" @ " + stuckHost) : ""), false);
                    deliverWebLoginResult(cbId,
                            "{\"stage\":\"human\",\"reason\":\"timeout\",\"detail\":" + JSONObject.quote(detailHint) + "}");
                    pumpWebLogin();
                }
            }
        };
        uiHandler.postDelayed(webLoginTimeoutTask, delayMs);
    }

    private void promoteWebLoginToForeground(final String hintTitle) {
        if (webLoginView == null || rootContainer == null || isFinishing() || isDestroyed()) return;
        try {
            boolean wasPromoted = webLoginPromoted;
            webLoginPromoted = true;
            boolean night;
            String prefTheme = MirrorNativeKit.getThemeMode(this);
            if ("dark".equals(prefTheme)) night = true;
            else if ("light".equals(prefTheme)) night = false;
            else night = (getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                    == android.content.res.Configuration.UI_MODE_NIGHT_YES;
            if (webLoginOverlay != null && webLoginOverlayNight != night) {
                if (webLoginView.getParent() == webLoginOverlay) webLoginOverlay.removeView(webLoginView);
                if (webLoginOverlay.getParent() instanceof ViewGroup) ((ViewGroup) webLoginOverlay.getParent()).removeView(webLoginOverlay);
                webLoginOverlay = null;
                webLoginOverlayTitle = null;
            }
            if (webLoginOverlay == null) {
                webLoginOverlayNight = night;
                float den = getResources().getDisplayMetrics().density;
                int bgCol = night ? 0xFF080A0F : 0xFFF5F5F7;
                int inkCol = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
                int accCol = night ? 0xFF0A84FF : 0xFF0071E3;
                int hairCol = night ? 0x24FFFFFF : 0x18000000;
                LinearLayout overlay = new LinearLayout(this);
                overlay.setOrientation(LinearLayout.VERTICAL);
                overlay.setBackgroundColor(bgCol);
                overlay.setClickable(true);
                overlay.setFocusable(true);

                LinearLayout bar = new LinearLayout(this);
                bar.setOrientation(LinearLayout.HORIZONTAL);
                bar.setGravity(Gravity.CENTER_VERTICAL);
                bar.setBackgroundColor(bgCol);
                int topPad = Math.round(34 * den);
                try {
                    int rid = getResources().getIdentifier("status_bar_height", "dimen", "android");
                    if (rid > 0) topPad = getResources().getDimensionPixelSize(rid) + Math.round(6 * den);
                } catch (Exception ignoredSt) {}
                int hPad = Math.round(14 * den);
                bar.setPadding(hPad, topPad, hPad, Math.round(10 * den));

                TextView titleTv = new TextView(this);
                titleTv.setTextSize(15f);
                titleTv.setTypeface(Typeface.DEFAULT_BOLD);
                titleTv.setTextColor(inkCol);
                titleTv.setSingleLine(true);
                titleTv.setEllipsize(android.text.TextUtils.TruncateAt.END);
                LinearLayout.LayoutParams tLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                tLp.rightMargin = Math.round(10 * den);
                bar.addView(titleTv, tLp);
                webLoginOverlayTitle = titleTv;

                Button skipBtn = new Button(this);
                skipBtn.setText("跳过");
                skipBtn.setAllCaps(false);
                skipBtn.setTextSize(13f);
                skipBtn.setTypeface(Typeface.DEFAULT_BOLD);
                skipBtn.setTextColor(accCol);
                skipBtn.setMinWidth(0);
                skipBtn.setMinimumWidth(0);
                skipBtn.setMinHeight(0);
                skipBtn.setMinimumHeight(0);
                skipBtn.setPadding(Math.round(14 * den), 0, Math.round(14 * den), 0);
                skipBtn.setGravity(Gravity.CENTER);
                GradientDrawable skipFill = new GradientDrawable();
                skipFill.setColor(night ? 0x240A84FF : 0x160071E3);
                skipFill.setCornerRadius(17 * den);
                skipFill.setStroke(Math.max(1, Math.round(den * 0.75f)), night ? 0x380A84FF : 0x280071E3);
                GradientDrawable skipMask = new GradientDrawable();
                skipMask.setColor(0xFFFFFFFF);
                skipMask.setCornerRadius(17 * den);
                skipBtn.setBackground(new RippleDrawable(ColorStateList.valueOf(night ? 0x33FFFFFF : 0x220071E3), skipFill, skipMask));
                if (Build.VERSION.SDK_INT >= 21) skipBtn.setStateListAnimator(null);
                skipBtn.setOnClickListener(new View.OnClickListener() {
                    @Override public void onClick(View v) { dismissPromotedWebLogin(); }
                });
                bar.addView(skipBtn, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, Math.round(34 * den)));
                overlay.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                View div = new View(this);
                div.setBackgroundColor(hairCol);
                overlay.addView(div, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(den * 0.75f))));
                webLoginOverlay = overlay;
            }
            if (webLoginOverlayTitle != null) {
                webLoginOverlayTitle.setText(hintTitle != null && hintTitle.length() > 0
                        ? hintTitle : "自动重登需手动验证 · 完成后自动继续");
            }
            if (webLoginView.getParent() != webLoginOverlay) {
                if (webLoginView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webLoginView.getParent()).removeView(webLoginView);
                }
                webLoginView.setAlpha(1.0f);
                webLoginView.setClickable(true);
                webLoginView.setFocusable(true);
                webLoginView.setFocusableInTouchMode(true);
                webLoginOverlay.addView(webLoginView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            }
            if (webLoginOverlay.getParent() != rootContainer) {
                if (webLoginOverlay.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webLoginOverlay.getParent()).removeView(webLoginOverlay);
                }
                rootContainer.addView(webLoginOverlay, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            }
            webLoginOverlay.setVisibility(View.VISIBLE);
            webLoginOverlay.bringToFront();
            webLoginView.setVisibility(View.VISIBLE);
            webLoginView.onResume();
            webLoginView.requestFocus();
            if (!wasPromoted && webLoginCurrent != null) {
                rescheduleWebLoginTimeout(webLoginCurrent, 135000L);
                deliverWebLoginStage(webLoginCurrent, "已弹出验证页 · " + (hintTitle != null ? hintTitle : "请完成验证"));
            }
        } catch (Exception ignored) {}
    }

    private void demoteWebLoginOverlay() {
        webLoginPromoted = false;
        try {
            if (webLoginView != null && webLoginOverlay != null && webLoginView.getParent() == webLoginOverlay) {
                webLoginOverlay.removeView(webLoginView);
                if (offscreenHost != null) {
                    offscreenHost.addView(webLoginView, new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                }
            }
            if (webLoginOverlay != null) {
                webLoginOverlay.setVisibility(View.GONE);
                if (webLoginOverlay.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webLoginOverlay.getParent()).removeView(webLoginOverlay);
                }
            }
        } catch (Exception ignored) {}
    }

    private void dismissPromotedWebLogin() {
        String cur = webLoginCurrent;
        demoteWebLoginOverlay();
        if (cur != null) {
            if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
            if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
            webLoginCurrent = null;
            webLoginNonce = null;
            webLoginPwCreds.remove(cur);
            if (webLoginView != null) {
                try { webLoginView.stopLoading(); webLoginView.loadUrl("about:blank"); } catch (Exception ignored) {}
            }
            deliverWebLoginResult(cur, "{\"stage\":\"human\",\"reason\":\"skipped\"}");
            pumpWebLogin();
        }
    }

    private void attachWebLoginView() {
        if (webLoginView == null || offscreenHost == null) return;
        demoteWebLoginOverlay();
        try {
            if (webLoginView.getParent() != offscreenHost) {
                if (webLoginView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webLoginView.getParent()).removeView(webLoginView);
                }
                offscreenHost.addView(webLoginView, new FrameLayout.LayoutParams(
                        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            }
            webLoginView.setVisibility(View.VISIBLE);
            webLoginView.onResume();
        } catch (Exception ignored) {}
    }

    private void detachWebLoginView() {
        demoteWebLoginOverlay();
        if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
        if (webLoginView == null) return;
        try { webLoginView.stopLoading(); } catch (Exception ignored) {}
        try { webLoginView.loadUrl("about:blank"); } catch (Exception ignored) {}
        try { webLoginView.onPause(); } catch (Exception ignored) {}
        try {
            if (webLoginView.getParent() instanceof ViewGroup) {
                ((ViewGroup) webLoginView.getParent()).removeView(webLoginView);
            }
        } catch (Exception ignored) {}
    }

    /* Keystore-backed encrypted vault operations are centralized in MirrorNativeKit. */
    private void vaultWrite(String key, String value) {
        MirrorNativeKit.vaultWrite(this, key, value);
    }
    private String vaultRead(String key) {
        return MirrorNativeKit.vaultRead(this, key);
    }
    private boolean vaultRemove(String key) {
        return MirrorNativeKit.vaultRemove(this, key);
    }

    /** Receives stage reports from the off-screen WebView used by webLogin. */
    public class WebLoginSink {
        @JavascriptInterface
        public void report(final String nonce, final String callbackId, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (callbackId == null || nonce == null || !callbackId.equals(webLoginCurrent) || !nonce.equals(webLoginNonce)) return;
                    if (currentGenStale(webLoginCurrentOrigin, webLoginCurrentGen)) {
                        if (webLoginEvalTask != null) {
                            uiHandler.removeCallbacks(webLoginEvalTask);
                            webLoginEvalTask = null;
                        }
                        webLoginCurrent = null;
                        webLoginNonce = null;
                        detachWebLoginView();
                        deliverWebLoginResult(callbackId,
                                "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                        pumpWebLogin();
                        return;
                    }
                    String stage = "";
                    try { stage = new JSONObject(payload).optString("stage", ""); }
                    catch (Exception ignored) {}
                    if ("done".equals(stage) || "human".equals(stage)) {
                        if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
                        if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
                        demoteWebLoginOverlay();
                        final boolean wasPwLogin = webLoginPwCreds.containsKey(callbackId);
                        final String snapAkDone = normalizeWebLoginAcctKey(webLoginAcctKey);
                        final boolean isDoneStage = "done".equals(stage);
                        if (isDoneStage) {
                            /* 批二: 登录成功=新会话身份, 递增 epoch 使排队中的
                               旧 logout 清理/旧令牌写回开跑前被拦下 */
                            bumpSessionEpoch(webLoginCurrentOrigin);
                        }
                        // 后台线程刷 CookieManager 与（仅 OAuth 模式）保存 OAuth 快照，绝不阻塞 Android UI 线程
                        MirrorNativeKit.enqueuePersist(new Runnable() {
                            @Override public void run() {
                                try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
                                if (isDoneStage && !wasPwLogin && MirrorNativeKit.isValidAcctKey(snapAkDone)) {
                                    try { saveOAuthCookieSnapshot(MainActivity.this, snapAkDone); }
                                    catch (Exception eSnap) {
                                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin-oauth", "save-done", 0,
                                                MirrorNativeKit.formatThrowableBrief(eSnap), false);
                                    }
                                }
                            }
                        });
                        if (webLoginView != null) {
                            try { webLoginView.stopLoading(); webLoginView.loadUrl("about:blank"); } catch (Exception ignored) {}
                        }
                        webLoginCurrent = null;
                        webLoginNonce = null;
                        deliverWebLoginResult(callbackId, payload);
                        pumpWebLogin();
                        return;
                    }
                    if ("interact".equals(stage)) {
                        webLoginWaitCount = 0;
                        String rsnI = "";
                        try { rsnI = new JSONObject(payload).optString("reason", ""); } catch (Exception ignored) {}
                        boolean appFg = !isFinishing() && !isDestroyed() && rootContainer != null;
                        if (appFg) {
                            String titleI = "github-2fa".equals(rsnI) ? "请完成 GitHub 两步验证 · 完成后自动继续"
                                    : ("github-device".equals(rsnI) ? "请完成 GitHub 设备验证 · 完成后自动继续"
                                    : ("github-password".equals(rsnI) ? "请登录 GitHub · 登录后自动继续"
                                    : ("linuxdo-password".equals(rsnI) ? "请登录 Linux.do (L站) · 登录后自动继续"
                                    : "请完成验证 · 完成后自动继续")));
                            promoteWebLoginToForeground(titleI);
                            scheduleWebLoginEval(650);
                            return;
                        }
                        if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
                        if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
                        demoteWebLoginOverlay();
                        webLoginCurrent = null;
                        webLoginNonce = null;
                        deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":" + JSONObject.quote(rsnI.length() > 0 ? rsnI : "unknown") + "}");
                        pumpWebLogin();
                        return;
                    }
                    if ("acted".equals(stage)) {
                        webLoginActed++;
                        try {
                            String what = new JSONObject(payload).optString("what", "");
                            if ("github".equals(what) || "github-api".equals(what)) deliverWebLoginStage(callbackId, "跳转 GitHub 授权");
                            else if ("authorize".equals(what) || "linuxdo-authorize".equals(what)) deliverWebLoginStage(callbackId, "自动确认授权");
                            else if ("linuxdo".equals(what) || "linuxdo-api".equals(what)) deliverWebLoginStage(callbackId, "跳转 Linux.do 授权");
                            else if ("pwform".equals(what) || "form".equals(what)) deliverWebLoginStage(callbackId, "已提交账号密码");
                            else if ("goto-login".equals(what)) deliverWebLoginStage(callbackId, "打开登录页");
                        } catch (Exception ignored) {}
                        if (!webLoginPromoted && webLoginActed >= 24) {
                            if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
                            demoteWebLoginOverlay();
                            webLoginCurrent = null;
                            webLoginNonce = null;
                            deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"stuck\"}");
                            pumpWebLogin();
                            return;
                        }
                        if (!webLoginPromoted) rescheduleWebLoginTimeout(callbackId, 75000L);
                        scheduleWebLoginEval(320);
                        return;
                    }
                    if ("challenge".equals(stage)) {
                        webLoginWaitCount = 0;
                        webLoginChallengeCount++;
                        deliverWebLoginStage(callbackId, "检测到人机验证");
                        if (webLoginChallengeCount >= 2 && !webLoginPromoted && !isFinishing() && !isDestroyed()) {
                            promoteWebLoginToForeground("请完成人机验证 · 通过后自动继续");
                        }
                        scheduleWebLoginEval(webLoginPromoted ? 650 : 550);
                        return;
                    }
                    String now = webLoginView != null ? webLoginView.getUrl() : null;
                    if (!webLoginPromoted) {
                        if (now != null && now.equals(webLoginLastWaitUrl)) {
                            webLoginWaitCount++;
                            if (webLoginWaitCount >= 150) {
                                if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
                                demoteWebLoginOverlay();
                                webLoginCurrent = null;
                                webLoginNonce = null;
                                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"timeout\"}");
                                pumpWebLogin();
                                return;
                            }
                        } else {
                            webLoginLastWaitUrl = now;
                            webLoginWaitCount = 1;
                        }
                    }
                    scheduleWebLoginEval(webLoginPromoted ? 550 : 320);
                }
            });
        }
    }

    private void deliverWebLoginStage(final String callbackId, final String stageText) {
        if (callbackId == null || stageText == null || stageText.length() == 0) return;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museWebLoginStage && window.__museWebLoginStage("
                                    + JSONObject.quote(callbackId) + ", " + JSONObject.quote(stageText) + ")",
                            null);
                }
            }
        });
    }

    private void deliverWebLoginResult(final String callbackId, final String payload) {
        if (callbackId != null) webLoginPwCreds.remove(callbackId);
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museWebLoginResult && window.__museWebLoginResult("
                                    + JSONObject.quote(callbackId) + ", " + safeJsonObjectPayload(payload) + ")",
                            null);
                }
            }
        });
    }

    private void ensureWebLoginView() {
        if (webLoginView != null) return;
        webLoginView = new WebView(this);
        WebSettings s = webLoginView.getSettings();
        hardenRemoteWebSettings(s);
        // Never block images on webLoginView so Cloudflare Turnstile / GitHub / Linux.do do not flag headless bot!
        s.setBlockNetworkImage(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        if (webUa != null && webUa.length() > 0) s.setUserAgentString(webUa);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webLoginView, true);
        webLoginView.addJavascriptInterface(new WebLoginSink(), "MuseWebLoginSink");
        webLoginView.setDownloadListener(new DownloadListener() {
            @Override public void onDownloadStart(String url, String ua, String cd, String mt, long len) {
                // Security hardening (Temp Window download guard): block unexpected downloads during auto-login/Turnstile.
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin-dl", webLoginOriginHost, 0,
                        "已拦截自动登录页发起的异常下载请求", false);
            }
        });
        webLoginView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
                final WebView tmp = new WebView(MainActivity.this);
                tmp.setWebViewClient(new WebViewClient() {
                    private boolean redirected = false;
                    private boolean redirectToMain(String targetUrl) {
                        if (redirected) return true;
                        redirected = true;
                        try { tmp.stopLoading(); tmp.destroy(); } catch (Exception ignored) {}
                        if (targetUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(targetUrl)
                                && !WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(targetUrl))
                                && webLoginView != null && webLoginCurrent != null) {
                            String cbNow = webLoginCurrent;
                            boolean pwLocked = webLoginPwCreds.containsKey(cbNow) && webLoginOriginHost.length() > 0;
                            if (!pwLocked || isSameSiteHostForPw(webLoginOriginHost, MirrorNativeKit.hostOfUrl(targetUrl))) {
                                webLoginView.loadUrl(targetUrl);
                            }
                        }
                        return true;
                    }
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                        Uri u = req != null ? req.getUrl() : null;
                        return redirectToMain(u != null ? u.toString() : null);
                    }
                    @Override
                    public void onPageStarted(WebView v, String u, android.graphics.Bitmap fav) {
                        if (u != null && !u.startsWith("about:")) redirectToMain(u);
                    }
                });
                ((WebView.WebViewTransport) resultMsg.obj).setWebView(tmp);
                resultMsg.sendToTarget();
                return true;
            }
        });
        webLoginView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                WebResourceResponse blocked = maybeBlockOffscreenResource(req, true);
                return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req != null ? req.getUrl() : null;
                if (u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                        || WorkspaceKit.isDisallowedHostLiteral(u.getHost())) return true;
                String cb = webLoginCurrent;
                if (cb != null && webLoginPwCreds.containsKey(cb) && webLoginOriginHost.length() > 0) {
                    String h = MirrorNativeKit.hostOfUrl(u.toString());
                    if (!isSameSiteHostForPw(webLoginOriginHost, h)) {
                        return true;
                    }
                }
                return false;
            }
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "weblogin", 0,
                        "自动重登离屏 WebView 渲染进程退出 didCrash=" + crashed, true);
                WebView dead = webLoginView;
                webLoginView = null;
                if (dead != null) {
                    try {
                        if (dead.getParent() instanceof ViewGroup) ((ViewGroup) dead.getParent()).removeView(dead);
                        dead.destroy();
                    } catch (Exception ignored) {}
                }
                if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
                if (webLoginCurrent != null) {
                    String cbId = webLoginCurrent;
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"unknown\"}");
                    pumpWebLogin();
                }
                return true;
            }
            @Override
            public void onPageFinished(WebView v, String u) {
                if (u == null || u.startsWith("about:")) return;
                if (webLoginCurrent != null) {
                    String lowU = u.toLowerCase(Locale.US);
                    String hostU = MirrorNativeKit.hostOfUrl(u);
                    if ("github.com".equalsIgnoreCase(hostU) || hostU.endsWith(".github.com")) {
                        deliverWebLoginStage(webLoginCurrent, "GitHub 授权页");
                        try { CookieManager.getInstance().flush(); } catch (Exception ignoredFl) {}
                        saveOAuthCookieSnapshotAsync(MainActivity.this, normalizeWebLoginAcctKey(webLoginAcctKey));
                    } else if ("connect.linux.do".equalsIgnoreCase(hostU) || "linux.do".equalsIgnoreCase(hostU)) {
                        deliverWebLoginStage(webLoginCurrent, "Linux.do 授权页");
                        try { CookieManager.getInstance().flush(); } catch (Exception ignoredFl2) {}
                        saveOAuthCookieSnapshotAsync(MainActivity.this, normalizeWebLoginAcctKey(webLoginAcctKey));
                    } else if (lowU.contains("/oauth") || lowU.contains("/auth/")) {
                        deliverWebLoginStage(webLoginCurrent, "OAuth 回调校验");
                    } else if (lowU.contains("/login") || lowU.contains("/sign-in") || lowU.contains("/signin")) {
                        deliverWebLoginStage(webLoginCurrent, "已打开登录页");
                    } else {
                        deliverWebLoginStage(webLoginCurrent, "校验会话与余额");
                    }
                    scheduleWebLoginEval(120);
                }
            }
            private void handleLoginMainError(String reasonCode, String detailMsg) {
                if (webLoginCurrent != null) {
                    String cbId = webLoginCurrent;
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    if (webLoginEvalTask != null) uiHandler.removeCallbacks(webLoginEvalTask);
                    webLoginPwCreds.remove(cbId);
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "weblogin", webLoginOriginHost, 0, detailMsg, false);
                    deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"" + reasonCode + "\"}");
                    pumpWebLogin();
                }
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (req != null && !req.isForMainFrame()) return;
                String desc = (Build.VERSION.SDK_INT >= 23 && err != null && err.getDescription() != null)
                        ? err.getDescription().toString() : "network_error";
                // Ignore harmless redirect cancellations (ERR_ABORTED) so OAuth flows can continue
                if (desc != null && desc.contains("ERR_ABORTED")) return;
                handleLoginMainError("net-error", "自动重登离屏页加载失败: " + desc);
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                if (Build.VERSION.SDK_INT >= 23) return;
                if (desc != null && desc.contains("ERR_ABORTED")) return;
                handleLoginMainError("net-error", "自动重登离屏页加载失败: " + desc);
            }
            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : webLoginOriginHost;
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "weblogin-ssl", u, 0, "自动重登离屏页 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
                handleLoginMainError("net-error", "自动重登离屏页 SSL 证书校验失败 primaryError=" + code);
            }
        });
    }

    private void scheduleWebLoginEval(long delayMs) {
        if (webLoginEvalTask != null) uiHandler.removeCallbacks(webLoginEvalTask);
        final String cbId = webLoginCurrent;
        final String nonce = webLoginNonce;
        if (cbId == null || nonce == null) return;
        webLoginEvalTask = new Runnable() {
            @Override public void run() {
                if (!cbId.equals(webLoginCurrent) || webLoginView == null) return;
                if (currentGenStale(webLoginCurrentOrigin, webLoginCurrentGen)) {
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    detachWebLoginView();
                    deliverWebLoginResult(cbId,
                            "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                    pumpWebLogin();
                    return;
                }
                try {
                    String[] pwc = webLoginPwCreds.get(cbId);
                    String curUrl = webLoginView.getUrl();
                    if (pwc != null) {
                        String curHost = MirrorNativeKit.hostOfUrl(curUrl);
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(curUrl)
                                || webLoginOriginHost.length() == 0
                                || !isSameSiteHostForPw(webLoginOriginHost, curHost)) {
                            webLoginCurrent = null;
                            webLoginNonce = null;
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin", webLoginOriginHost, 0,
                                    "已拦截密码自动登录跨站跳转至 " + curHost, false);
                            deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"redirect\"}");
                            pumpWebLogin();
                            return;
                        }
                        String callJs = LOGIN_PW_JS + "("
                                + JSONObject.quote(nonce) + ","
                                + JSONObject.quote(cbId) + ","
                                + JSONObject.quote(webLoginOriginHost) + ","
                                + JSONObject.quote(pwc[0]) + ","
                                + JSONObject.quote(pwc[1]) + ")";
                        webLoginView.evaluateJavascript(callJs, null);
                    } else {
                        String ghUserHint = getSavedGithubLoginUser(MainActivity.this, webLoginAcctKey);
                        String callJs = LOGIN_JS + "("
                                + JSONObject.quote(nonce) + ","
                                + JSONObject.quote(cbId) + ","
                                + JSONObject.quote(webLoginOriginHost) + ","
                                + JSONObject.quote(webLoginOAuthPref != null ? webLoginOAuthPref : "auto") + ","
                                + (webLoginPromoted ? "1" : "0") + ","
                                + JSONObject.quote(ghUserHint) + ")";
                        webLoginView.evaluateJavascript(callJs, null);
                    }
                } catch (Exception e) {
                    webLoginCurrent = null;
                    webLoginNonce = null;
                    deliverWebLoginResult(cbId,
                            "{\"stage\":\"human\",\"reason\":\"unknown\"}");
                    pumpWebLogin();
                }
            }
        };
        uiHandler.postDelayed(webLoginEvalTask, delayMs);
    }

    private static boolean isMultiTenantOrPublicSuffixForPw(String suffix2) {
        if (suffix2 == null || suffix2.length() == 0) return true;
        return "com.cn".equals(suffix2) || "net.cn".equals(suffix2) || "org.cn".equals(suffix2)
                || "gov.cn".equals(suffix2) || "edu.cn".equals(suffix2) || "ac.cn".equals(suffix2)
                || "com.hk".equals(suffix2) || "org.hk".equals(suffix2) || "edu.hk".equals(suffix2)
                || "com.tw".equals(suffix2) || "org.tw".equals(suffix2) || "edu.tw".equals(suffix2)
                || "com.au".equals(suffix2) || "org.au".equals(suffix2) || "edu.au".equals(suffix2)
                || "co.uk".equals(suffix2) || "org.uk".equals(suffix2) || "ac.uk".equals(suffix2)
                || "co.jp".equals(suffix2) || "or.jp".equals(suffix2) || "ne.jp".equals(suffix2)
                || "com.sg".equals(suffix2) || "com.my".equals(suffix2) || "co.kr".equals(suffix2)
                || "edu.kg".equals(suffix2) || "us.kg".equals(suffix2) || "eu.org".equals(suffix2)
                || "vercel.app".equals(suffix2) || "pages.dev".equals(suffix2) || "workers.dev".equals(suffix2)
                || "github.io".equals(suffix2) || "gitlab.io".equals(suffix2) || "netlify.app".equals(suffix2)
                || "zeabur.app".equals(suffix2) || "fly.dev".equals(suffix2) || "railway.app".equals(suffix2)
                || "onrender.com".equals(suffix2) || "herokuapp.com".equals(suffix2) || "azurewebsites.net".equals(suffix2)
                || "tcloudbaseapp.com".equals(suffix2) || "myqcloud.com".equals(suffix2) || "aliyuncs.com".equals(suffix2)
                || "duckdns.org".equals(suffix2) || "hf.space".equals(suffix2) || "replit.app".equals(suffix2);
    }

    static boolean isSameSiteHostForPw(String a, String b) {
        if (a == null || b == null) return false;
        String ha = a.trim().toLowerCase(Locale.US);
        String hb = b.trim().toLowerCase(Locale.US);
        if (ha.length() == 0 || hb.length() == 0) return false;
        if (ha.equals(hb)) return true;
        if (ha.startsWith("www.")) ha = ha.substring(4);
        if (hb.startsWith("www.")) hb = hb.substring(4);
        if (ha.equals(hb)) return true;
        String[] pa = ha.split("\\.");
        String[] pb = hb.split("\\.");
        if (pa.length >= 2 && pb.length >= 2) {
            String ra = pa[pa.length - 2] + "." + pa[pa.length - 1];
            String rb = pb[pb.length - 2] + "." + pb[pb.length - 1];
            if (isMultiTenantOrPublicSuffixForPw(ra) || isMultiTenantOrPublicSuffixForPw(rb)) {
                // Multi-label public suffix or multi-tenant PaaS: require same 3rd-level tenant label
                // (e.g. app.a.com.cn == a.com.cn, but NEVER a.com.cn == b.com.cn or a.vercel.app == b.vercel.app).
                if (pa.length < 3 || pb.length < 3) return false;
                String ta = pa[pa.length - 3] + "." + ra;
                String tb = pb[pb.length - 3] + "." + rb;
                return ta.equals(tb);
            }
            if (ha.endsWith("." + hb) || hb.endsWith("." + ha)) return true;
            if (ra.equals(rb) && pa[pa.length - 2].length() >= 3) return true;
        }
        return false;
    }

    private void pumpWebLogin() {
        if (webLoginCurrent != null) return;
        String[] pickedReq = null;
        while (true) {
            String[] cand = webLoginQueue.poll();
            if (cand == null) break;
            int stale = queueItemStaleState(cand, 3, 4, 1);
            if (stale != 0) {
                deliverWebLoginResult(cand[1], stale == 1
                        ? "{\"stage\":\"human\",\"reason\":\"queue_timeout\"}"
                        : "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                continue;
            }
            pickedReq = cand;
            break;
        }
        final String[] req = pickedReq;
        if (req == null) {
            detachWebLoginView();
            return;
        }
        webLoginAcctKey = normalizeWebLoginAcctKey((req.length > 6) ? req[6] : null);
        ensureWebLoginView();
        webLoginCurrent = req[1];
        webLoginNonce = genNonce();
        webLoginCurrentOrigin = originOfUrl(req[0]);
        webLoginCurrentGen = queueItemLong(req, 4, -1L);
        webLoginOAuthPref = (req.length > 5 && req[5] != null && req[5].length() > 0) ? req[5] : "auto";
        webLoginActed = 0;
        webLoginStartedAt = System.currentTimeMillis();
        webLoginWaitCount = 0;
        webLoginChallengeCount = 0;
        webLoginLastWaitUrl = null;
        webLoginOriginHost = MirrorNativeKit.hostOfUrl(req[0]);
        final String cbId = req[1];
        if (req.length > 2 && req[2] != null) {
            if (!VAULT_PW_KEY_RE.matcher(req[2]).matches()) {
                webLoginCurrent = null;
                webLoginNonce = null;
                deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"password\"}");
                pumpWebLogin();
                return;
            }
            String ent = vaultRead(req[2]);
            if (ent == null || ent.length() == 0) {
                webLoginCurrent = null;
                webLoginNonce = null;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin", webLoginOriginHost, 0,
                        "本地加密库中未读到该站密码（可能未保存或系统密钥曾重置）", false);
                deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"vault_missing\"}");
                pumpWebLogin();
                return;
            }
            String u = null, p = null, boundOrigin = "", boundHost = "";
            try {
                JSONObject o = new JSONObject(ent);
                u = o.optString("u", "");
                p = o.optString("p", "");
                boundOrigin = MirrorNativeKit.originOfUrl(o.optString("origin", ""));
                boundHost = o.optString("host", "").trim().toLowerCase(Locale.US);
            } catch (Exception ignored) {}
            if (u == null || u.length() == 0 || p == null || p.length() == 0) {
                webLoginCurrent = null;
                webLoginNonce = null;
                deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"vault_missing\"}");
                pumpWebLogin();
                return;
            }
            String reqOrigin = MirrorNativeKit.originOfUrl(req[0]);
            if (boundOrigin.length() == 0 && boundHost.length() == 0) {
                /* 旧版未绑定源的本地密码自动就地补绑并迁移至稳定加密格式，不再强迫用户重填 */
                try {
                    JSONObject migrated = new JSONObject();
                    migrated.put("u", u);
                    migrated.put("p", p);
                    migrated.put("origin", reqOrigin);
                    migrated.put("host", webLoginOriginHost);
                    vaultWrite(req[2], migrated.toString());
                    boundOrigin = reqOrigin;
                    boundHost = webLoginOriginHost;
                } catch (Exception ignored) {}
            }
            String boundOriginHost = MirrorNativeKit.hostOfUrl(boundOrigin);
            if (boundOrigin.length() > 0 && !boundOrigin.equalsIgnoreCase(reqOrigin)
                    && !isSameSiteHostForPw(boundOriginHost, webLoginOriginHost)) {
                webLoginCurrent = null;
                webLoginNonce = null;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin", webLoginOriginHost, 0,
                        "安全拦截：密码凭据绑定源 (" + boundOrigin + ") 与目标源 (" + reqOrigin + ") 不一致", false);
                deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"origin_mismatch\"}");
                pumpWebLogin();
                return;
            }
            if (boundHost.length() > 0 && !isSameSiteHostForPw(boundHost, webLoginOriginHost)) {
                webLoginCurrent = null;
                webLoginNonce = null;
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin", webLoginOriginHost, 0,
                        "安全拦截：密码凭据绑定主机 (" + boundHost + ") 与目标 (" + webLoginOriginHost + ") 不一致", false);
                deliverWebLoginResult(cbId, "{\"stage\":\"human\",\"reason\":\"origin_mismatch\"}");
                pumpWebLogin();
                return;
            }
            webLoginPwCreds.put(cbId, new String[]{u, p});
        }
        attachWebLoginView();
        rescheduleWebLoginTimeout(cbId, 90000L);
        final boolean isPwMode = (req.length > 2 && req[2] != null);
        final String loadTargetUrl = req[0];
        final String loadCbId = cbId;
        final String loadNonce = webLoginNonce;
        if (isPwMode) {
            // 密码自动登录不依赖 OAuth Cookie，直接加载目标登录页（避免无 acctKey 时 restoreOAuthCookieSnapshot 必返 false 导致 100% 误报 timeout）
            try {
                webLoginView.loadUrl(loadTargetUrl);
            } catch (Exception e) {
                webLoginCurrent = null;
                webLoginNonce = null;
                deliverWebLoginResult(loadCbId, "{\"stage\":\"human\",\"reason\":\"unknown\"}");
                pumpWebLogin();
            }
            return;
        }
        // P1-1: 后台线程 restore + CountDownLatch/flush 屏障确认 GitHub/OAuth Cookie 生效后再 loadUrl，避免主线程跳过屏障或忙等
        final String restoreAk = webLoginAcctKey;
        final long restoreGen = nextOAuthRestoreGen();
        getWebLoginRestoreExec().execute(new Runnable() {
            @Override public void run() {
                boolean restoreOk = false;
                try {
                    restoreOk = restoreOAuthCookieSnapshot(MainActivity.this, restoreAk, restoreGen);
                } catch (Throwable eOAuthR) {
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin-oauth", "restore", 0,
                            MirrorNativeKit.formatThrowableBrief(eOAuthR), false);
                }
                final boolean fRestoreOk = restoreOk;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (isFinishing() || isDestroyed()) return;
                        if (webLoginCurrent == null || !loadCbId.equals(webLoginCurrent)
                                || webLoginNonce == null || !loadNonce.equals(webLoginNonce)
                                || webLoginView == null) {
                            return;
                        }
                        if (restoreGen != OAUTH_RESTORE_GEN.get()) {
                            webLoginCurrent = null;
                            webLoginNonce = null;
                            deliverWebLoginResult(loadCbId, "{\"stage\":\"human\",\"reason\":\"session_switched\"}");
                            pumpWebLogin();
                            return;
                        }
                        if (!fRestoreOk) {
                            // P1-1: 屏障超时未确认 Cookie 生效时走明确失败路径，不赌首跳落密码页
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "weblogin-oauth", "barrier-timeout", 0,
                                    "OAuth Cookie restore 屏障未确认生效，中止本次自动重登加载", false);
                            webLoginCurrent = null;
                            webLoginNonce = null;
                            deliverWebLoginResult(loadCbId, "{\"stage\":\"human\",\"reason\":\"timeout\"}");
                            pumpWebLogin();
                            return;
                        }
                        try {
                            webLoginView.loadUrl(loadTargetUrl);
                        } catch (Exception e) {
                            webLoginCurrent = null;
                            webLoginNonce = null;
                            deliverWebLoginResult(loadCbId, "{\"stage\":\"human\",\"reason\":\"unknown\"}");
                            pumpWebLogin();
                        }
                    }
                });
            }
        });
    }

    // ==LOGIN-JS-BEGIN==
    private static final String LOGIN_JS =
            "(function(__NONCE__,CB,OH,PREF,PROMOTED,GH_USER){if(window.__JZ_WL_RUN__===CB)return;window.__JZ_WL_RUN__=CB;window.__WL_OAUTH_CB__=null;window.__WL_OAUTH_CB_FOR__=CB;PREF=String(PREF||'auto').toLowerCase();PROMOTED=!!PROMOTED;GH_USER=String(GH_USER||'').trim();var MAX=240;var done=false;"
            + "function report(o){if(done)return;done=true;window.__JZ_WL_RUN__='';try{if(o&&window.__WL_OAUTH_CB__&&window.__WL_OAUTH_CB_FOR__===CB&&!o.oauthCb)o.oauthCb=window.__WL_OAUTH_CB__;window.__WL_OAUTH_CB__=null;window.__WL_OAUTH_CB_FOR__='';MuseWebLoginSink.report(__NONCE__,CB,JSON.stringify(o||{}));}catch(e){}}"
            + "if(!window.__WL_OAUTH_HOOK__){window.__WL_OAUTH_HOOK__=1;try{var _of=window.fetch;window.fetch=function(u,o){var p=_of.apply(this,arguments);try{var us=String((u&&u.url)||u||'');if(us.indexOf('/api/oauth/')>=0&&us.indexOf('/api/oauth/state')<0){p.then(function(r){try{r.clone().text().then(function(t){try{var j=JSON.parse(t);var d=(j&&j.data&&typeof j.data==='object')?j.data:j;if(d&&(d.checked_in!==undefined||d.quota!==undefined))window.__WL_OAUTH_CB__={checked_in:d.checked_in===true,quota:(typeof d.quota==='number'?d.quota:null)};}catch(e){}});}catch(e){}}).catch(function(){});}}catch(e){}return p;};}catch(e){}}"
            + "if(!window.__WL_OPEN__){window.__WL_OPEN__=1;try{var _wo=window.open;window.open=function(u){if(u&&typeof u==='string'&&!/^javascript:/i.test(u)){location.href=u;return window;}return _wo?_wo.apply(this,arguments):null;};}catch(e){}}"
            + "function vis(el){if(!el||el.nodeType!==1)return false;var p=el;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return false;try{var s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}if(window.innerWidth>40){var r=el.getClientRects();if(!r||!r.length)return false;}return true;}"
            + "function txt(el){var t=el&&(el.innerText||el.textContent||el.value)||'';return String(t).replace(/\\s+/g,' ').trim();}"
            + "function sameSiteOh(h){if(!h||!OH)return false;var a=String(h).toLowerCase().replace(/^www\\./,''),b=String(OH).toLowerCase().replace(/^www\\./,'');return !!a&&a===b;}"
            + "function cfDone(){var rs=document.querySelectorAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');for(var i=0;i<rs.length;i++){if(String(rs[i].value||'').trim().length>=10)return true;}return false;}"
            + "function fullShield(){var b=(document.body&&document.body.innerText)||'';return /请验证您是真人|请完成验证|人机验证|Verify you are human|Checking your browser|Just a moment/i.test(b);}"
            + "function challenge(){var bt=fullShield();if(cfDone()&&!bt)return false;var cf=document.querySelector(\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],.cf-turnstile,[data-sitekey]\");if(cf&&vis(cf))return true;var ifs=document.querySelectorAll('iframe');for(var ci=0;ci<ifs.length;ci++){var cs=(ifs[ci].getAttribute('src')||'').toLowerCase();if(vis(ifs[ci])&&(cs.indexOf('captcha')>=0||cs.indexOf('recaptcha')>=0||cs.indexOf('hcaptcha')>=0||cs.indexOf('turnstile')>=0||cs.indexOf('challenges.cloudflare')>=0))return true;}return bt;}"
            + "function findBtn(re,notRe){var els=document.querySelectorAll('button,a,[role=button],input[type=button],input[type=submit]');for(var i=0;i<els.length;i++){var el=els[i];if(!vis(el)||el.disabled)continue;var t=txt(el);if(!t||t.length>60)continue;if(re.test(t)&&!(notRe&&notRe.test(t)))return el;}return null;}"
            + "function agreeCtx(el){var n=el,d=0;while(n&&d<4){var t=txt(n);if(t&&t.length<=180&&/同意|协议|条款|守则|agree|terms|privacy/i.test(t))return true;n=n.parentElement;d++;}return false;}function tickAgree(){var cbs=document.querySelectorAll('input[type=checkbox]');for(var i=0;i<cbs.length;i++){var c=cbs[i];if(c.checked||c.disabled)continue;var lb='';try{if(c.id){var lf=document.querySelector('label[for=\"' + c.id + '\"]');if(lf)lb=txt(lf);}}catch(e){}if(/同意|协议|条款|守则|agree|terms|privacy/i.test(lb)||agreeCtx(c)){try{c.click();}catch(e2){}}}var rcs=document.querySelectorAll('[role=checkbox]');for(var j=0;j<rcs.length;j++){var r=rcs[j];if(r.getAttribute('aria-checked')==='true'||r.getAttribute('aria-disabled')==='true'||r.getAttribute('data-jz-agree-tried')==='1')continue;if(agreeCtx(r)){try{r.setAttribute('data-jz-agree-tried','1');r.click();}catch(e3){}}}}function agreeOk(){var cbs=document.querySelectorAll('input[type=checkbox]');for(var i=0;i<cbs.length;i++){var c=cbs[i];if(!c.disabled&&!c.checked&&agreeCtx(c))return false;}var rcs=document.querySelectorAll('[role=checkbox]');for(var j=0;j<rcs.length;j++){var r=rcs[j];if(r.getAttribute('aria-checked')!=='true'&&agreeCtx(r))return false;}return true;}"
            + "var GH_PATH=/12 0C5\\.37|8 0C3\\.58|12 \\.297|12 2C6\\.477|12 0c-6\\.626|12 1\\.27|12 2\\.247|511\\.6 76\\.3|165\\.9 397\\.4|M15 22v-4a4\\.8|M9 19c-5 1\\.5|12 0\\.297|M12 0\\.297|M8 0C3\\.58|M12 2A10 10|M12 1\\.27|M12 2C6\\.48/;"
            + "function findGh(){var b=findBtn(/github/i,null);if(b)return b;var els=document.querySelectorAll('button,a,[role=button],[data-provider*=github i],[data-oauth*=github i],[data-social*=github i],[data-testid*=github i],[formaction*=github i],[href*=github i],[class*=github i],[class*=oauth i],[aria-label*=github i],[title*=github i]');for(var i=0;i<els.length;i++){var el=els[i];if(!vis(el)||el.disabled)continue;var fAct=(el.form&&el.form.getAttribute('action'))||'';var meta=(el.getAttribute('href')||'')+' '+(el.getAttribute('formaction')||'')+' '+fAct+' '+(el.getAttribute('data-provider')||'')+' '+(el.getAttribute('data-oauth')||'')+' '+(el.getAttribute('data-testid')||'')+' '+(el.getAttribute('aria-label')||'')+' '+(el.getAttribute('title')||'')+' '+(typeof el.className==='string'?el.className:'')+' '+(el.id||'');if(/github/i.test(meta))return el;var ih=(el.innerHTML||'');if(ih.length<8000&&(/github/i.test(ih)||GH_PATH.test(ih)))return el;}var ic=document.querySelector('[class*=github i],[aria-label*=github i],[data-icon*=github i],[data-testid*=github i],img[alt*=github i],img[src*=github i],svg use[href*=github i]');if(ic&&vis(ic)){return (ic.closest&&ic.closest('button,a,[role=button]'))||ic;}return null;}"
            + "function findLd(){var b=findBtn(/linux\\s?\\.?\\s?do/i,null);if(b)return b;var els=document.querySelectorAll('button,a,[role=button],[data-provider*=linux i],[href*=linuxdo i],[href*=linux\\.do i],[class*=linuxdo i],[aria-label*=linux i],[title*=linux i]');for(var i=0;i<els.length;i++){var el=els[i];if(!vis(el)||el.disabled)continue;var meta=(el.getAttribute('href')||'')+' '+(el.getAttribute('data-provider')||'')+' '+(el.getAttribute('aria-label')||'')+' '+(el.getAttribute('title')||'')+' '+(typeof el.className==='string'?el.className:'')+' '+(el.id||'');if(/linux\\s?\\.?\\s?do/i.test(meta))return el;var ih=(el.innerHTML||'');if(ih.length<4000&&/linux\\s?\\.?\\s?do/i.test(ih))return el;}var ic=document.querySelector('img[alt*=linux i],img[src*=linuxdo i],img[src*=linux\\.do i]');if(ic&&vis(ic)){return (ic.closest&&ic.closest('button,a,[role=button]'))||ic;}return null;}"
            + "function ls(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}"
            + "function ss(k){try{return sessionStorage.getItem(k)||'';}catch(e){return '';}}"
            + "function walkJson(o,d,k,S){if(!o||typeof o!=='object'||d>3)return;var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid!==undefined&&o.uid!==null&&o.uid!==''?o.uid:(o.user_id!==undefined&&o.user_id!==null&&o.user_id!==''?o.user_id:''));if(!S.userId&&uid!==''&&(k==='auth_user'||k==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined||o.points!==undefined||o.credits!==undefined||o.display_name!==undefined)){S.userId=String(uid);try{S.userRaw=JSON.stringify(o);}catch(e){}}var tk=o.token||o.access_token||o.accessToken||o.auth_token||o.authToken||o.jwt||o.bearer||'';if(typeof tk==='string'&&tk.length>=10&&!S.bearer)S.bearer=tk;var rf=o.refresh_token||o.refreshToken||'';if(typeof rf==='string'&&rf.length>=10&&!S.refresh)S.refresh=rf;if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<30;i++){var ck=ks[i],cv=o[ck];if(typeof cv==='string'&&cv.length>=20&&!S.bearer&&/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(cv))S.bearer=cv;else if(cv&&typeof cv==='object')walkJson(cv,d+1,ck,S);}}}"
            + "function scanStore(st,S,collect){var keys=['auth_user','user'];try{for(var i=0;i<st.length;i++){var k=st.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}var sz=0;for(var j=0;j<keys.length;j++){var k2=keys[j],v='';try{v=st.getItem(k2)||'';}catch(e){}if(!v)continue;if(collect&&k2.length<=128&&v.length<=16384&&k2.indexOf('__wl_')!==0&&k2.indexOf('__jz')!==0&&k2.indexOf('__pw')!==0&&sz+k2.length+v.length<=65536){S.lsSnap[k2]=v;sz+=k2.length+v.length;}if(!S.bearer&&(k2==='chatgpt2api.web-user.bearer.v1'||/(?:^|[._-])(access_?token|auth_?token|token|bearer|jwt)$/i.test(k2)||/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(v))&&v.length>=10&&v.charAt(0)!=='{'&&v.charAt(0)!=='['){S.bearer=v;}var o=null;try{o=JSON.parse(v);}catch(e){}if(o&&typeof o==='object')walkJson(o,0,k2,S);}}"
            + "function scanCapture(){var S={token:ls('auth_token')||ss('chatgpt2api.web-user.bearer.v1')||ss('auth_token'),refresh:ls('refresh_token')||ss('refresh_token'),userRaw:'',userId:'',bearer:'',lsSnap:{}};scanStore(localStorage,S,true);scanStore(sessionStorage,S,false);if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user')||ss('auth_user')||ss('user');S.bearer=S.token||ls('access_token')||ls('token')||ss('access_token')||ss('token')||S.bearer||'';return S;}"
            + "var apiOauthTried=0;"
            + "function tryApiOAuth(){if(apiOauthTried||window.__WL_OAUTH_GO__)return false;apiOauthTried=1;window.__WL_OAUTH_GO__=1;fetch('/api/status',{credentials:'include'}).then(function(r){return r.json();}).then(function(sj){var d=sj&&sj.data;if(!d){window.__WL_OAUTH_GO__=0;return;}var ghOn=!!(d.github_oauth||d.oauth_github_enabled||d.github_oauth_enabled);var cid=d.github_client_id||d.oauth_github_client_id||'';var ldOn=!!(d.linuxdo_oauth||d.oauth_linuxdo_enabled||d.linuxdo_oauth_enabled);var lcid=d.linuxdo_client_id||d.oauth_linuxdo_client_id||'';function goGh(){return fetch('/api/oauth/state',{credentials:'include',headers:{'Accept':'application/json'}}).then(function(r2){return r2.json();}).then(function(stj){var st=stj&&stj.data;if(!st){window.__WL_OAUTH_GO__=0;return;}try{sessionStorage.setItem('__wl_oauth_'+CB,'1');sessionStorage.setItem('__wl_op_'+CB,'github');}catch(e){}window.__WL_ACT_AT__=Date.now();location.href='https://github.com/login/oauth/authorize?client_id='+encodeURIComponent(cid)+'&state='+encodeURIComponent(st)+'&scope=user:email'+(GH_USER?('&login='+encodeURIComponent(GH_USER)):'');report({stage:'acted',what:'github-api'});});}function goLd(){return fetch('/api/oauth/state',{credentials:'include'}).then(function(r2){return r2.json();}).then(function(stj){var st=stj&&stj.data;if(!st){window.__WL_OAUTH_GO__=0;return;}try{sessionStorage.setItem('__wl_oauth_'+CB,'1');sessionStorage.setItem('__wl_op_'+CB,'linuxdo');}catch(e){}window.__WL_ACT_AT__=Date.now();location.href='https://connect.linux.do/oauth2/authorize?client_id='+encodeURIComponent(lcid)+'&state='+encodeURIComponent(st)+'&response_type=code';report({stage:'acted',what:'linuxdo-api'});});}if(PREF==='linuxdo'){if(ldOn&&lcid)return goLd();if(ghOn&&cid)return goGh();}else{if(ghOn&&cid)return goGh();if(ldOn&&lcid)return goLd();}window.__WL_OAUTH_GO__=0;}).catch(function(){window.__WL_OAUTH_GO__=0;});return true;}"
            + "var vBusy=0,vState=0,vUser=null,vHits=[],vVia='cookie',vRefreshed=null,vBearer='',vStd401=0;"
            + "function fg(p,hd){return fetch(p,{credentials:'include',headers:hd}).then(function(r){return r.text().then(function(t){return{path:p.split('?')[0],status:r.status,body:(r.status>=200&&r.status<300)?t.slice(0,20000):''};});}).catch(function(){return{path:p.split('?')[0],status:0,body:''};});}"
            + "function okNewApi(x,u,hd,via){vUser=u;vVia=via;vHits=[x];var hd2=Object.assign({},hd);if(u.id!=null&&!hd2['New-Api-User']){hd2['New-Api-User']=String(u.id);hd2['Veloera-User']=String(u.id);}var t0=new Date();t0.setHours(0,0,0,0);var ds=Math.floor(t0.getTime()/1000),ns=Math.floor(Date.now()/1000);var auxP=Promise.all([fg('/api/status',hd2),fg('/api/log/self/stat?type=2&start_timestamp='+ds+'&end_timestamp='+ns,hd2)]).then(function(ex){for(var i=0;i<ex.length;i++)if(ex[i]&&ex[i].status>=200&&ex[i].status<300&&ex[i].body)vHits.push(ex[i]);});return Promise.race([auxP,new Promise(function(rs){setTimeout(rs,1100);})]).then(function(){vState=1;vBusy=0;});}"
            + "function parseNewApiU(body){var j=null;try{j=JSON.parse(body||'');}catch(e){}return (j&&j.success!==false&&j.data&&typeof j.data==='object'&&(j.data.id!=null||j.data.username||j.data.email))?j.data:null;}"
            + "function tryGenericDom(S){try{if(isLoginLoc())return false;if(document.querySelector('input[type=password]'))return false;var bt=((document.body&&document.body.innerText)||'').replace(/\\s+/g,' ').trim();var pth=location.pathname||'';var hasStore=!!((document.cookie&&document.cookie.trim().length>0)||localStorage.length>0||S.bearer||S.userId||window.__WL_OK_API__);if(!hasStore)return false;var askLogin=/请先登录|请登录|立即登录|账号登录|sign\\s*in\\s*to\\s*continue|log\\s*in\\s*to\\s*continue/i.test(bt)&&!/退出登录|登出|sign\\s*out|log\\s*out/i.test(bt);if(askLogin)return false;var hasLogout=/退出登录|登出|sign\\s*out|log\\s*out/i.test(bt);var hasDashCue=/(?:剩余|当前|可用)?积分|算力|余额|credits|balance|quota|个人中心|用户信息|我的账号|user\\s*info|api\\s*key/i.test(bt);var isAppRoute=/\\/(admin|user-info|dashboard|console|panel|profile|account|workspace|studio|wallet|billing|credit|keys|tokens)(?:[/?#]|$)/i.test(pth);if(window.__WL_OK_API__||hasLogout||(hasDashCue&&(isAppRoute||bt.length>=30))){vVia=S.bearer?'bearer':'cookie';vState=1;vBusy=0;return true;}}catch(e){}return false;}"
            + "function verifyOnHome(S){if(vBusy)return;vBusy=1;var hdC={};if(S.userId){hdC['New-Api-User']=S.userId;hdC['Veloera-User']=S.userId;}function tryGenericAuth(){var hG=S.bearer?{'Authorization':'Bearer '+S.bearer}:{};return fg('/auth/status',hG).then(function(xa){var ja=null;try{ja=JSON.parse(xa.body||'');}catch(e){}if(xa.status>=200&&xa.status<300&&ja&&ja.authenticated===true){vUser=(ja.subject&&typeof ja.subject==='object')?ja.subject:{id:'1'};vVia=S.bearer?'bearer':'cookie';vHits=[xa];return fg('/api/user/profile',hG).then(function(xp){if(xp.status>=200&&xp.status<300&&xp.body)vHits.push(xp);vState=1;vBusy=0;});}return Promise.all([fg('/api/auth/session',hG),fg('/api/user/profile',hG),fg('/api/admin/user-info',hG)]).then(function(gs){for(var i=0;i<gs.length;i++){var gx=gs[i];if(!(gx&&gx.status>=200&&gx.status<300&&gx.body))continue;var gj=null;try{gj=JSON.parse(gx.body);}catch(e){}if(!gj||typeof gj!=='object'||gj.success===false)continue;if(typeof gj.code==='number'&&gj.code!==0&&gj.code!==200)continue;var gu=(gx.path==='/api/auth/session')?(gj.user||null):((gj.data&&typeof gj.data==='object')?gj.data:((gj.user&&typeof gj.user==='object')?gj.user:gj));if(gu&&typeof gu==='object'&&(gu.id!=null||gu.uid!=null||gu.username||gu.email||gu.name||gu.balance!=null||gu.credits!=null||gu.points!=null)){vUser=gu;vVia=S.bearer?'bearer':'cookie';vHits=[gx];vState=1;vBusy=0;return;}}if(tryGenericDom(S))return;vState=-1;vBusy=0;});}).catch(function(){if(tryGenericDom(S))return;vState=-1;vBusy=0;});}function tryCookieRefresh(){return fetch('/api/user/auth/refresh',{method:'POST',credentials:'include',headers:hdC}).then(function(rr){return rr.text().then(function(rt){var rj=null;try{rj=JSON.parse(rt||'');}catch(e){}var bd=(rj&&rj.data&&typeof rj.data==='object')?rj.data:rj;if(rr.status>=200&&rr.status<300&&bd&&typeof bd.access_token==='string'&&bd.access_token){vBearer=bd.access_token;vRefreshed={access_token:bd.access_token,access_expires_at:bd.access_expires_at||0,sid:(bd.session&&bd.session.sid)?String(bd.session.sid):'',user:(bd.user&&typeof bd.user==='object')?bd.user:null};var hd3=Object.assign({},hdC,{'Authorization':'Bearer '+bd.access_token});return fg('/api/user/self',hd3).then(function(xs){var us=(xs.status>=200&&xs.status<300?parseNewApiU(xs.body):null)||(bd.user&&typeof bd.user==='object'?bd.user:null);if(us&&(us.id!=null||us.username||us.email)){vUser=us;vVia='cookie';if(xs.status>=200&&xs.status<300&&xs.body)vHits=[xs];vState=1;vBusy=0;return;}return tryGenericAuth();});}return tryGenericAuth();});}).catch(function(){return tryGenericAuth();});}fg('/api/user/self',hdC).then(function(x){if(x.status===401||x.status===403)vStd401=1;var u=x.status>=200&&x.status<300?parseNewApiU(x.body):null;if(u)return okNewApi(x,u,hdC,'cookie');if(S.bearer){var sh={'Authorization':'Bearer '+S.bearer};var hdB=Object.assign({},hdC,sh);return fg('/api/user/self',hdB).then(function(xb){var ub=xb.status>=200&&xb.status<300?parseNewApiU(xb.body):null;if(ub)return okNewApi(xb,ub,hdB,'bearer');return fg('/api/v1/auth/me',sh).then(function(x2){if(x2.status===401||x2.status===403)vStd401=1;var j2=null;try{j2=JSON.parse(x2.body||'');}catch(e){}var u2=(j2&&j2.data&&typeof j2.data==='object')?j2.data:j2;if(x2.status>=200&&x2.status<300&&u2&&(u2.id!=null||u2.email||u2.balance!=null)){vUser=u2;vVia='bearer';return fg('/api/v1/usage/dashboard/stats',sh).then(function(x3){vHits=[x2];if(x3&&x3.status>=200&&x3.status<300&&x3.body)vHits.push(x3);vState=1;vBusy=0;});}return fg('/api/user/info',sh).then(function(xv){var jv=null;try{jv=JSON.parse(xv.body||'');}catch(e){}var uv=(jv&&jv.code===0&&jv.data&&typeof jv.data==='object')?jv.data:null;if(xv.status>=200&&xv.status<300&&uv&&(uv.id!=null||uv.email||uv.username||uv.basicBalance!=null)){vUser=uv;vVia='bearer';vHits=[xv];vState=1;vBusy=0;return;}if(S.token&&S.token.length>=10&&(S.userId||S.refresh)){vVia='bearer';vState=1;vBusy=0;return;}return tryCookieRefresh();});});});}return tryCookieRefresh();}).catch(function(){if(tryGenericDom(S))return;vState=-1;vBusy=0;});}"
            + "var LOGINPATH=/\\/(login|sign-?in|register|oauth|auth\\/)/i;"
            + "function isLoginLoc(){return LOGINPATH.test((location.pathname||'')+' '+(location.hash||''));}"
            + "try{if(sameSiteOh(location.hostname)&&/\\/(login|sign-?in)/i.test(location.pathname||''))sessionStorage.setItem('__wl_lp_'+CB,location.pathname);}catch(e){}"
            + "var BAN_RE=/账号(?:已|被)?(?:封禁|禁用|冻结|停用|注销)|用户(?:已|被)?(?:封禁|禁用|拉黑|冻结|注销)|账户(?:已|被)?(?:封禁|禁用|冻结)|封禁理由|account.{0,12}(?:banned|disabled|suspended|blocked)|user.{0,12}(?:banned|disabled|suspended)/i;"
            + "var AMBIG_AUTH_RE=/username or password|password is incorrect|invalid credentials|wrong password|用户名或密码|账号或密码|密码错误|密码不正确/i;"
            + "function extractBan(t){var s=String(t||'').replace(/\\s+/g,' ').trim();if(!s||AMBIG_AUTH_RE.test(s)||!BAN_RE.test(s))return '';var m=s.match(/(?:封禁理由|封禁原因|禁用原因|原因|reason)\\s*[:：]\\s*([^\\n。!！；;]{2,80})/i);if(m&&m[1])return m[1].trim();var m2=s.match(/((?:账号|用户|账户)(?:已|被)?(?:封禁|禁用|冻结|拉黑|停用)[^\\n]{0,60})/i);return (m2&&m2[1])?m2[1].trim():s.slice(0,90);}"
            + "function checkBanDom(){if(window.__WL_BAN_MSG__)return window.__WL_BAN_MSG__;var els=document.querySelectorAll('[role=dialog],[role=alert],[class*=modal],[class*=dialog],[class*=toast],[class*=alert],[class*=message]');for(var i=0;i<els.length;i++){if(!vis(els[i]))continue;var b=extractBan(txt(els[i]));if(b)return b;}var bt=((document.body&&document.body.innerText)||'').slice(0,1800);if(/账号已被封禁|用户已被封禁|封禁理由/.test(bt))return extractBan(bt);return '';}"
            + "if(!window.__WL_BAN_HOOK__){window.__WL_BAN_HOOK__=1;try{var _ofb=window.fetch;if(_ofb)window.fetch=function(){var u0='';try{u0=String(arguments[0]&&(arguments[0].url||arguments[0])||'');}catch(e){}return _ofb.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){if(t&&t.length<4000){var bm=extractBan(t);if(bm)window.__WL_BAN_MSG__=bm;}if(r.status>=200&&r.status<300&&/\\/api\\//i.test(u0)&&t&&t.length>12&&t.charAt(0)==='{'&&/(?:credits|points|balance|quota|user_info|userInfo|username|email)/i.test(t)&&!/success[^a-z0-9]{1,4}false/i.test(t)){window.__WL_OK_API__=1;}});}catch(e){}return r;});};}catch(e){}}"
            + "var steps=0,chWait=0,landedUrl='',landedSteps=0,homeGoLogin=0,vRetries=0;"
            + "function step(){if(done)return;steps++;var banHit=checkBanDom();if(banHit){report({stage:'human',reason:'banned',detail:banHit});return;}var host=(location.hostname||'').toLowerCase();var pth=location.pathname||'';var _canBypassFormCf=false;if(sameSiteOh(host)&&isLoginLoc()&&!fullShield()){var _bGh=findGh(),_bLd=findLd();var _ghT=window.__WL_GH_TRIES__||0,_ldT=window.__WL_LD_TRIES__||0;if((PREF==='linuxdo'&&_bLd&&_ldT<2)||(PREF!=='linuxdo'&&((_bGh&&_ghT<2)||(PREF!=='github'&&_bLd&&_ldT<2))))_canBypassFormCf=true;}if(!_canBypassFormCf&&challenge()){if(PROMOTED||chWait<18){chWait++;report({stage:'challenge'});return;}report({stage:'human',reason:'challenge'});return;}if(host==='github.com'||/\\.github\\.com$/.test(host)){var ghBt=((document.body&&document.body.innerText)||'').slice(0,2000);if(document.querySelector('input[autocomplete=one-time-code],input[name*=otp],input[id*=otp],input[name*=totp]')||/two-factor/i.test(pth)){report({stage:'interact',reason:'github-2fa'});return;}if(/verified-device|device-verification|sessions\\/webauthn|sessions\\/sudo|account_verifications/i.test(pth)){report({stage:'interact',reason:'github-device'});return;}if(/error=access_denied/i.test(location.search||'')||/authorization has expired|this authorization request has expired|access denied/i.test(ghBt)){report({stage:'human',reason:'oauth-fail',detail:'GitHub 授权已过期或被拒绝'});return;}if(document.querySelector('input[type=password]')){report({stage:'interact',reason:'github-password'});return;}if(window.__WL_AUTH_AT__&&Date.now()-window.__WL_AUTH_AT__<8000){if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}var az=document.querySelector('button#js-oauth-authorize-btn,button[name=authorize][value=\"1\"],input[name=authorize][value=\"1\"]');if(!az||!vis(az))az=findBtn(/^(authorize|授权|允许|确认授权)/i,/cancel|deny|拒绝|取消/i);if(az&&String(az.value||'')!=='0'&&!/cancel|deny|拒绝|取消/i.test(txt(az))){if(az.disabled){if(steps<MAX){setTimeout(step,350);return;}}window.__WL_AUTH_AT__=Date.now();try{az.click();}catch(e){}report({stage:'acted',what:'authorize'});return;}if(steps>=8&&/confirm access|sign in with a passkey|verify your account|device verification/i.test(ghBt)){report({stage:'interact',reason:'github-device'});return;}if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}if(host==='connect.linux.do'||host==='linux.do'||/\\.linux\\.do$/.test(host)){if(document.querySelector('input[type=password]')){report({stage:'interact',reason:'linuxdo-password'});return;}if(window.__WL_AUTH_AT__&&Date.now()-window.__WL_AUTH_AT__<8000){if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}var laz=findBtn(/^(允许|授权|同意|确认授权|继续|allow|authorize|approve|continue)$/i,null)||document.querySelector('button[type=submit],a.btn-primary,button.btn-primary');if(laz&&vis(laz)&&!laz.disabled&&!/拒绝|取消|deny|cancel/i.test(txt(laz))){window.__WL_AUTH_AT__=Date.now();try{laz.click();}catch(e){}report({stage:'acted',what:'linuxdo-authorize'});return;}if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}if(sameSiteOh(host)&&/\\/(oauth|auth\\/)/i.test(pth+' '+(location.hash||''))){try{sessionStorage.setItem('__wl_oauth_'+CB,'1');}catch(e){}if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}if(sameSiteOh(host)&&!isLoginLoc()){if(landedUrl!==location.href){landedUrl=location.href;landedSteps=0;vState=0;vUser=null;vHits=[];vRetries=0;vRefreshed=null;vBearer='';}landedSteps++;var S=scanCapture();if(vState===1){var oa=0,op='';try{oa=sessionStorage.getItem('__wl_oauth_'+CB)==='1'?1:0;op=sessionStorage.getItem('__wl_op_'+CB)||'';}catch(e){}if(oa&&landedSteps<2&&/\\/dashboard|\\/overview/i.test(pth)&&steps<MAX){setTimeout(step,350);return;}var uid=(vUser&&vUser.id!=null?String(vUser.id):'')||S.userId;var ur=S.userRaw||(vUser?JSON.stringify(vUser):'');report({stage:'done',verified:true,oauth:!!oa,oauthProvider:op,via:vVia,token:S.token,refresh:S.refresh,user:ur,userId:uid,bearer:S.bearer||vBearer,refreshed:vRefreshed,hits:vHits,lsSnap:S.lsSnap});return;}if(vState===0&&landedSteps>=1){verifyOnHome(S);}if(vState===-1){var oaSeen=0;try{oaSeen=sessionStorage.getItem('__wl_oauth_'+CB)==='1'?1:0;}catch(e){}var maxVr=oaSeen?10:4;if(vRetries<maxVr){vRetries++;vState=0;if(steps<MAX){setTimeout(step,oaSeen?420:260);return;}}if(tryGenericDom(S)){if(steps<MAX){setTimeout(step,100);return;}}if(!homeGoLogin){homeGoLogin=1;var glk='__wl_gl_'+CB,glc=0,oaDone=oaSeen;try{glc=parseInt(sessionStorage.getItem(glk)||'0',10)||0;sessionStorage.setItem(glk,String(glc+1));}catch(e){}if(glc>=2){report({stage:'human',reason:'oauth-fail'});return;}if(glc===1&&vStd401&&!oaDone){try{var _KEEP={'refresh_token':1,'access_token':1,'auth_token':1,'token':1,'bearer':1,'bearer_token':1,'jwt':1,'auth_user':1,'user':1,'session_id':1,'sid':1,'session':1,'user_session':1,'refreshToken':1,'accessToken':1,'authToken':1,'id_token':1};var _tokKey=function(k){var lk=String(k||'').toLowerCase();if(/api[_-]?key|apikey|secret|password|passwd|csrf|xsrf/.test(lk))return 0;return /(^|[._-])(refresh|access|auth|id)?[_-]?(token|bearer|jwt)([._-]|$)|(^|[._-])(session|sid|credential)([._-]|$)/.test(lk)||/refresh|bearer/.test(lk)?1:0;};var _nestedTok=function(v,d){if(!v||typeof v!=='object'||d>3)return 0;for(var kk in v){var vv=v[kk];if(typeof vv==='string'&&vv.length>=10&&/^(refresh_?token|access_?token|auth_?token|token|bearer|jwt|refreshToken|accessToken|authToken|id_token)$/i.test(kk))return 1;if(vv&&typeof vv==='object'&&_nestedTok(vv,d+1))return 1;}return 0;};var _keepEntry=function(k,v){if(_KEEP[k])return 1;if(v==null)return 0;var sv=String(v);if(sv.length>65536)return 0;if(_tokKey(k)&&sv.length>=10)return 1;if(sv.charAt(0)==='{'||sv.charAt(0)==='['){try{return _nestedTok(JSON.parse(sv),0);}catch(eP){return 0;}}return 0;};var _clr=function(st){var _kr={},_kn=0;for(var _i=0;_i<st.length&&_kn<32;_i++){var _k=st.key(_i);if(_k&&_keepEntry(_k,st.getItem(_k))){_kr[_k]=st.getItem(_k);_kn++;}}st.clear();for(var _rk in _kr){if(_kr[_rk]!=null)st.setItem(_rk,_kr[_rk]);}};_clr(localStorage);_clr(sessionStorage);}catch(e){}}var targetLp='/login';try{var slp=sessionStorage.getItem('__wl_lp_'+CB);if(slp&&slp.charAt(0)==='/')targetLp=slp;else if(/freegg\\.app$|wududu\\.edu\\.kg$/i.test(host))targetLp='/sign-in';}catch(e){}location.href=targetLp;report({stage:'acted',what:'goto-login'});return;}if(steps>=28){report({stage:'human',reason:'oauth-fail'});return;}}if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});return;}if(window.__WL_ACT_AT__&&Date.now()-window.__WL_ACT_AT__<3600){if(steps<MAX){setTimeout(step,180);return;}report({stage:'wait'});return;}tickAgree();var ghTries=window.__WL_GH_TRIES__||0,ldTries=window.__WL_LD_TRIES__||0;var gh=findGh(),ld=findLd();if(PREF==='linuxdo'){if(ld&&ldTries<2){window.__WL_LD_TRIES__=ldTries+1;window.__WL_ACT_AT__=Date.now();try{sessionStorage.setItem('__wl_oauth_'+CB,'1');sessionStorage.setItem('__wl_op_'+CB,'linuxdo');}catch(e){}try{ld.click();}catch(e){}report({stage:'acted',what:'linuxdo'});return;}if(sameSiteOh(host)&&!apiOauthTried&&(ldTries>=2||steps>=6)){tryApiOAuth();if(steps<MAX){setTimeout(step,500);return;}report({stage:'wait'});return;}}else{if(gh&&ghTries<2){window.__WL_GH_TRIES__=ghTries+1;window.__WL_ACT_AT__=Date.now();try{sessionStorage.setItem('__wl_oauth_'+CB,'1');sessionStorage.setItem('__wl_op_'+CB,'github');}catch(e){}try{gh.click();}catch(e){}report({stage:'acted',what:'github'});return;}if(sameSiteOh(host)&&ghTries>=2&&!apiOauthTried){tryApiOAuth();if(steps<MAX){setTimeout(step,500);return;}report({stage:'wait'});return;}if(PREF!=='github'&&ld&&ldTries<2){window.__WL_LD_TRIES__=ldTries+1;window.__WL_ACT_AT__=Date.now();try{sessionStorage.setItem('__wl_oauth_'+CB,'1');sessionStorage.setItem('__wl_op_'+CB,'linuxdo');}catch(e){}try{ld.click();}catch(e){}report({stage:'acted',what:'linuxdo'});return;}if(sameSiteOh(host)&&steps>=6&&!apiOauthTried){tryApiOAuth();}}var pw=document.querySelector('input[type=password]');var un=document.querySelector('input[autocomplete=username],input[type=email],input[name*=user],input[name*=email]');var lb=findBtn(/登录|登入|sign\\s?in|log\\s?in/i,/github|linux/i);if(lb&&(!pw||pw.value)&&(!un||!vis(un)||un.value)){window.__WL_ACT_AT__=Date.now();try{lb.click();}catch(e){}report({stage:'acted',what:'form'});return;}if(pw&&!pw.value&&!window.__WL_OAUTH_GO__&&steps>=12){var oth=findBtn(/其他登录|第三方登录|oauth|sso/i,null);if(oth&&!window.__WL_OTH_TRIED__){window.__WL_OTH_TRIED__=1;try{oth.click();}catch(e){}report({stage:'acted',what:'oauth-tab'});return;}if(!findGh()&&!findLd()){report({stage:'human',reason:'password'});return;}}if(steps<MAX){setTimeout(step,140);return;}report({stage:'wait'});}setTimeout(step,40);})";
    // ==LOGIN-JS-END==

    // ==LOGIN-PW-JS-BEGIN==
    private static final String LOGIN_PW_JS =
            "(function(__NONCE__,CB,OH,U,P){if(window.__JZ_PW_RUN__===CB)return;window.__JZ_PW_RUN__=CB;var MAX=160;var done=false;"
            + "function report(o){if(done)return;done=true;window.__JZ_PW_RUN__='';try{MuseWebLoginSink.report(__NONCE__,CB,JSON.stringify(o||{}));}catch(e){}}"
            + "function vis(el){if(!el||el.nodeType!==1)return false;var p=el;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return false;try{var s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}if(window.innerWidth>40){var r=el.getClientRects();if(!r||!r.length)return false;}return true;}"
            + "function txt(el){var t=el&&(el.innerText||el.textContent||el.value)||'';return String(t).replace(/\\s+/g,' ').trim();}"
            + "function cfDone(){var rs=document.querySelectorAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');for(var i=0;i<rs.length;i++){if(String(rs[i].value||'').trim().length>=10)return true;}return false;}"
            + "function challenge(){var b=(document.body&&document.body.innerText)||'';var bt=/请验证您是真人|请完成验证|人机验证|Verify you are human|Checking your browser/i.test(b);if(cfDone()&&!bt)return false;var cf=document.querySelector(\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],.cf-turnstile,[data-sitekey]\");if(cf&&vis(cf))return true;var ifs=document.getElementsByTagName('iframe');for(var ci=0;ci<ifs.length;ci++){var cs=(ifs[ci].getAttribute('src')||'').toLowerCase();if(vis(ifs[ci])&&(cs.indexOf('captcha')>=0||cs.indexOf('recaptcha')>=0||cs.indexOf('hcaptcha')>=0||cs.indexOf('turnstile')>=0||cs.indexOf('challenges.cloudflare')>=0))return true;}return bt;}"
            + "var BAD_LOGIN_BTN=/github|google|linux|oidc|wechat|微信|qq|注册|register|sign\\s?up|忘记|forgot|找回|重置|reset/i;"
            + "function findSubmitBtn(pwEl){var root=(pwEl&&pwEl.form)||document;var sub=root.querySelectorAll('button[type=submit],input[type=submit]');for(var s=0;s<sub.length;s++){if(vis(sub[s])&&!sub[s].disabled&&!BAD_LOGIN_BTN.test(txt(sub[s])))return sub[s];}var els=root.querySelectorAll('button,a,[role=button],input[type=button],input[type=submit]');for(var i=0;i<els.length;i++){var el=els[i];if(!vis(el)||el.disabled)continue;var t=txt(el);if(!t||t.length>40)continue;if(/登录|登入|sign\\s?in|log\\s?in|submit/i.test(t)&&!BAD_LOGIN_BTN.test(t))return el;}if(root!==document){var all=document.querySelectorAll('button,input[type=submit],[role=button]');for(var j=0;j<all.length;j++){var e2=all[j];if(!vis(e2)||e2.disabled)continue;var t2=txt(e2);if(!t2||t2.length>40)continue;if(/^(登录|登入|立即登录|sign\\s?in|log\\s?in|submit)$/i.test(t2)&&!BAD_LOGIN_BTN.test(t2))return e2;}}return null;}"
            + "function findVisPw(){var pws=document.querySelectorAll('input[type=password]');for(var i=0;i<pws.length;i++){if(vis(pws[i])&&!pws[i].disabled&&!pws[i].readOnly)return pws[i];}return null;}"
            + "function findVisUser(pwEl){var sels='input[autocomplete=username],input[autocomplete=email],input[type=email],input[name*=user i],input[name*=email i],input[name*=account i],input[id*=user i],input[id*=email i],input[id*=account i]';var root=(pwEl&&pwEl.form)||document;var cands=root.querySelectorAll(sels);for(var i=0;i<cands.length;i++){if(vis(cands[i])&&!cands[i].disabled&&!cands[i].readOnly)return cands[i];}var texts=root.querySelectorAll('input[type=text],input:not([type])');for(var j=0;j<texts.length;j++){var el=texts[j];if(!vis(el)||el.disabled||el.readOnly)continue;var ph=String(el.getAttribute('placeholder')||'')+' '+String(el.getAttribute('aria-label')||'');if(/邮箱|用户|账号|帐号|手机|email|user|account/i.test(ph))return el;}if(pwEl&&pwEl.form){var ins=pwEl.form.querySelectorAll('input');for(var k=0;k<ins.length;k++){if(ins[k]===pwEl)break;var tp=(ins[k].type||'text').toLowerCase();if((tp==='text'||tp==='email'||tp==='tel')&&vis(ins[k])&&!ins[k].disabled)return ins[k];}}if(root!==document){var g=document.querySelectorAll(sels);for(var m=0;m<g.length;m++){if(vis(g[m])&&!g[m].disabled&&!g[m].readOnly)return g[m];}}return null;}"
            + "function agreeCtx(el){var n=el,d=0;while(n&&d<4){var t=txt(n);if(t&&t.length<=180&&/同意|协议|条款|守则|agree|terms|privacy/i.test(t))return true;n=n.parentElement;d++;}return false;}function tickAgree(){var cbs=document.querySelectorAll('input[type=checkbox]');for(var i=0;i<cbs.length;i++){var c=cbs[i];if(c.checked||c.disabled)continue;var lb='';try{if(c.id){var lf=document.querySelector('label[for=\"' + c.id + '\"]');if(lf)lb=txt(lf);}}catch(e){}if(/同意|协议|条款|守则|agree|terms|privacy/i.test(lb)||agreeCtx(c)){try{c.click();}catch(e2){}}}var rcs=document.querySelectorAll('[role=checkbox]');for(var j=0;j<rcs.length;j++){var r=rcs[j];if(r.getAttribute('aria-checked')==='true'||r.getAttribute('aria-disabled')==='true'||r.getAttribute('data-jz-agree-tried')==='1')continue;if(agreeCtx(r)){try{r.setAttribute('data-jz-agree-tried','1');r.click();}catch(e3){}}}}function agreeOk(){var cbs=document.querySelectorAll('input[type=checkbox]');for(var i=0;i<cbs.length;i++){var c=cbs[i];if(!c.disabled&&!c.checked&&agreeCtx(c))return false;}var rcs=document.querySelectorAll('[role=checkbox]');for(var j=0;j<rcs.length;j++){var r=rcs[j];if(r.getAttribute('aria-checked')!=='true'&&agreeCtx(r))return false;}return true;}"
            + "function ls(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}"
            + "function walkJson(o,d,k,S){if(!o||typeof o!=='object'||d>3)return;var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid!==undefined&&o.uid!==null&&o.uid!==''?o.uid:(o.user_id!==undefined&&o.user_id!==null&&o.user_id!==''?o.user_id:''));if(!S.userId&&uid!==''&&(k==='auth_user'||k==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined||o.points!==undefined||o.credits!==undefined||o.display_name!==undefined)){S.userId=String(uid);try{S.userRaw=JSON.stringify(o);}catch(e){}}var tk=o.token||o.access_token||o.accessToken||o.auth_token||o.authToken||o.jwt||o.bearer||'';if(typeof tk==='string'&&tk.length>=10&&!S.bearer)S.bearer=tk;var rf=o.refresh_token||o.refreshToken||'';if(typeof rf==='string'&&rf.length>=10&&!S.refresh)S.refresh=rf;if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<30;i++){var ck=ks[i],cv=o[ck];if(typeof cv==='string'&&cv.length>=20&&!S.bearer&&/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(cv))S.bearer=cv;else if(cv&&typeof cv==='object')walkJson(cv,d+1,ck,S);}}}"
            + "function scanStore(st,S,collect){var keys=['auth_user','user'];try{for(var i=0;i<st.length;i++){var k=st.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}var sz=0;for(var j=0;j<keys.length;j++){var k2=keys[j],v='';try{v=st.getItem(k2)||'';}catch(e){}if(!v)continue;if(collect&&k2.length<=128&&v.length<=16384&&k2.indexOf('__wl_')!==0&&k2.indexOf('__jz')!==0&&k2.indexOf('__pw')!==0&&sz+k2.length+v.length<=65536){S.lsSnap[k2]=v;sz+=k2.length+v.length;}if(!S.bearer&&(k2==='chatgpt2api.web-user.bearer.v1'||/(?:^|[._-])(access_?token|auth_?token|token|bearer|jwt)$/i.test(k2)||/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(v))&&v.length>=10&&v.charAt(0)!=='{'&&v.charAt(0)!=='['){S.bearer=v;}var o=null;try{o=JSON.parse(v);}catch(e){}if(o&&typeof o==='object')walkJson(o,0,k2,S);}}"
            + "function scanCapture(){var S={token:ls('auth_token'),refresh:ls('refresh_token'),userRaw:'',userId:'',bearer:'',lsSnap:{}};scanStore(localStorage,S,true);scanStore(sessionStorage,S,false);if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user');S.bearer=S.token||ls('access_token')||ls('token')||S.bearer||'';return S;}"
            + "function hasDisabledSubmitBtn(pwEl){var root=(pwEl&&pwEl.form)||document;var sub=root.querySelectorAll('button[type=submit],input[type=submit],button');for(var s=0;s<sub.length;s++){var el=sub[s];if(!vis(el))continue;var isDis=!!(el.disabled||el.getAttribute('aria-disabled')==='true');if(!isDis)continue;var t=txt(el);if(el.type==='submit'||(/登录|登入|sign\\s?in|log\\s?in|submit/i.test(t)&&!BAD_LOGIN_BTN.test(t)))return true;}return false;}"
            + "function setVal(el,v){try{el.focus();}catch(e){}try{var proto=el.constructor&&el.constructor.prototype;var d=proto&&Object.getOwnPropertyDescriptor(proto,'value');if(d&&d.set)d.set.call(el,v);else el.value=v;try{el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:'insertText',data:v}));}catch(eB){}try{el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:v}));}catch(eI){el.dispatchEvent(new Event('input',{bubbles:true}));}el.dispatchEvent(new Event('change',{bubbles:true}));try{el.dispatchEvent(new Event('blur',{bubbles:true}));}catch(eBl){}}catch(e){try{el.value=v;}catch(e2){}}}"
            + "function subCount(){try{return parseInt(sessionStorage.getItem('__pwSubCnt_'+CB)||'0',10)||0;}catch(e){return 0;}}"
            + "function markSub(){try{sessionStorage.setItem('__pwSubCnt_'+CB,String(subCount()+1));sessionStorage.setItem('__pwSubAt_'+CB,String(Date.now()));}catch(e){}}"
            + "function lastSubAt(){try{return parseInt(sessionStorage.getItem('__pwSubAt_'+CB)||'0',10)||0;}catch(e){return 0;}}"
            + "var vBusy=0,vState=0,vUser=null,vHits=[],vVia='cookie',vRefreshed=null,vBearer='';"
            + "function fg(p,hd){return fetch(p,{credentials:'include',headers:hd}).then(function(r){return r.text().then(function(t){return{path:p.split('?')[0],status:r.status,body:(r.status>=200&&r.status<300)?t.slice(0,20000):''};});}).catch(function(){return{path:p.split('?')[0],status:0,body:''};});}"
            + "function okNewApi(x,u,hd,via){vUser=u;vVia=via;vHits=[x];var hd2=Object.assign({},hd);if(u.id!=null&&!hd2['New-Api-User']){hd2['New-Api-User']=String(u.id);hd2['Veloera-User']=String(u.id);}var t0=new Date();t0.setHours(0,0,0,0);var ds=Math.floor(t0.getTime()/1000),ns=Math.floor(Date.now()/1000);var auxP=Promise.all([fg('/api/status',hd2),fg('/api/log/self/stat?type=2&start_timestamp='+ds+'&end_timestamp='+ns,hd2)]).then(function(ex){for(var i=0;i<ex.length;i++)if(ex[i]&&ex[i].status>=200&&ex[i].status<300&&ex[i].body)vHits.push(ex[i]);});return Promise.race([auxP,new Promise(function(rs){setTimeout(rs,1100);})]).then(function(){vState=1;vBusy=0;});}"
            + "function parseNewApiU(body){var j=null;try{j=JSON.parse(body||'');}catch(e){}return (j&&j.success!==false&&j.data&&typeof j.data==='object'&&(j.data.id!=null||j.data.username||j.data.email))?j.data:null;}"
            + "function tryGenericDomPw(S){return false;try{if(isLoginLoc())return false;if(document.querySelector('input[type=password]'))return false;var bt=((document.body&&document.body.innerText)||'').replace(/\\s+/g,' ').trim();var pth=location.pathname||'';var hasStore=!!((document.cookie&&document.cookie.trim().length>0)||localStorage.length>0||S.bearer||S.userId||window.__PW_OK_API__);if(!hasStore)return false;var askLogin=/请先登录|请登录|立即登录|账号登录|sign\\s*in\\s*to\\s*continue|log\\s*in\\s*to\\s*continue/i.test(bt)&&!/退出登录|登出|sign\\s*out|log\\s*out/i.test(bt);if(askLogin)return false;var hasLogout=/退出登录|登出|sign\\s*out|log\\s*out/i.test(bt);var hasDashCue=/(?:剩余|当前|可用)?积分|算力|余额|credits|balance|quota|个人中心|用户信息|我的账号|user\\s*info|api\\s*key/i.test(bt);var isAppRoute=/\\/(admin|user-info|dashboard|console|panel|profile|account|workspace|studio|wallet|billing|credit|keys|tokens)(?:[/?#]|$)/i.test(pth);if(window.__PW_OK_API__||hasLogout||(hasDashCue&&(isAppRoute||bt.length>=30))){vVia=S.bearer?'bearer':'cookie';vState=1;vBusy=0;return true;}}catch(e){}return false;}"
            + "function verifyOnHome(S){if(vBusy)return;vBusy=1;var hdC={};if(S.userId){hdC['New-Api-User']=S.userId;hdC['Veloera-User']=S.userId;}function tryGenericAuth(){var hG=S.bearer?{'Authorization':'Bearer '+S.bearer}:{};return fg('/auth/status',hG).then(function(xa){var ja=null;try{ja=JSON.parse(xa.body||'');}catch(e){}if(xa.status>=200&&xa.status<300&&ja&&ja.authenticated===true){vUser=(ja.subject&&typeof ja.subject==='object')?ja.subject:{id:'1'};vVia=S.bearer?'bearer':'cookie';vHits=[xa];return fg('/api/user/profile',hG).then(function(xp){if(xp.status>=200&&xp.status<300&&xp.body)vHits.push(xp);vState=1;vBusy=0;});}return Promise.all([fg('/api/auth/session',hG),fg('/api/user/profile',hG),fg('/api/admin/user-info',hG)]).then(function(gs){for(var i=0;i<gs.length;i++){var gx=gs[i];if(!(gx&&gx.status>=200&&gx.status<300&&gx.body))continue;var gj=null;try{gj=JSON.parse(gx.body);}catch(e){}if(!gj||typeof gj!=='object'||gj.success===false)continue;if(typeof gj.code==='number'&&gj.code!==0&&gj.code!==200)continue;var gu=(gx.path==='/api/auth/session')?(gj.user||null):((gj.data&&typeof gj.data==='object')?gj.data:((gj.user&&typeof gj.user==='object')?gj.user:gj));if(gu&&typeof gu==='object'&&(gu.id!=null||gu.uid!=null||gu.username||gu.email||gu.name||gu.balance!=null||gu.credits!=null||gu.points!=null)){vUser=gu;vVia=S.bearer?'bearer':'cookie';vHits=[gx];vState=1;vBusy=0;return;}}if(tryGenericDomPw(S))return;vState=-1;vBusy=0;});}).catch(function(){if(tryGenericDomPw(S))return;vState=-1;vBusy=0;});}function tryCookieRefresh(){return fetch('/api/user/auth/refresh',{method:'POST',credentials:'include',headers:hdC}).then(function(rr){return rr.text().then(function(rt){var rj=null;try{rj=JSON.parse(rt||'');}catch(e){}var bd=(rj&&rj.data&&typeof rj.data==='object')?rj.data:rj;if(rr.status>=200&&rr.status<300&&bd&&typeof bd.access_token==='string'&&bd.access_token){vBearer=bd.access_token;vRefreshed={access_token:bd.access_token,access_expires_at:bd.access_expires_at||0,sid:(bd.session&&bd.session.sid)?String(bd.session.sid):'',user:(bd.user&&typeof bd.user==='object')?bd.user:null};var hd3=Object.assign({},hdC,{'Authorization':'Bearer '+bd.access_token});return fg('/api/user/self',hd3).then(function(xs){var us=(xs.status>=200&&xs.status<300?parseNewApiU(xs.body):null)||(bd.user&&typeof bd.user==='object'?bd.user:null);if(us&&(us.id!=null||us.username||us.email)){vUser=us;vVia='cookie';if(xs.status>=200&&xs.status<300&&xs.body)vHits=[xs];vState=1;vBusy=0;return;}return tryGenericAuth();});}return tryGenericAuth();});}).catch(function(){return tryGenericAuth();});}fg('/api/user/self',hdC).then(function(x){var u=x.status>=200&&x.status<300?parseNewApiU(x.body):null;if(u)return okNewApi(x,u,hdC,'cookie');if(S.bearer){var sh={'Authorization':'Bearer '+S.bearer};var hdB=Object.assign({},hdC,sh);return fg('/api/user/self',hdB).then(function(xb){var ub=xb.status>=200&&xb.status<300?parseNewApiU(xb.body):null;if(ub)return okNewApi(xb,ub,hdB,'bearer');return fg('/api/v1/auth/me',sh).then(function(x2){var j2=null;try{j2=JSON.parse(x2.body||'');}catch(e){}var u2=(j2&&j2.data&&typeof j2.data==='object')?j2.data:j2;if(x2.status>=200&&x2.status<300&&u2&&(u2.id!=null||u2.email||u2.balance!=null)){vUser=u2;vVia='bearer';return fg('/api/v1/usage/dashboard/stats',sh).then(function(x3){vHits=[x2];if(x3&&x3.status>=200&&x3.status<300&&x3.body)vHits.push(x3);vState=1;vBusy=0;});}return fg('/api/user/info',sh).then(function(xv){var jv=null;try{jv=JSON.parse(xv.body||'');}catch(e){}var uv=(jv&&jv.code===0&&jv.data&&typeof jv.data==='object')?jv.data:null;if(xv.status>=200&&xv.status<300&&uv&&(uv.id!=null||uv.email||uv.username||uv.basicBalance!=null)){vUser=uv;vVia='bearer';vHits=[xv];vState=1;vBusy=0;return;}if(S.token&&S.token.length>=10&&(S.userId||S.refresh)){vVia='bearer';vState=1;vBusy=0;return;}return tryCookieRefresh();});});});}return tryCookieRefresh();}).catch(function(){if(tryGenericDomPw(S))return;vState=-1;vBusy=0;});}"
            + "var LOGINPATH=/\\/(login|sign-?in|register|oauth|auth\\/)/i;"
            + "function isLoginLoc(){return LOGINPATH.test((location.pathname||'')+' '+(location.hash||''));}"
            + "var _MT_SFX={'com.cn':1,'net.cn':1,'org.cn':1,'gov.cn':1,'edu.cn':1,'ac.cn':1,'com.hk':1,'org.hk':1,'edu.hk':1,'com.tw':1,'org.tw':1,'edu.tw':1,'com.au':1,'co.uk':1,'org.uk':1,'co.jp':1,'com.sg':1,'com.my':1,'co.kr':1,'edu.kg':1,'us.kg':1,'eu.org':1,'vercel.app':1,'pages.dev':1,'workers.dev':1,'github.io':1,'gitlab.io':1,'netlify.app':1,'zeabur.app':1,'fly.dev':1,'railway.app':1,'onrender.com':1,'herokuapp.com':1,'azurewebsites.net':1,'tcloudbaseapp.com':1,'myqcloud.com':1,'aliyuncs.com':1,'duckdns.org':1,'hf.space':1,'replit.app':1};"
            + "function sameSite(a,b){a=String(a||'').toLowerCase().replace(/^www\\./,'');b=String(b||'').toLowerCase().replace(/^www\\./,'');if(!a||!b)return false;if(a===b)return true;var pa=a.split('.'),pb=b.split('.');if(pa.length<2||pb.length<2)return false;var ra=pa[pa.length-2]+'.'+pa[pa.length-1],rb=pb[pb.length-2]+'.'+pb[pb.length-1];if(_MT_SFX[ra]||_MT_SFX[rb]){return pa.length>=3&&pb.length>=3&&(pa[pa.length-3]+'.'+ra)===(pb[pb.length-3]+'.'+rb);}if(a.slice(-(b.length+1))==='.'+b||b.slice(-(a.length+1))==='.'+a)return true;return pa[pa.length-2].length>=3&&ra===rb;}"
            + "function trySwitchPwTab(){var els=document.querySelectorAll('button,[role=tab],a,div,span');for(var i=0;i<els.length;i++){var e=els[i];if(!vis(e)||e.children.length>2)continue;var t=txt(e);if(t.length>=2&&t.length<=16&&/^(密码登录|账号密码登录|邮箱密码登录|邮箱登录|账号登录|password\\s*login|email\\s*login)$/i.test(t)){try{e.click();return true;}catch(ex){}}}return false;}"
            + "var BAN_RE=/账号(?:已|被)?(?:封禁|禁用|冻结|停用|注销)|用户(?:已|被)?(?:封禁|禁用|拉黑|冻结|注销)|账户(?:已|被)?(?:封禁|禁用|冻结)|封禁理由|account.{0,12}(?:banned|disabled|suspended|blocked)|user.{0,12}(?:banned|disabled|suspended)/i;"
            + "var BAD_PW_RE=/用户名或密码|账号或密码|密码错误|密码不正确|username or password|password is incorrect|invalid (?:username|email|password|credentials)|wrong password/i;"
            + "var AMBIG_AUTH_RE=/username or password|password is incorrect|invalid credentials|wrong password|用户名或密码|账号或密码|密码错误|密码不正确/i;"
            + "function extractBan(t){var s=String(t||'').replace(/\\s+/g,' ').trim();if(!s||AMBIG_AUTH_RE.test(s)||!BAN_RE.test(s))return '';var m=s.match(/(?:封禁理由|封禁原因|禁用原因|原因|reason)\\s*[:：]\\s*([^\\n。!！；;]{2,80})/i);if(m&&m[1])return m[1].trim();var m2=s.match(/((?:账号|用户|账户)(?:已|被)?(?:封禁|禁用|冻结|拉黑|停用)[^\\n]{0,60})/i);return (m2&&m2[1])?m2[1].trim():s.slice(0,90);}"
            + "function checkBanOrErrDom(){if(window.__PW_BAN_MSG__)return {reason:'banned',detail:window.__PW_BAN_MSG__};if(window.__PW_BAD_MSG__&&subCount()>=1)return {reason:'bad_credentials',detail:window.__PW_BAD_MSG__};var els=document.querySelectorAll('[role=dialog],[role=alert],[class*=modal],[class*=dialog],[class*=toast],[class*=alert],[class*=message]');var badPw='';for(var i=0;i<els.length;i++){if(!vis(els[i]))continue;var tx=txt(els[i]);if(!tx||tx.length>600)continue;var b=extractBan(tx);if(b)return {reason:'banned',detail:b};if(BAD_PW_RE.test(tx))badPw=tx.slice(0,90);}var bt=((document.body&&document.body.innerText)||'').slice(0,1800);if(/账号已被封禁|用户已被封禁|封禁理由/.test(bt)){var bb=extractBan(bt);if(bb)return {reason:'banned',detail:bb};}if(badPw&&subCount()>=1)return {reason:'bad_credentials',detail:badPw};return null;}"
            + "if(!window.__PW_NET_HOOK__){window.__PW_NET_HOOK__=1;try{var _ofp=window.fetch;if(_ofp)window.fetch=function(){var u0='';try{u0=String(arguments[0]&&(arguments[0].url||arguments[0])||'');}catch(e){}return _ofp.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){if(t&&t.length<4000){var bm=extractBan(t);if(bm)window.__PW_BAN_MSG__=bm;else if(BAD_PW_RE.test(t)&&(r.status===400||r.status===401||r.status===403||r.status===422||/success[^a-z0-9]{1,4}false/i.test(t)))window.__PW_BAD_MSG__=t.slice(0,90);if(r.status>=200&&r.status<300&&/\\/api\\//i.test(u0)&&t.length>12&&t.charAt(0)==='{'&&/(?:credits|points|balance|quota|user_info|userInfo|username|email)/i.test(t)&&!/success[^a-z0-9]{1,4}false/i.test(t))window.__PW_OK_API__=1;}});}catch(e){}return r;});};}catch(e){}try{var _xop=XMLHttpRequest.prototype.open,_xsp=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){return _xop.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{var t=this.responseText||'';if(t&&t.length<4000){var bm=extractBan(t);if(bm)window.__PW_BAN_MSG__=bm;else if(BAD_PW_RE.test(t)&&(this.status===400||this.status===401||this.status===403||this.status===422||/success[^a-z0-9]{1,4}false/i.test(t)))window.__PW_BAD_MSG__=t.slice(0,90);}}catch(e){}});return _xsp.apply(this,arguments);};}catch(e){}}"
            + "var steps=0,chWait=0,landedUrl='',landedSteps=0,homeGoLogin=0,vRetries=0,submitting=0,pwTabTried=0;"
            + "function step(){if(done)return;steps++;var host=(location.hostname||'').toLowerCase();if(!OH||!sameSite(host,OH)){report({stage:'human',reason:'redirect'});return;}var errHit=checkBanOrErrDom();if(errHit){report({stage:'human',reason:errHit.reason,detail:errHit.detail});return;}if(challenge()){var _gateReady=false;try{tickAgree();var _anyPw=document.querySelector('input[type=password]');var _chAt=0;try{_chAt=parseInt(sessionStorage.getItem('__pwChAt_'+CB)||'0',10)||0;if(!_chAt){_chAt=Date.now();sessionStorage.setItem('__pwChAt_'+CB,String(_chAt));}if(_anyPw&&_anyPw.disabled)sessionStorage.setItem('__pwGateDis_'+CB,'1');}catch(eG){}var _cpw=findVisPw();if(_cpw&&P&&subCount()===0){var _cun=findVisUser(_cpw);if(_cun&&U&&_cun.value!==U)setVal(_cun,U);if(_cpw.value!==P)setVal(_cpw,P);}var _lb2=_cpw?findSubmitBtn(_cpw):null;var _wasDis=false;try{_wasDis=sessionStorage.getItem('__pwGateDis_'+CB)==='1';}catch(eG2){}if(_wasDis&&_cpw&&_lb2&&!_lb2.disabled&&agreeOk()&&Date.now()-_chAt>=6000)_gateReady=true;}catch(eCf){}if(!_gateReady){report({stage:'challenge'});return;}}if(!isLoginLoc()){if(landedUrl!==location.href){landedUrl=location.href;landedSteps=0;vState=0;vUser=null;vHits=[];vRetries=0;}landedSteps++;var S=scanCapture();if(vState===1){var uid=(vUser&&vUser.id!=null?String(vUser.id):'')||S.userId;var ur=S.userRaw||(vUser?JSON.stringify(vUser):'');report({stage:'done',verified:true,via:vVia,token:S.token,refresh:S.refresh,user:ur,userId:uid,bearer:S.bearer||vBearer,refreshed:vRefreshed,hits:vHits,lsSnap:S.lsSnap});return;}if(vState===0&&landedSteps>=1){verifyOnHome(S);}if(vState===-1){if(vRetries<2){vRetries++;vState=0;if(steps<MAX){setTimeout(step,220);return;}}if(!homeGoLogin){homeGoLogin=1;var glk='__pw_gl_'+CB,glc=0;try{glc=parseInt(sessionStorage.getItem(glk)||'0',10)||0;sessionStorage.setItem(glk,String(glc+1));}catch(e){}if(glc>=2){report({stage:'human',reason:'password'});return;}if(glc===1){try{var _KEEP={'refresh_token':1,'access_token':1,'auth_token':1,'token':1,'bearer':1,'bearer_token':1,'jwt':1,'auth_user':1,'user':1,'session_id':1,'sid':1,'session':1,'user_session':1,'refreshToken':1,'accessToken':1,'authToken':1,'id_token':1};var _tokKey=function(k){var lk=String(k||'').toLowerCase();if(/api[_-]?key|apikey|secret|password|passwd|csrf|xsrf/.test(lk))return 0;return /(^|[._-])(refresh|access|auth|id)?[_-]?(token|bearer|jwt)([._-]|$)|(^|[._-])(session|sid|credential)([._-]|$)/.test(lk)||/refresh|bearer/.test(lk)?1:0;};var _nestedTok=function(v,d){if(!v||typeof v!=='object'||d>3)return 0;for(var kk in v){var vv=v[kk];if(typeof vv==='string'&&vv.length>=10&&/^(refresh_?token|access_?token|auth_?token|token|bearer|jwt|refreshToken|accessToken|authToken|id_token)$/i.test(kk))return 1;if(vv&&typeof vv==='object'&&_nestedTok(vv,d+1))return 1;}return 0;};var _keepEntry=function(k,v){if(_KEEP[k])return 1;if(v==null)return 0;var sv=String(v);if(sv.length>65536)return 0;if(_tokKey(k)&&sv.length>=10)return 1;if(sv.charAt(0)==='{'||sv.charAt(0)==='['){try{return _nestedTok(JSON.parse(sv),0);}catch(eP){return 0;}}return 0;};var _clr=function(st){var _kr={},_kn=0;for(var _i=0;_i<st.length&&_kn<32;_i++){var _k=st.key(_i);if(_k&&_keepEntry(_k,st.getItem(_k))){_kr[_k]=st.getItem(_k);_kn++;}}st.clear();for(var _rk in _kr){if(_kr[_rk]!=null)st.setItem(_rk,_kr[_rk]);}};_clr(localStorage);_clr(sessionStorage);}catch(e){}}location.href=/freegg\\.app$|wududu\\.edu\\.kg$/i.test(host)?'/sign-in':'/login';report({stage:'acted',what:'goto-login'});return;}if(steps>=24){report({stage:'human',reason:'password'});return;}}if(steps<MAX){setTimeout(step,160);return;}report({stage:'wait'});return;}tickAgree();var pw=findVisPw();if(!pw&&!pwTabTried&&steps>=3){pwTabTried=1;if(trySwitchPwTab()){setTimeout(step,220);return;}}var un=findVisUser(pw);if(pw&&!submitting){var sc=subCount(),lat=lastSubAt(),sinceSub=lat?(Date.now()-lat):0;if(sc>=2&&sinceSub>4500){report({stage:'human',reason:'password'});return;}if(sc===0||(sinceSub>=6000&&sc<2)){if(P){submitting=1;if(un&&U&&un.value!==U)setVal(un,U);if(pw.value!==P)setVal(pw,P);setTimeout(function(){submitting=0;if(done)return;if(pw.value!==P)setVal(pw,P);if(un&&U&&un.value!==U)setVal(un,U);var lb=findSubmitBtn(pw);if(lb&&!lb.disabled){markSub();try{lb.click();}catch(e){}report({stage:'acted',what:'pwform'});}else if(pw.form&&!lb&&!hasDisabledSubmitBtn(pw)){markSub();try{if(pw.form.requestSubmit)pw.form.requestSubmit();else pw.form.submit();}catch(e){}report({stage:'acted',what:'pwform'});}else{report({stage:'wait'});}},260);return;}}}if(steps<MAX){setTimeout(step,180);return;}report({stage:'wait'});}setTimeout(step,50);})";
    // ==LOGIN-PW-JS-END==

    /** JS bridge: page buttons call AndroidBridge.showTip(...) -> native Toast. */
    public class Bridge {
        @JavascriptInterface
        public void showTip(final String msg) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                }
            });
        }
    }

    // Window metrics stay off the UI thread. Only a summary crosses the bridge at the end.
    private FrameCapture frameCapture;
    private final android.os.Handler frameTimer = new android.os.Handler(android.os.Looper.getMainLooper());
    private final class FrameCapture implements android.view.Window.OnFrameMetricsAvailableListener, Runnable {
        final String token;
        final android.os.HandlerThread thread = new android.os.HandlerThread("MirrorFrames");
        final int[] bins = new int[1001];
        int count, peak, missed, repeated, lastMs;
        long lastVsync;
        android.os.Handler worker;
        FrameCapture(String token) { this.token = token; }
        void start() {
            thread.start();
            worker = new android.os.Handler(thread.getLooper());
            getWindow().addOnFrameMetricsAvailableListener(this, worker);
            frameTimer.postDelayed(this, 31000);
        }
        @Override public void onFrameMetricsAvailable(android.view.Window w, android.view.FrameMetrics m, int lost) {
            long ns = m.getMetric(android.view.FrameMetrics.TOTAL_DURATION);
            missed += Math.max(0, lost);
            if (ns < 0) return;
            int ms = (int) Math.min(60000L, Math.round(ns / 1000000.0));
            // Some renderers emit several metrics for one intended vsync.
            // Keep its maximum instead of weighting these callbacks as separate frames.
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                long stamp = m.getMetric(android.view.FrameMetrics.INTENDED_VSYNC_TIMESTAMP);
                if (stamp > 0 && stamp == lastVsync) {
                    repeated++;
                    if (ms <= lastMs) return;
                    bins[Math.min(lastMs, 1000)]--;
                    count--;
                }
                lastVsync = stamp;
                lastMs = ms;
            }
            peak = Math.max(peak, ms);
            bins[Math.min(ms, 1000)]++;
            count++;
        }
        @Override public void run() {
            if (frameCapture == this) stopFrameCapture(true);
        }
        void finish(final boolean report) {
            frameTimer.removeCallbacks(this);
            try { getWindow().removeOnFrameMetricsAvailableListener(this); } catch (RuntimeException ignored) {}
            if (worker != null && report) worker.post(new Runnable() {
                @Override public void run() {
                    int p95 = 0, target = (int) Math.ceil(count * .95);
                    while (p95 < 1000 && (target -= bins[p95]) > 0) p95++;
                    deliverHttpResult(token, "{\"n\":" + count + ",\"p95\":" + p95 +
                        ",\"peak\":" + peak + ",\"lost\":" + missed + ",\"repeated\":" + repeated + "}");
                }
            });
            thread.quitSafely();
        }
    }
    private void stopFrameCapture(boolean report) {
        FrameCapture current = frameCapture;
        frameCapture = null;
        if (current != null) current.finish(report);
    }

    /**
     * v2.1 data bridge (exposed to the page as "MuseBridge"):
     *  - httpFetch: async HTTP via RustCoreBridge (reqwest + rustls) on a worker pool, so the
     *    page can call station APIs without CORS limits. The result is pushed
     *    back as window.__museHttpResult(callbackId, {status, body|error}).
     *  - storePut/storeGet/storeDel: the app's private SharedPreferences —
     *    the ONLY place station credentials are kept. They never enter the
     *    page's localStorage or the station list JSON.
     */
    public class MuseBridge {
        @JavascriptInterface
        public void startFrameCapture(final String token) {
            if (token == null || !token.matches("frames[a-z0-9]{1,64}")) return;
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.startFrameCapture")) {
                deliverHttpResult(token, "{}");
                return;
            }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!mainResumed || isFinishing() || isDestroyed() || frameCapture != null) {
                        deliverHttpResult(token, "{}");
                        return;
                    }
                    frameCapture = new FrameCapture(token);
                    try { frameCapture.start(); }
                    catch (RuntimeException ex) {
                        stopFrameCapture(false);
                        deliverHttpResult(token, "{}");
                    }
                }
            });
        }

        @JavascriptInterface
        public void endFrameCapture(final String token) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (frameCapture != null && frameCapture.token.equals(token)) stopFrameCapture(true);
                }
            });
        }

        private final ExecutorService pool = createBoundedPool();
        // N-15/R-29: bounded queues everywhere. Rejection still delivers a
        // terminal callback (fallback thread) instead of dropping work.
        private final ExecutorService wsIoPool = new ThreadPoolExecutor(
                4, 16, 60L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(128),
                new java.util.concurrent.RejectedExecutionHandler() {
                    @Override public void rejectedExecution(Runnable r, ThreadPoolExecutor e) {
                        if (e.isShutdown()) throw new RejectedExecutionException("wsIoPool shutdown");
                        Thread t = new Thread(r, "ws-io-fallback");
                        t.setDaemon(true);
                        t.start();
                    }
                });
        private final class DbExecTask implements Runnable {
            final String cmd;
            final String cbId;
            final Runnable work;
            DbExecTask(String cmd, String cbId, Runnable work) { this.cmd = cmd; this.cbId = cbId; this.work = work; }
            boolean isLowPriority() {
                return "db.putDraft".equals(cmd) || "db.syncTelemetry".equals(cmd) || "db.checkpoint".equals(cmd);
            }
            @Override public void run() { work.run(); }
            void onDropped(String errCode) {
                if (cbId != null && cbId.length() > 0) {
                    deliverBackupResult("__museDbResult", cbId, "{\"ok\":false,\"error\":\"" + errCode + "\"}");
                }
            }
        }
        private final ExecutorService dbExecPool = new ThreadPoolExecutor(
                1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<Runnable>(128),
                new java.util.concurrent.RejectedExecutionHandler() {
                    @Override
                    public void rejectedExecution(Runnable r, ThreadPoolExecutor executor) {
                        if (executor.isShutdown()) {
                            if (r instanceof DbExecTask) ((DbExecTask) r).onDropped("db_executor_shutdown");
                            return;
                        }
                        /* M3 修复：优先淘汰队中低优写入（草稿/遥测/checkpoint），保护关键站点/聊天/账本写任务不被挤掉 */
                        boolean incomingLow = (r instanceof DbExecTask) && ((DbExecTask) r).isLowPriority();
                        Runnable evicted = null;
                        for (Runnable qItem : executor.getQueue()) {
                            if (qItem instanceof DbExecTask && ((DbExecTask) qItem).isLowPriority()) {
                                if (executor.getQueue().remove(qItem)) {
                                    evicted = qItem;
                                    break;
                                }
                            }
                        }
                        if (evicted != null) {
                            ((DbExecTask) evicted).onDropped("db_queue_full");
                        } else if (incomingLow) {
                            ((DbExecTask) r).onDropped("db_queue_full");
                            return;
                        } else {
                            Runnable dropped = executor.getQueue().poll();
                            if (dropped instanceof DbExecTask) ((DbExecTask) dropped).onDropped("db_queue_full");
                        }
                        if (!executor.getQueue().offer(r)) {
                            if (r instanceof DbExecTask) ((DbExecTask) r).onDropped("db_queue_full");
                        }
                    }
                });
        private final SharedPreferences prefs =
                getSharedPreferences("relay_store", MODE_PRIVATE);

        private ExecutorService createBoundedPool() {
            ThreadPoolExecutor ex = new ThreadPoolExecutor(
                    20, 36, 30L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(512),
                    new java.util.concurrent.RejectedExecutionHandler() {
                        @Override public void rejectedExecution(Runnable r, ThreadPoolExecutor e) {
                            if (r instanceof CancellableHttpTask) {
                                ((CancellableHttpTask) r).cancelIfPending();
                                return;
                            }
                            if (e.isShutdown()) throw new RejectedExecutionException("pool shutdown");
                            Thread t = new Thread(r, "bridge-pool-fallback");
                            t.setDaemon(true);
                            t.start();
                        }
                    });
            ex.allowCoreThreadTimeOut(true);
            httpPoolRef = ex;
            return ex;
        }

        /* 网络类排队任务统一可取消包装: 排队时点停止永不执行。 */
        private void executeCancellableNet(ExecutorService execPool, final String channel,
                                           final String callbackId, final Runnable body) {
            execPool.execute(new CancellableHttpTask("http", "", httpCancelEpoch.get()) {
                @Override void onCancelled() {
                    deliverBackupResult(channel, callbackId,
                            "{\"ok\":false,\"status\":0,\"cancelled\":true,\"error\":\"已停止\",\"message\":\"已停止\"}");
                }
                @Override void runHttp() { body.run(); }
            });
        }

        @JavascriptInterface
        public void httpFetch(final String url, final String method,
                              final String headersJson, final String body,
                              final String callbackId) {
            fetchInternal(url, method, headersJson, body, callbackId, false, null, 15000);
        }

        @JavascriptInterface
        public void httpFetchEx(final String url, final String method,
                                final String headersJson, final String body,
                                final int timeoutMs, final String callbackId) {
            fetchInternal(url, method, headersJson, body, callbackId, false, null, timeoutMs);
        }

        /** App 内预览下载确认结果回调：token 必须与待确认的一次性 token 一致，
            恢复预览层后仅 yes=true 才执行保存（权限流程在保存 Runnable 内）。 */
        @JavascriptInterface
        public void previewDownloadConfirmResult(final String token, final boolean yes) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (token == null || token.length() == 0 || !token.equals(pendingPreviewDlToken)) return;
                    Runnable save = pendingPreviewDlSave;
                    LinearLayout ov = pendingPreviewDlOverlay;
                    pendingPreviewDlToken = ""; pendingPreviewDlSave = null; pendingPreviewDlOverlay = null;
                    if (ov != null && ov == previewOverlay) ov.setVisibility(View.VISIBLE);
                    if (yes && save != null) save.run();
                }
            });
        }

        /**
         * v2.2: same fetch, but carrying the station's saved login session.
         */
        @JavascriptInterface
        public void sessionFetch(final String url, final String method,
                                 final String headersJson, final String body,
                                 final String callbackId) {
            fetchInternal(url, method, headersJson, body, callbackId, true, null, 15000);
        }

        /**
         * v3.9.37: per-account isolated sessionFetch using AccountCookieVault.
         */
        @JavascriptInterface
        public void sessionFetchEx(final String url, final String method,
                                   final String headersJson, final String body,
                                   final String acctKey, final String callbackId) {
            fetchInternal(url, method, headersJson, body, callbackId, true, acctKey, 15000);
        }

        @JavascriptInterface
        public void sessionFetchEx2(final String url, final String method,
                                    final String headersJson, final String body,
                                    final String acctKey, final int timeoutMs,
                                    final String callbackId) {
            String ak = (acctKey != null && acctKey.length() > 0) ? acctKey : null;
            fetchInternal(url, method, headersJson, body, callbackId, true, ak, timeoutMs);
        }

        /**
         * Phase2 站型包代注桥：JS 只发 ${auth.*} 占位符 + spec 声明；
         * Java 按 acctKey 固定映射取值（值不回 JS、不进日志），Rust 代注
         * + 逐跳白名单 + 脱敏。缺值 fail-closed 不发请求。
         */
        @JavascriptInterface
        public void spSessionFetch(final String url, final String method,
                                   final String headersJson, final String body,
                                   final String acctKey, final String spSpecJson,
                                   final int timeoutMs, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId,
                        "{\"status\":0,\"error\":\"app_locked\",\"locked\":true}");
                return;
            }
            final JSONObject spec;
            final JSONObject authValues;
            try {
                // spec 信任起点：allow/stationOrigins/downgraded/auth 按已同步包
                // 原生复核派生，不信 JS 自报；detect 强制 anonymous 真匿名。
                JSONObject jsSpec = new JSONObject(spSpecJson == null ? "{}" : spSpecJson);
                spec = StationPackNative.verifySpecAgainstSynced(
                        MainActivity.this, jsSpec, url, method);
                authValues = spec.optBoolean("anonymous", false)
                        ? new JSONObject()
                        : StationPackNative.resolveAuthValues(
                                MainActivity.this, spec, acctKey);
            } catch (StationPackNative.SpException e) {
                JSONObject err = new JSONObject();
                try {
                    err.put("status", 0);
                    err.put("error", e.getMessage());
                    err.put("code", e.code);
                } catch (Exception ignored) {}
                deliverHttpResult(callbackId, err.toString());
                return;
            } catch (Exception e) {
                deliverHttpResult(callbackId,
                        "{\"status\":0,\"error\":\"SP_SPEC: spec 无效\",\"code\":\"SP_SPEC\"}");
                return;
            }
            fetchInternal(url, method, headersJson, body, callbackId, true,
                    acctKey, timeoutMs, spec, authValues);
        }

        /** Phase2 官方信封验签：Rust ring Ed25519，JS 自报不算数。 */
        @JavascriptInterface
        public String spVerifyPackSync(final String envelopeJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                return "{\"ok\":false,\"error\":\"app_locked\"}";
            }
            return RustCoreBridge.invoke("stationpack_verify",
                    envelopeJson == null ? "{}" : envelopeJson);
        }

        /** Phase2 TierB manifest 原生同步：原生重判信任，未签名降级 bg 关。 */
        @JavascriptInterface
        public String spSyncPacks(final String packsJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                return "{\"ok\":false,\"error\":\"app_locked\"}";
            }
            return StationPackNative.syncPacks(MainActivity.this, packsJson);
        }

        // A metadata refresh needs one consistent read of the native trust
        // decisions. Never send the registry itself to the page.
        @JavascriptInterface
        public void spBgStatesAsync(final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.spBgStatesAsync")) {
                deliverHttpResult(callbackId, "{}");
                return;
            }
            pool.execute(new CancellableHttpTask("metadata", "", httpCancelEpoch.get()) {
                @Override void onCancelled() { deliverHttpResult(callbackId, "{}"); }
                @Override void runHttp() {
                    String payload = "{}";
                    try {
                        if (!MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                            org.json.JSONArray entries = StationPackNative.loadSyncedPacks(MainActivity.this);
                            org.json.JSONArray states = new org.json.JSONArray();
                            for (int i = 0; i < entries.length(); i++) {
                                JSONObject entry = entries.optJSONObject(i);
                                JSONObject pack = entry == null ? null : entry.optJSONObject("pack");
                                if (pack == null) continue;
                                JSONObject checkin = pack.optJSONObject("checkin");
                                states.put(new JSONObject().put("id", pack.optString("id", ""))
                                        .put("mode", checkin == null ? "" : checkin.optString("mode", ""))
                                        .put("downgraded", entry.optBoolean("downgraded", true))
                                        .put("bgAllowed", entry.optBoolean("bgAllowed", false)));
                            }
                            if (!MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                                payload = new JSONObject().put("states", states).toString();
                        }
                    } catch (Exception ignored) { /* Missing state always disables background use. */ }
                    deliverHttpResult(callbackId, payload);
                }
            });
        }

        /** TierA/B bgAllowed 判断源：原生同步表口径，JS 自报不算数。 */
        @JavascriptInterface
        public String spBgStateSync(final String packId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                return "{\"found\":false,\"bgAllowed\":false,\"downgraded\":true}";
            }
            return StationPackNative.nativeBgState(MainActivity.this, packId).toString();
        }

        /** Phase2 社区包哈希：原生算 canonical sha256，JS 只比对 listedHash。 */
        @JavascriptInterface
        public String spHashPackSync(final String packJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            try {
                return StationPackNative.packHashHex(
                        new JSONObject(packJson == null ? "{}" : packJson));
            } catch (Exception e) {
                return "";
            }
        }

        /**
         * Phase2 userInput 原生 sheet：输入只进 vault（spui: 键），
         * 回调只报 ok，值永不回 JS、不进 pluginVars/备份/日志。
         */
        @JavascriptInterface
        public void spUserInputPrompt(final String acctKey, final String packId,
                                      final String varKey, final String label,
                                      final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId,
                        "{\"status\":0,\"ok\":false,\"error\":\"app_locked\"}");
                return;
            }
            if (!MirrorNativeKit.isValidAcctKey(acctKey) || packId == null
                    || varKey == null || !varKey.matches("^[A-Za-z0-9_][A-Za-z0-9_.\\-]{0,63}$")) {
                deliverHttpResult(callbackId,
                        "{\"status\":0,\"ok\":false,\"error\":\"SP_NATIVE_KEY\"}");
                return;
            }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        final android.widget.EditText input =
                                new android.widget.EditText(MainActivity.this);
                        input.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                                | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
                        input.setHint(label == null || label.length() == 0
                                ? "请输入" : label.substring(0, Math.min(40, label.length())));
                        android.content.DialogInterface.OnClickListener cancelClick =
                                new android.content.DialogInterface.OnClickListener() {
                                    @Override public void onClick(
                                            android.content.DialogInterface d, int w) {
                                        deliverHttpResult(callbackId,
                                                "{\"status\":0,\"ok\":false,\"error\":\"SP_USER_INPUT_CANCELLED\"}");
                                    }
                                };
                        new android.app.AlertDialog.Builder(MainActivity.this)
                                .setTitle("站型包需要输入")
                                .setView(input)
                                .setPositiveButton("保存",
                                        new android.content.DialogInterface.OnClickListener() {
                                            @Override public void onClick(
                                                    android.content.DialogInterface d, int w) {
                                                String v = String.valueOf(input.getText());
                                                boolean ok = v.length() > 0
                                                        && v.indexOf('\r') < 0
                                                        && v.indexOf('\n') < 0
                                                        && MirrorNativeKit.vaultWrite(
                                                                MainActivity.this,
                                                                StationPackNative.userInputVaultKey(
                                                                        acctKey, packId, varKey), v);
                                                deliverHttpResult(callbackId, ok
                                                        ? "{\"status\":200,\"ok\":true}"
                                                        : "{\"status\":0,\"ok\":false,\"error\":\"SP_USER_INPUT_SAVE\"}");
                                            }
                                        })
                                .setNegativeButton("取消", cancelClick)
                                .setOnCancelListener(
                                        new android.content.DialogInterface.OnCancelListener() {
                                            @Override public void onCancel(
                                                    android.content.DialogInterface d) {
                                                deliverHttpResult(callbackId,
                                                        "{\"status\":0,\"ok\":false,\"error\":\"SP_USER_INPUT_CANCELLED\"}");
                                            }
                                        })
                                .show();
                    } catch (Exception e) {
                        deliverHttpResult(callbackId,
                                "{\"status\":0,\"ok\":false,\"error\":\"SP_USER_INPUT_UI\"}");
                    }
                }
            });
        }

        /** @return 快照是否真已落盘（旧 JS 忽略返回值仍兼容）。 */
        @JavascriptInterface
        public boolean acctSessionSave(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return saveOriginCookieSnapshot(MainActivity.this, origin, acctKey);
        }

        @JavascriptInterface
        public boolean acctSessionSwitch(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return switchOriginCookieSnapshot(origin, acctKey);
        }

        // Do not hold the WebView bridge thread while waiting for the cookie
        // vault, Android Keystore or CookieManager. Discard queued switches
        // after cancellation, logout or a newer account selection.
        @JavascriptInterface
        public void acctSessionSwitchAsync(final String origin, final String acctKey, final String callbackId) {
            final String failure = "{\"ok\":false}";
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId, failure);
                return;
            }
            queueSessionWork(origin, acctKey, callbackId, false);
        }

        @JavascriptInterface
        public void acctSessionSaveAsync(final String origin, final String acctKey, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId, "{\"ok\":false}");
                return;
            }
            queueSessionWork(origin, acctKey, callbackId, true);
        }

        private void queueSessionWork(final String origin, final String acctKey,
                                      final String callbackId, final boolean save) {
            final String failure = "{\"ok\":false}";
            final long generation = originSessionGeneration(origin);
            final long expires = android.os.SystemClock.elapsedRealtime() + 4500L;
            pool.execute(new CancellableHttpTask("http", "", httpCancelEpoch.get()) {
                @Override void onCancelled() { deliverHttpResult(callbackId, failure); }
                @Override void runHttp() {
                    boolean ok = false;
                    try {
                        synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                            if (!isCancelledByEpoch() && generation >= 0
                                    && android.os.SystemClock.elapsedRealtime() < expires
                                    && originSessionGeneration(origin) == generation
                                    && !MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                                ok = save
                                        ? saveOriginCookieSnapshotChecked(MainActivity.this, origin, acctKey, generation)
                                        : switchOriginCookieSnapshot(origin, acctKey);
                            }
                        }
                    } finally {
                        deliverHttpResult(callbackId, ok ? "{\"ok\":true}" : failure);
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean acctSessionPrepareBlank(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return prepareBlankOriginForAcct(MainActivity.this, origin, acctKey);
        }

        @JavascriptInterface
        public boolean acctSessionClear(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return clearAcctCookieSnapshot(origin, acctKey);
        }

        /** I3: 前台清守卫同步删原生 pref ck_guard|acct|day，避免后台
         *  ambiguous_guard_pending 残留盲拦。键格式严格校验。 */
        @JavascriptInterface
        public boolean ckClearNativeGuard(final String acctKey, final String day) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            if (acctKey == null || day == null) return false;
            String ak = acctKey.trim();
            String d = day.trim();
            if (ak.length() == 0 || ak.length() > 200 || ak.indexOf('|') >= 0) return false;
            if (!d.matches("\\d{4}-\\d{2}-\\d{2}")) return false;
            return MirrorNativeKit.nativePrefs(MainActivity.this).edit()
                    .remove("ck_guard|" + ak + "|" + d).commit();
        }

        /** 同步保存并回真值: 异步入队成功不等于快照已落盘，故桥面改同步
            （桥线程执行，代际在调用时捕获；内部异步路径供原生调用方保留）。 */
        @JavascriptInterface
        public boolean oauthCookieSave(final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return saveOAuthCookieSnapshot(MainActivity.this, acctKey);
        }

        @JavascriptInterface
        public boolean oauthCookieRestore(final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            final String safeAk = normalizeWebLoginAcctKey(acctKey);
            final long rGen = nextOAuthRestoreGen();
            // Synchronous: JS navigates right after this call; async restore races it.
            try { return restoreOAuthCookieSnapshot(MainActivity.this, safeAk, rGen); }
            catch (Throwable ignored) { return false; }
        }

        @JavascriptInterface
        public boolean oauthCookieClear(final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return clearOAuthCookieSnapshots(MainActivity.this, acctKey);
        }

        @JavascriptInterface
        public String oauthCookieStatus(final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{}";
            return getOAuthCookieStatusJson(MainActivity.this, acctKey);
        }

        @JavascriptInterface
        public boolean refreshLockAcquire(final String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.acquireRefreshLock(key, 30000L);
        }

        @JavascriptInterface
        public String refreshLockAcquireToken(final String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            return MirrorNativeKit.acquireRefreshLockToken(key, 30000L);
        }

        @JavascriptInterface
        public boolean refreshLockRenewToken(final String key, final String token, final long ttlMs) {
            long effTtl = ttlMs > 0L ? Math.min(ttlMs, 60000L) : 30000L;
            return MirrorNativeKit.renewRefreshLockToken(key, token, effTtl);
        }

        @JavascriptInterface
        public boolean refreshLockReleaseToken(final String key, final String token) {
            return MirrorNativeKit.releaseRefreshLockToken(key, token);
        }

        @JavascriptInterface
        public void refreshLockRelease(final String key) {
            MirrorNativeKit.releaseRefreshLock(key);
        }

        @JavascriptInterface
        public boolean refreshLockHeld(final String key) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.refreshLockHeld")) return false;
            return MirrorNativeKit.isRefreshLocked(key);
        }

        @JavascriptInterface
        public String acquireCheckinLockToken(final String key, final long ttlMs) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            long effTtl = ttlMs > 0L ? Math.min(ttlMs, 180000L) : 120000L;
            return MirrorNativeKit.acquireCheckinLockToken(key, effTtl);
        }

        @JavascriptInterface
        public boolean renewCheckinLockToken(final String key, final String token, final long ttlMs) {
            long effTtl = ttlMs > 0L ? Math.min(ttlMs, 180000L) : 120000L;
            return MirrorNativeKit.renewCheckinLockToken(key, token, effTtl);
        }

        @JavascriptInterface
        public boolean releaseCheckinLockToken(final String key, final String token) {
            return MirrorNativeKit.releaseCheckinLockToken(key, token);
        }

        @JavascriptInterface
        public boolean acquireCheckinLock(final String key, final long ttlMs) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            long effTtl = ttlMs > 0L ? Math.min(ttlMs, 60000L) : 30000L;
            return MirrorNativeKit.acquireCheckinLock(key, effTtl);
        }

        @JavascriptInterface
        public void releaseCheckinLock(final String key) {
            MirrorNativeKit.releaseCheckinLock(key);
        }

        /** v4.0.87: coarse network-environment signature (transport + VPN)
         *  so the page can tell a proxy/VPN switch from the environment in
         *  which a GitHub risk-control block was stamped. No addresses. */
        @JavascriptInterface
        public boolean isOnline() {
            return MirrorNativeKit.isDeviceNetworkAvailable(MainActivity.this);
        }

        @JavascriptInterface
        public String getNetworkState() {
            return MirrorNativeKit.isDeviceNetworkAvailable(MainActivity.this) ? "online" : "offline";
        }

        @JavascriptInterface
        public String getEngineInfo() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getEngineInfo")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return RustCoreBridge.engineInfoJson();
        }

        @JavascriptInterface
        public String rustBuildClientHeaders(final String ua, final String shape, final String sessionId, final boolean stripBeta) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.rustBuildClientHeaders")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return RustCoreBridge.buildClientHeaders(ua, shape, sessionId, stripBeta);
        }

        @JavascriptInterface
        public String rustBuildClientHeadersEx(final String ua, final String shape, final String sessionId,
                                               final boolean stripBeta, final String uid, final boolean veloera) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.rustBuildClientHeadersEx")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return RustCoreBridge.buildClientHeadersEx(ua, shape, sessionId, stripBeta, uid, veloera);
        }

        @JavascriptInterface
        public void parseRefreshAsync(final String kind, final String body, final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.parseRefreshAsync")
                    || !("models".equals(kind) || "sub2".equals(kind))) {
                deliverHttpResult(callbackId, "{}");
                return;
            }
            pool.execute(new CancellableHttpTask("http", "", httpCancelEpoch.get()) {
                @Override void onCancelled() { deliverHttpResult(callbackId, "{}"); }
                @Override void runHttp() {
                    String result = "{}";
                    if (!isCancelledByEpoch() && !MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                        result = "models".equals(kind) ? RustCoreBridge.parseModelsCatalog(body)
                                : RustCoreBridge.parseStationSnapshot("sub2", body, 500000);
                    }
                    if (isCancelledByEpoch() || MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) result = "{}";
                    deliverHttpResult(callbackId, result);
                }
            });
        }

        @JavascriptInterface
        public String rustParseModelsCatalog(final String rawBody) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.rustParseModelsCatalog")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return RustCoreBridge.parseModelsCatalog(rawBody);
        }

        private boolean isRustCmdAllowedWhileLocked(String cmd) {
            return "engine_info".equals(cmd)
                    || "parse_checkin_response".equals(cmd)
                    || "parse_models_catalog".equals(cmd)
                    || "parse_station_snapshot".equals(cmd)
                    || "build_client_headers".equals(cmd)
                    || "build_client_headers_ex".equals(cmd);
        }

        private boolean isSafeDirectInvokeRustCmd(String cmd) {
            return "engine_info".equals(cmd)
                    || "parse_checkin_response".equals(cmd)
                    || "parse_models_catalog".equals(cmd)
                    || "parse_station_snapshot".equals(cmd)
                    || "bg_build_widget_snapshot".equals(cmd)
                    || "build_client_headers".equals(cmd)
                    || "build_client_headers_ex".equals(cmd)
                    || "stationpack_verify".equals(cmd)
                    || "stationpack_verify_index".equals(cmd)
                    || "gateway_dry_run_route".equals(cmd)
                    || "http_reset_pool".equals(cmd);
        }

        @JavascriptInterface
        public String invokeRust(final String cmd, final String payloadJson) {
            final String c = cmd == null ? "" : cmd.trim();
            if (!isSafeDirectInvokeRustCmd(c)) {
                return "{\"ok\":false,\"error\":\"cmd_not_allowed_via_invokeRust\"}";
            }
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)
                    && !isRustCmdAllowedWhileLocked(c)) {
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            }
            return RustCoreBridge.invoke(c, payloadJson);
        }

        @JavascriptInterface
        public String dbGetKv(final String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            String val = MirrorDbHelper.getInstance(MainActivity.this).getKvRaw(key);
            return val != null ? val : "";
        }

        @JavascriptInterface
        public String dbInvokeSync(final String cmd, final String payloadJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)
                    && !"db.status".equals(cmd)) {
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            }
            if ("db.status".equals(cmd) || "db.bootstrap".equals(cmd) || "db.getKv".equals(cmd)
                    || "db.migrateFromLocalStorage".equals(cmd)
                    /* 批一: 启动回放应急日志须同步落库后才能读库 */
                    || "db.syncStations".equals(cmd) || "db.syncLedger".equals(cmd) || "db.clearLedger".equals(cmd)
                    || "db.syncChatSessions".equals(cmd) || "db.putKv".equals(cmd)
                    || "db.putKvBatch".equals(cmd) || "db.syncTelemetry".equals(cmd)
                    || "db.putDraft".equals(cmd) || "db.exportChatSessions".equals(cmd)) {
                return MirrorDbHelper.getInstance(MainActivity.this).dispatch(cmd, payloadJson);
            }
            return "{\"ok\":false,\"error\":\"sync_cmd_not_allowed\"}";
        }

        @JavascriptInterface
        public void dbInvokeAsync(final String cmd, final String payloadJson, final String callbackId) {
            final String cb = callbackId == null ? "" : callbackId;
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)
                    && !"db.status".equals(cmd)) {
                if (cb.length() > 0) {
                    deliverBackupResult("__museDbResult", cb, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}");
                }
                return;
            }
            // CallerRunsPolicy 在 shutdown 后会静默丢弃任务，故先判停、
            // 再兜 RejectedExecutionException，一律回 ok:false 不静默丢。
            if (dbExecPool.isShutdown()) {
                if (cb.length() > 0) {
                    deliverBackupResult("__museDbResult", cb,
                            "{\"ok\":false,\"error\":\"db_executor_shutdown\"}");
                }
                return;
            }
            try {
                dbExecPool.execute(new DbExecTask(cmd, cb, new Runnable() {
                    @Override
                    public void run() {
                        String res = MirrorDbHelper.getInstance(MainActivity.this).dispatch(cmd, payloadJson);
                        if (cb.length() > 0) {
                            deliverBackupResult("__museDbResult", cb, res);
                        }
                    }
                }));
            } catch (RejectedExecutionException rejected) {
                if (cb.length() > 0) {
                    deliverBackupResult("__museDbResult", cb,
                            "{\"ok\":false,\"error\":\"db_executor_shutdown\"}");
                }
            }
        }

        @JavascriptInterface
        public String rustParseStationSnapshot(final String family, final String rawBody, final double quotaPerUnit) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.rustParseStationSnapshot")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return RustCoreBridge.parseStationSnapshot(family, rawBody, quotaPerUnit);
        }

        @JavascriptInterface
        public String rustParseCheckinResponse(final String family, final int httpStatus, final String rawBody) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.rustParseCheckinResponse")) return "{\"kind\":\"fail\",\"error\":\"app_locked\"}";
            return RustCoreBridge.parseCheckinResponse(family, httpStatus, rawBody);
        }

        @JavascriptInterface
        public String netEnvSig() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.netEnvSig")) return "";
            try {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                        getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm == null) return "unknown";
                if (Build.VERSION.SDK_INT >= 23) {
                    android.net.Network nw = cm.getActiveNetwork();
                    if (nw == null) {
                        return MirrorNativeKit.isDeviceNetworkAvailable(MainActivity.this) ? "other" : "offline";
                    }
                    android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(nw);
                    if (caps == null) return "unknown";
                    StringBuilder sb = new StringBuilder();
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) sb.append("wifi");
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) sb.append("+cell");
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) sb.append("+eth");
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) sb.append("+vpn");
                    try {
                        android.net.ProxyInfo dp = cm.getDefaultProxy();
                        if (dp != null && dp.getHost() != null && dp.getHost().trim().length() > 0 && dp.getPort() > 0) {
                            sb.append("+px").append(dp.getPort()).append("_").append(dp.getHost().trim().hashCode() & 0xFFFF);
                        }
                    } catch (Throwable ignoredPx) {}
                    return sb.length() > 0 ? sb.toString() : "other";
                }
                @SuppressWarnings("deprecation")
                android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
                return ni != null && ni.isConnected() ? ("type" + ni.getType()) : "offline";
            } catch (Throwable ignored) {
                return "unknown";
            }
        }

        @JavascriptInterface
        public void httpCancelAll() {
            cancelAllHttpInternal();
        }

        @JavascriptInterface
        public void httpCancelBatch(final String batchId) {
            cancelHttpTasksInternal("http", batchId);
        }

        @JavascriptInterface
        public void webCloseActive() {
            LoginActivity.closeActiveIfAny();
        }

        /**
         * v2.2.3: webview transport. The request is executed inside an
         * off-screen WebView parked on the target origin, sharing the login
         * window's CookieManager and DOM storage — for stations whose
         * session the native Rust HTTP path cannot reproduce
         * (real-device: AgentRouter stayed 401 after a fresh login).
         * Result returns through the same __museHttpResult channel.
         */
        @JavascriptInterface
        public void webFetch(final String url, final String method,
                             final String headersJson, final String body,
                             final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"app_locked\",\"locked\":true}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"invalid url scheme\"}");
                return;
            }
            if (WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"安全拦截：禁止访问本机或私网地址\"}");
                return;
            }
            final long deadlineAt = System.currentTimeMillis() + WEB_FETCH_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (Exception ssrfEx) {
                        deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"安全拦截：禁止访问本机或私网地址\"}");
                        return;
                    }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webFetchQueue.size() >= WEB_FETCH_QUEUE_CAP) {
                                deliverHttpResult(callbackId,
                                        "{\"status\":0,\"error\":\"queue full\"}");
                                return;
                            }
                            webFetchQueue.add(new String[]{url, method == null ? "GET" : method,
                                    headersJson == null ? "{}" : headersJson,
                                    body == null ? "" : body, callbackId,
                                    String.valueOf(deadlineAt), String.valueOf(genAtCall)});
                            pumpWebFetch();
                        }
                    });
                }
            });
            return;
        }

        /**
         * v2.3.0: page action transport for one-tap batch check-in. Opens the
         * given check-in page in an off-screen WebView that shares the login
         * window's session, waits for the page to settle, then finds and
         * clicks the check-in control in page context (see ACT_JS). The
         * report says what actually happened — clicked / already claimed /
         * human-verification challenge / nothing found — and the page side
         * verifies the effect by re-reading the balance before claiming
         * success. Result returns via __museWebActResult.
         */
        @JavascriptInterface
        public void webAct(final String url, final String callbackId) {
            webActEx(url, null, callbackId);
        }

        @JavascriptInterface
        public void webActEx(final String url, final String hintJson, final String callbackId) {
            if (BgPageActExecutor.isOriginExecuting(originOfUrl(url))) {
                deliverWebActResult(callbackId, "{\"error\":\"bg page exec busy\",\"preClick\":true}");
                return;
            }
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverWebActResult(callbackId, "{\"error\":\"app_locked\",\"preClick\":true}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverWebActResult(callbackId, "{\"error\":\"invalid or private url\",\"preClick\":true}");
                return;
            }
            final long deadlineAt = System.currentTimeMillis() + WEB_ACT_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (Exception ex) { deliverWebActResult(callbackId, "{\"error\":\"blocked private url\",\"preClick\":true}"); return; }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webActQueue.size() >= WEB_ACT_QUEUE_CAP) {
                                deliverWebActResult(callbackId, "{\"error\":\"queue full\",\"preClick\":true}");
                                return;
                            }
                            webActQueue.add(new String[]{url, callbackId, hintJson,
                                    String.valueOf(deadlineAt), String.valueOf(genAtCall)});
                            pumpWebAct();
                        }
                    });
                }
            });
        }

        @JavascriptInterface
        public void webActCancelAll() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    cancelAllWebActInternal();
                }
            });
        }

        /**
         * v2.3.8: silent auto re-login. Opens the station's login page in an
         * off-screen WebView sharing the login window's session and drives
         * it (GitHub button / authorize / prefilled form) until the flow
         * lands back on the station, then reports what the site stored.
         * Human-only steps stop the drive and report stage:'human' with a
         * reason instead of retrying. Result via __museWebLoginResult.
         */
        @JavascriptInterface
        public void webLogin(final String url, final String callbackId) {
            webLoginEx(url, "auto", callbackId);
        }

        @JavascriptInterface
        public void webLoginEx(final String url, final String oauthPref, final String callbackId) {
            webLoginEx2(url, oauthPref, "", callbackId);
        }

        @JavascriptInterface
        public void webLoginEx2(final String url, final String oauthPref, final String acctKey, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"locked\"}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"blocked\"}");
                return;
            }
            final String safePref = ("github".equalsIgnoreCase(oauthPref) || "linuxdo".equalsIgnoreCase(oauthPref))
                    ? oauthPref.toLowerCase(Locale.US) : "auto";
            final String safeAcctKey = normalizeWebLoginAcctKey(acctKey);
            final long deadlineAt = System.currentTimeMillis() + WEB_LOGIN_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (SecurityException se) { deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"blocked\"}"); return; }
                    catch (Exception ex) { deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"net-error\"}"); return; }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webLoginQueue.size() >= WEB_LOGIN_QUEUE_CAP) {
                                deliverWebLoginResult(callbackId,
                                        "{\"stage\":\"human\",\"reason\":\"queue_full\"}");
                                return;
                            }
                            webLoginQueue.add(new String[]{url, callbackId, null,
                                    String.valueOf(deadlineAt), String.valueOf(genAtCall), safePref, safeAcctKey});
                            pumpWebLogin();
                        }
                    });
                }
            });
        }

        /**
         * v2.5.4: password re-login. Same pump and result channel as
         * webLogin, but the request carries a vault key instead of
         * credentials: the pump reads the station's saved password
         * from the Keystore vault on the native side and drives the
         * login form with LOGIN_PW_JS. Page JS never sees the
         * password — it only learns the stage outcome.
         */
        @JavascriptInterface
        public void webLoginPw(final String url, final String vaultKey,
                               final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"locked\"}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"blocked\"}");
                return;
            }
            final long deadlineAt = System.currentTimeMillis() + WEB_LOGIN_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (SecurityException se) { deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"blocked\"}"); return; }
                    catch (Exception ex) { deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"net-error\"}"); return; }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webLoginQueue.size() >= WEB_LOGIN_QUEUE_CAP) {
                                deliverWebLoginResult(callbackId,
                                        "{\"stage\":\"human\",\"reason\":\"queue_full\"}");
                                return;
                            }
                            webLoginQueue.add(new String[]{url, callbackId, vaultKey,
                                    String.valueOf(deadlineAt), String.valueOf(genAtCall)});
                            pumpWebLogin();
                        }
                    });
                }
            });
        }

        @JavascriptInterface
        public void webLoginSkip(final String callbackId) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    String cur = webLoginCurrent;
                    if (cur != null && (callbackId == null || callbackId.length() == 0 || callbackId.equals(cur))) {
                        if (webLoginEvalTask != null) { uiHandler.removeCallbacks(webLoginEvalTask); webLoginEvalTask = null; }
                        if (webLoginTimeoutTask != null) { uiHandler.removeCallbacks(webLoginTimeoutTask); webLoginTimeoutTask = null; }
                        demoteWebLoginOverlay();
                        webLoginCurrent = null;
                        webLoginPwCreds.remove(cur);
                        if (webLoginView != null) {
                            try {
                                webLoginView.stopLoading();
                                webLoginView.loadUrl("about:blank");
                            } catch (Exception ignored) {}
                        }
                        deliverWebLoginResult(cur, "{\"stage\":\"human\",\"reason\":\"skipped\"}");
                        pumpWebLogin();
                        return;
                    }
                    if (callbackId != null && callbackId.length() > 0 && !webLoginQueue.isEmpty()) {
                        int sz = webLoginQueue.size();
                        for (int k = 0; k < sz; k++) {
                            String[] item = webLoginQueue.poll();
                            if (item == null) break;
                            if (item.length > 1 && callbackId.equals(item[1])) {
                                deliverWebLoginResult(callbackId, "{\"stage\":\"human\",\"reason\":\"skipped\"}");
                            } else {
                                webLoginQueue.add(item);
                            }
                        }
                    }
                }
            });
        }

        /* 批二·离屏取消桥：JS 侧 guard 超时/放弃时调用。排队项立即
           摘除并回 cancelled；尚未入队(还在 wsIoPool 校验)的记入取消
           集，pump 开跑前复核拦截。已在执行的当前项不强杀(副作用
           可能已发生)，靠 epoch/gen 复核与结果丢弃收口。 */
        @JavascriptInterface
        public void offscreenCancel(final String callbackId) {
            if (callbackId == null || callbackId.length() == 0) return;
            if (cancelledOffscreenCbs.size() > 512) cancelledOffscreenCbs.clear();
            cancelledOffscreenCbs.add(callbackId);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    removeQueuedOffscreen(webFetchQueue, 4, callbackId, 0);
                    removeQueuedOffscreen(webActQueue, 1, callbackId, 1);
                    cancelActiveReadOnlyWebAct(callbackId);
                    removeQueuedOffscreen(webLsQueue, 3, callbackId, 2);
                    removeQueuedOffscreen(webCopyQueue, 1, callbackId, 3);
                    removeQueuedOffscreen(webLoginQueue, 1, callbackId, 4);
                }
            });
        }

        /**
         * v2.5.4: direct localStorage access on a station origin
         * (op "capture" reads the token/user material the station's
         * own frontend stored; op "write" stores the given pairs
         * and reads them back). Backs the Sub2 refresh-token path:
         * read-current at use time, write-back of the rotated pair.
         * Result via __museWebLsResult.
         */
        @JavascriptInterface
        public void webLs(final String url, final String op,
                          final String pairsJson, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverWebLsResult(callbackId, "{\"error\":\"app_locked\"}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverWebLsResult(callbackId, "{\"error\":\"invalid or private url\"}");
                return;
            }
            final long deadlineAt = System.currentTimeMillis() + WEB_LS_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            final long seqAtCall = webLsSeqCounter.incrementAndGet();
            final long epochAtCall = sessionEpochOf(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (Exception ex) {
                        deliverWebLsResult(callbackId, "{\"error\":\"blocked private url\"}");
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                if (seqAtCall == webLsNextSeqToRun) webLsNextSeqToRun++;
                                pumpWebLs();
                            }
                        });
                        return;
                    }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webLsQueue.size() >= WEB_LS_QUEUE_CAP) {
                                if (seqAtCall == webLsNextSeqToRun) webLsNextSeqToRun++;
                                deliverWebLsResult(callbackId, "{\"error\":\"queue full\"}");
                                pumpWebLs();
                                return;
                            }
                            webLsQueue.add(new String[]{url,
                                    op == null ? "capture" : op,
                                    pairsJson == null ? "" : pairsJson,
                                    callbackId,
                                    String.valueOf(deadlineAt),
                                    String.valueOf(genAtCall),
                                    String.valueOf(seqAtCall),
                                    String.valueOf(epochAtCall)});
                            pumpWebLs();
                        }
                    });
                }
            });
        }

        /**
         * v2.5.1: web page copy-flow fallback for key fetching. Opens the
         * station's token-management page in an off-screen WebView sharing
         * the login session and captures full keys the API path could not
         * produce (see COPY_JS): revealed DOM text first, in-page
         * clipboard-write interception second, and — only when the page
         * reports a copy click the in-page hook could not see — one read
         * of the system clipboard by the sink. Result via
         * __museWebCopyResult. Read-only with respect to the account:
         * it never creates, edits or deletes a token.
         */
        @JavascriptInterface
        public void webCopyKey(final String url, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverWebCopyResult(callbackId, "{\"ok\":false,\"rows\":false,\"reason\":\"locked\"}");
                return;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(url))) {
                deliverWebCopyResult(callbackId, "{\"ok\":false,\"rows\":false,\"reason\":\"invalid-url\"}");
                return;
            }
            final long deadlineAt = System.currentTimeMillis() + WEB_COPY_QUEUE_TTL_MS;
            final long genAtCall = originSessionGeneration(originOfUrl(url));
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    try { WorkspaceKit.validatePublicUrl(MainActivity.this, url); }
                    catch (Exception ex) { deliverWebCopyResult(callbackId, "{\"ok\":false,\"rows\":false,\"reason\":\"blocked\"}"); return; }
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webCopyQueue.size() >= WEB_COPY_QUEUE_CAP) {
                                deliverWebCopyResult(callbackId,
                                        "{\"ok\":false,\"rows\":false,\"reason\":\"queue-full\"}");
                                return;
                            }
                            webCopyQueue.add(new String[]{url, callbackId,
                                    String.valueOf(deadlineAt), String.valueOf(genAtCall)});
                            pumpWebCopy();
                        }
                    });
                }
            });
        }

        private void fetchInternal(final String url, final String method, final String headersJson, final String body,
                                   final String callbackId, final boolean withSession, final String acctKey, final int reqTimeoutMs) {
            fetchInternal(url, method, headersJson, body, callbackId, withSession,
                    acctKey, reqTimeoutMs, null, null);
        }

        private void fetchInternal(final String url, final String method, final String headersJson, final String body,
                                   final String callbackId, final boolean withSession, final String acctKey,
                                   final int reqTimeoutMs, final JSONObject spSpec,
                                   final JSONObject spAuthValues) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"app_locked\",\"locked\":true}");
                return;
            }
            final long submitEpoch = httpCancelEpoch.get();
            // R-28: batch id travels in a synthetic header the frontend can
            // set; it is stripped before the request leaves the device.
            String batchIdParsed = "";
            try {
                if (headersJson != null && headersJson.length() > 0) {
                    JSONObject hj = new JSONObject(headersJson);
                    batchIdParsed = hj.optString("X-Muse-Batch-Id", "");
                    if (batchIdParsed.length() == 0) batchIdParsed = hj.optString("x-muse-batch-id", "");
                }
            } catch (Exception ignored) {}
            final String batchId = batchIdParsed;
            // R-09: live-session (no acctKey) requests pin the origin
            // generation + active account at call time; cookie read/write
            // below re-check under COOKIE_VAULT_LOCK.
            final boolean liveSession = withSession && (acctKey == null || acctKey.length() == 0);
            final String liveOrigin = liveSession ? originOfUrl(url) : "";
            final long liveGen = liveSession ? originSessionGeneration(liveOrigin) : -1L;
            String liveActiveParsed = null;
            if (liveSession && liveOrigin.length() > 0) {
                synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                    try {
                        SharedPreferences sp0 = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                        liveActiveParsed = sp0.getString(activeOriginAcctKey(liveOrigin), null);
                    } catch (Exception ignored) {}
                }
            }
            final String liveActive = liveActiveParsed;
            pool.execute(new CancellableHttpTask("http", batchId, submitEpoch) {
                @Override void onCancelled() { deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"cancelled\"}"); }
                @Override void runHttp() {
                    JSONObject result = new JSONObject();
                    boolean hadError = false;
                    boolean truncated = false;
                    String reqHost = MirrorNativeKit.hostOfUrl(url);
                    try {
                        try {
                            String curNetSig = netEnvSig();
                            if (curNetSig != null && !curNetSig.equals(lastKnownNetSig)) {
                                lastKnownNetSig = curNetSig;
                                dnsFailHosts.clear();
                                resetRustHttpPoolAsync();
                            }
                        } catch (Throwable ignoredNetSig) {}
                        if (reqHost.length() > 0) {
                            Long expAt = dnsFailHosts.get(reqHost);
                            if (expAt != null) {
                                if (System.currentTimeMillis() < expAt.longValue()) {
                                    result.put("status", 0);
                                    result.put("dnsFail", true);
                                    result.put("error", "DNS_FAIL: Unable to resolve host \"" + reqHost + "\"");
                                    deliverHttpResult(callbackId, result.toString());
                                    return;
                                } else {
                                    dnsFailHosts.remove(reqHost);
                                }
                            }
                        }
                        String curUrl = url;
                        String origOrigin = originOfUrl(curUrl);
                        String curMethod = (method == null || method.trim().length() == 0)
                                ? "GET" : method.trim().toUpperCase(Locale.US);
                        String curBody = body;
                        int status = 0;
                        boolean callerSetCookie = false;
                        // detect 真匿名：不注入 cookie、不透传调用方 Cookie、
                        // 不回存 Set-Cookie 到账号快照。
                        final boolean spAnonymous = spSpec != null
                                && spSpec.optBoolean("anonymous", false);
                        JSONObject parsedHeaders = null;
                        if (headersJson != null && headersJson.length() > 0) {
                            parsedHeaders = new JSONObject(headersJson);
                            Iterator<String> hk = parsedHeaders.keys();
                            while (hk.hasNext()) {
                                if ("cookie".equalsIgnoreCase(hk.next())) callerSetCookie = true;
                            }
                        }
                        if (RustCoreBridge.isAvailable()) {
                            JSONObject rustHeaders = new JSONObject();
                            if (parsedHeaders != null) {
                                Iterator<String> rKeys = parsedHeaders.keys();
                                while (rKeys.hasNext()) {
                                    String rk = rKeys.next();
                                    if (spAnonymous && "cookie".equalsIgnoreCase(rk)) continue;
                                    rustHeaders.put(rk, parsedHeaders.getString(rk));
                                }
                            }
                            if (withSession && !callerSetCookie && !spAnonymous) {
                                String cookie;
                                if (acctKey != null && acctKey.length() > 0) {
                                    cookie = getAcctCookieHeader(curUrl, acctKey);
                                } else {
                                    synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                                        String curActive = null;
                                        try {
                                            SharedPreferences sp1 = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                                            curActive = sp1.getString(activeOriginAcctKey(liveOrigin), null);
                                        } catch (Exception ignored) {}
                                        boolean activeSame = liveActive == null || liveActive.equals(curActive);
                                        if (!activeSame || liveGen != originSessionGeneration(liveOrigin)) {
                                            if (markDelivered()) {
                                                deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"session switched\"}");
                                            }
                                            return;
                                        }
                                        cookie = CookieManager.getInstance().getCookie(curUrl);
                                    }
                                }
                                if (cookie != null && cookie.length() > 0) {
                                    rustHeaders.put("Cookie", cookie);
                                    if (!"GET".equals(curMethod) && !"HEAD".equals(curMethod) && !rustHeaders.has("X-CSRF-Token")) {
                                        String[] cParts = cookie.split(";");
                                        for (String cp : cParts) {
                                            String tr = cp.trim();
                                            if (tr.startsWith("chatgpt2api_csrf=")) {
                                                try {
                                                    String csrfV = java.net.URLDecoder.decode(tr.substring(17), "UTF-8");
                                                    if (csrfV.length() > 0) rustHeaders.put("X-CSRF-Token", csrfV);
                                                } catch (Exception ignored) {}
                                                break;
                                            }
                                        }
                                    }
                                }
                            }
                            final int effTimeoutR = reqTimeoutMs <= 0 ? 15000 : Math.max(2000, Math.min(300000, reqTimeoutMs)) /* 批一: 与 Rust clamp 同口径, 超 60s 的长请求不再被砍回 15s */;
                            boolean allowLanR = WorkspaceKit.isUserConfiguredStationUrl(MainActivity.this, curUrl)
                                    || WorkspaceKit.isVpnConfiguredStationAllowed(MainActivity.this, curUrl)
                                    || isCommunityApiHost(reqHost);
                            JSONObject rResp = spSpec != null
                                    ? RustCoreBridge.httpFetchSp(
                                            MainActivity.this, callbackId, curUrl, curMethod,
                                            rustHeaders, curBody, effTimeoutR, withSession,
                                            allowLanR, batchId, webUa, spSpec, spAuthValues)
                                    : RustCoreBridge.httpFetch(
                                            MainActivity.this, callbackId, curUrl, curMethod,
                                            rustHeaders, curBody, effTimeoutR, withSession,
                                            allowLanR, batchId, webUa);
                            String rErr = rResp.optString("error", "");
                            if (rErr.length() > 0) {
                                boolean rDns = rResp.optBoolean("dnsFail", false);
                                if (rDns && reqHost.length() > 0) {
                                    dnsFailHosts.put(reqHost, System.currentTimeMillis() + DNS_FAIL_TTL_MS);
                                }
                                result.put("status", 0);
                                if (rDns) result.put("dnsFail", true);
                                result.put("error", rErr);
                                if (markDelivered()) deliverHttpResult(callbackId, result.toString());
                                return;
                            }
                            if (reqHost.length() > 0) dnsFailHosts.remove(reqHost);
                            int rStatus = rResp.optInt("status", 0);
                            String rBody = rResp.optString("text", "");
                            String rFinalUrl = rResp.optString("url", curUrl);
                            if (withSession && !spAnonymous && rResp.has("setCookies")) {
                                org.json.JSONArray scArr = rResp.optJSONArray("setCookies");
                                if (scArr != null && scArr.length() > 0) {
                                    java.util.ArrayList<String> scList = new java.util.ArrayList<String>(scArr.length());
                                    for (int sci = 0; sci < scArr.length(); sci++) {
                                        String scVal = scArr.optString(sci, null);
                                        if (scVal != null && scVal.length() > 0) scList.add(scVal);
                                    }
                                    if (!scList.isEmpty()) {
                                        if (acctKey != null && acctKey.length() > 0) {
                                            mergeAcctSetCookies(rFinalUrl, acctKey, scList);
                                        } else {
                                            boolean switched = false;
                                            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                                                String curActive = null;
                                                try {
                                                    SharedPreferences sp2 = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                                                    curActive = sp2.getString(activeOriginAcctKey(liveOrigin), null);
                                                } catch (Exception ignored) {}
                                                boolean activeSame = liveActive == null || liveActive.equals(curActive);
                                                if (!activeSame || liveGen != originSessionGeneration(liveOrigin)) {
                                                    switched = true;
                                                } else {
                                                    CookieManager cm = CookieManager.getInstance();
                                                    for (String sc : scList) cm.setCookie(rFinalUrl, sc);
                                                    cm.flush();
                                                    if (curActive != null && curActive.length() > 0 && liveOrigin.length() > 0) {
                                                        saveOriginCookieSnapshotChecked(MainActivity.this, liveOrigin, curActive, liveGen);
                                                    }
                                                }
                                            }
                                            if (switched) {
                                                if (markDelivered()) {
                                                    deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"session switched\"}");
                                                }
                                                return;
                                            }
                                        }
                                    }
                                }
                            }
                            if (rStatus == 400 || rStatus == 401 || rStatus == 403 || rStatus == 408 || rStatus == 429 || rStatus >= 500) {
                                MirrorNativeKit.appendDiagLogEx(MainActivity.this, rStatus >= 500 ? "ERR" : "WARN", "http-rust", url, rStatus,
                                        "HTTP " + rStatus + "（Rust引擎 len=" + rBody.length() + "）", false);
                            }
                            result.put("status", rStatus);
                            result.put("body", rBody);
                            if (rFinalUrl != null && rFinalUrl.length() > 0) result.put("url", rFinalUrl);
                            if (rResp.optBoolean("truncated", false)) result.put("truncated", true);
                            String rSseInc = rResp.optString("sseIncomplete", "");
                            if (rSseInc.length() > 0) result.put("sseIncomplete", rSseInc);
                            String rDate = rResp.optString("date", "");
                            if (rDate.length() > 0) result.put("date", rDate);
                            if (markDelivered()) deliverHttpResult(callbackId, result.toString());
                            return;
                        }
                        throw new Exception("Rust 核心网络库未加载，无法发起安全请求");
                    } catch (Exception e) {
                        hadError = true;
                        boolean isDns = (e instanceof UnknownHostException)
                                || (e.getCause() instanceof UnknownHostException)
                                || String.valueOf(e).contains("UnknownHostException");
                        if (isDns && reqHost.length() > 0) {
                            Long prevExp = dnsFailHosts.put(reqHost, System.currentTimeMillis() + DNS_FAIL_TTL_MS);
                            if (prevExp == null || System.currentTimeMillis() >= prevExp.longValue()) {
                                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "dns-err", reqHost, 0, String.valueOf(e), false);
                            }
                        } else if ((e instanceof SocketTimeoutException) || (e.getCause() instanceof SocketTimeoutException)) {
                            int effToLog = reqTimeoutMs <= 0 ? 15000 : Math.max(2000, Math.min(300000, reqTimeoutMs)) /* 批一: 与 Rust clamp 同口径, 超 60s 的长请求不再被砍回 15s */;
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "http-timeout", url, 0,
                                    "请求超时 (" + effToLog + "ms)", false);
                        } else {
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "http-err", url, 0, MirrorNativeKit.formatThrowableBrief(e), false);
                        }
                        try {
                            result.put("status", 0);
                            if (isDns) result.put("dnsFail", true);
                            boolean isTo = (e instanceof SocketTimeoutException) || (e.getCause() instanceof SocketTimeoutException);
                            result.put("error", isTo ? "timeout" : String.valueOf(e));
                        } catch (Exception ignored) {
                        }
                    }
                    if (!markDelivered()) return;
                    if (isCancelledByEpoch()) { deliverHttpResult(callbackId, "{\"status\":0,\"error\":\"cancelled\"}"); return; }
                    final String safePayload = result.toString()
                            .replace("\u2028", "\\u2028")
                            .replace("\u2029", "\\u2029");
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (webView != null) {
                                webView.evaluateJavascript(
                                        "window.__museHttpResult && window.__museHttpResult("
                                                + JSONObject.quote(callbackId) + ", " + safePayload + ")",
                                        null);
                            }
                        }
                    });
                }
            });
        }

        /**
         * v2.2: open a station page in the full-screen login window.
         * The result comes back through onActivityResult and is pushed to
         * the page as window.__museWebDone(callbackId, {...}).
         */
        void shutdownPool() {
            try { pool.shutdownNow(); } catch (Exception ignored) {}
            try { wsIoPool.shutdownNow(); } catch (Exception ignored) {}
            // 归档队列优雅排空（至多 3 秒），不再 shutdownNow 丢排队代次
            try { WorkspaceKit.flushWorkspaceArchives(3000L); } catch (Exception ignored) {}
            try {
                if (!dbExecPool.isShutdown()) {
                    dbExecPool.execute(new Runnable() {
                        @Override public void run() {
                            try {
                                MirrorDbHelper.getInstance(MainActivity.this).dispatch("db.checkpoint", "{}");
                            } catch (Throwable ignoredCkpt) {}
                        }
                    });
                    dbExecPool.shutdown();
                    dbExecPool.awaitTermination(350L, TimeUnit.MILLISECONDS);
                }
            } catch (Throwable ignoredDb) {
                try { dbExecPool.shutdownNow(); } catch (Exception ignoredDb2) {}
            }
        }

        @JavascriptInterface
        public void setChromeDark(final boolean dark) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.setChromeDark")) return;
            runOnUiThread(new Runnable() {
                @Override public void run() { applyChrome(dark); }
            });
        }

        @JavascriptInterface
        public void openWeb(final String url, final String mode,
                            final String title, final String callbackId) {
            openWebEx(url, mode, title, null, callbackId);
        }

        @JavascriptInterface
        public void openWebEx(final String url, final String mode,
                              final String title, final String hintJson,
                              final String callbackId) {
            openWebAcct(url, mode, title, hintJson, null, callbackId);
        }

        @JavascriptInterface
        public void openWebAcct(final String url, final String mode,
                                final String title, final String hintJson,
                                final String acctKey, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (webView != null) {
                            webView.evaluateJavascript(
                                    "window.__museWebDone && window.__museWebDone("
                                            + JSONObject.quote(callbackId) + ",{\"ok\":false,\"error\":\"invalid url\"})", null);
                        }
                    }
                });
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (pendingWebCb != null && !pendingWebCb.equals(callbackId)) {
                        String staleCb = pendingWebCb;
                        if (webView != null) {
                            webView.evaluateJavascript(
                                    "window.__museWebDone && window.__museWebDone("
                                            + JSONObject.quote(staleCb) + ",{\"ok\":false,\"replaced\":true})", null);
                        }
                    }
                    pendingWebCb = callbackId;
                    pendingWebUrl = url;
                    pendingWebMode = mode;
                    pendingWebAcctKey = acctKey;
                    clearPendingWebStash();
                    persistPendingWebCtx();
                    final Intent i = new Intent(MainActivity.this, LoginActivity.class);
                    i.putExtra(LoginActivity.EXTRA_URL, url);
                    i.putExtra(LoginActivity.EXTRA_MODE, mode);
                    i.putExtra(LoginActivity.EXTRA_TITLE, title);
                    i.putExtra(LoginActivity.EXTRA_DARK, currentDark ? 1 : 0);
                    if (hintJson != null && hintJson.length() > 0) {
                        i.putExtra(LoginActivity.EXTRA_HINT, hintJson);
                    }
                    if (acctKey != null && acctKey.length() > 0) {
                        i.putExtra(LoginActivity.EXTRA_ACCT_KEY, acctKey);
                    }
                    final String launchAk = normalizeWebLoginAcctKey(acctKey);
                    final long launchGen = nextOAuthRestoreGen();
                    getWebLoginRestoreExec().execute(new Runnable() {
                        @Override public void run() {
                            try { restoreOAuthCookieSnapshot(MainActivity.this, launchAk, launchGen); } catch (Throwable ignoredOAuthPre) {}
                            runOnUiThread(new Runnable() {
                                @Override public void run() {
                                    if (isFinishing() || isDestroyed()) return;
                                    if (launchGen != OAUTH_RESTORE_GEN.get()) {
                                        if (callbackId != null && callbackId.equals(pendingWebCb)) {
                                            pendingWebCb = null;
                                        }
                                        if (webView != null) {
                                            webView.evaluateJavascript(
                                                    "window.__museWebDone && window.__museWebDone("
                                                            + JSONObject.quote(callbackId) + ",{\"ok\":false,\"replaced\":true})", null);
                                        }
                                        return;
                                    }
                                    startActivityForResult(i, REQ_WEB);
                                    try { overridePendingTransition(R.anim.ios_push_enter, R.anim.ios_push_exit); } catch (Throwable ignore) {}
                                }
                            });
                        }
                    });
                }
            });
        }

        /* 批二: JS 首帧已绘信号, 撤启动遮罩并记录页面版本 */
        @JavascriptInterface
        public void pageReady(final String jsVersion) {
            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "INFO", "page-ready",
                    jsVersion == null ? "" : jsVersion, 0, "首帧已绘", false);
            runOnUiThread(new Runnable() {
                @Override public void run() { dismissLaunchCover(); }
            });
        }
        /* 批二: JS 启动/解锁后认领杀进程恢复的选择器结果, 认领即清 */
        @JavascriptInterface
        public String claimPendingPicker() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.claimPendingPicker")) return "";
            try {
                String raw = MirrorNativeKit.storeGet(MainActivity.this, PENDING_PICKER_RES_KEY);
                if (raw == null || raw.length() == 0) return "";
                JSONObject o = new JSONObject(raw);
                if (System.currentTimeMillis() - o.optLong("at", 0L) > 30L * 60L * 1000L) {
                    MirrorNativeKit.storeDelSync(MainActivity.this, PENDING_PICKER_RES_KEY);
                    return "";
                }
                MirrorNativeKit.storeDelSync(MainActivity.this, PENDING_PICKER_RES_KEY);
                return o.toString();
            } catch (Exception e) { return ""; }
        }
        /** Peek (not consume) a stashed web-login result whose page
         *  callback was lost to process death / page rebuild. */
        @JavascriptInterface
        public String peekPendingWebLogin() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            try {
                String raw = MirrorNativeKit.storeGet(MainActivity.this, PENDING_WEB_RES_KEY);
                if (raw == null || raw.length() == 0) return "";
                JSONObject o = new JSONObject(raw);
                if (System.currentTimeMillis() - o.optLong("at", 0L) > 30L * 60L * 1000L) {
                    clearPendingWebStash();
                    return "";
                }
                return raw;
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void ackPendingWebLogin(final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.ackPendingWebLogin")) return;
            try {
                String raw = MirrorNativeKit.storeGet(MainActivity.this, PENDING_WEB_RES_KEY);
                if (raw != null && raw.length() > 0) {
                    JSONObject o = new JSONObject(raw);
                    if (callbackId != null && callbackId.length() > 0
                            && !callbackId.equals(o.optString("cb", ""))) return;
                }
            } catch (Exception ignored) {}
            clearPendingWebStash();
        }

        @JavascriptInterface
        public void clearSessionFor(final String url) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) return;
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                bumpOriginSessionGeneration(originOfUrl(url));
                clearCookiesForUrlStatic(url);
            }
        }

        @JavascriptInterface
        public boolean storePut(String key, String value) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.storePut(MainActivity.this, key, value);
        }

        @JavascriptInterface
        public boolean storePutSync(String key, String value) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.storePutSync(MainActivity.this, key, value);
        }

        @JavascriptInterface
        public String storeGet(String key) {
            // N-02: plaintext credential store is unreadable while locked.
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return null;
            return MirrorNativeKit.storeGet(MainActivity.this, key);
        }

        @JavascriptInterface
        public String storeGetBatch(String keysJson) {
            // N-02: same lock guard as storeGet.
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{}";
            return MirrorNativeKit.storeGetBatch(MainActivity.this, keysJson);
        }

        @JavascriptInterface
        public boolean storePutBatch(String mapJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.storePutBatch(MainActivity.this, mapJson);
        }

        @JavascriptInterface
        public boolean storeDel(String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.storeDel(MainActivity.this, key);
        }

        @JavascriptInterface
        public boolean vaultPut(String key, String value) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            if (key != null && value != null && VAULT_PW_KEY_RE.matcher(key).matches()) {
                return MirrorNativeKit.vaultWrite(MainActivity.this, key, value);
            }
            return false;
        }

        @JavascriptInterface
        public boolean vaultDel(String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            if (key != null && VAULT_PW_KEY_RE.matcher(key).matches()) {
                return vaultRemove(key);
            }
            return false;
        }

        @JavascriptInterface
        public boolean saveStationSensitiveHeaders(String stationId, String headersJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.saveStationSensitiveHeaders(MainActivity.this, stationId, headersJson);
        }

        @JavascriptInterface
        public String getStationSensitiveHeaders(String stationId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{}";
            return MirrorNativeKit.getStationSensitiveHeaders(MainActivity.this, stationId);
        }

        @JavascriptInterface
        public void deleteStationSensitiveHeaders(String stationId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            MirrorNativeKit.deleteStationSensitiveHeaders(MainActivity.this, stationId);
        }

        @JavascriptInterface
        public void setAppLockedRuntime(final boolean locked) {
            if (!locked && isBiometricReady() && !"off".equals(MirrorNativeKit.getLockMode(MainActivity.this))) {
                if (System.currentTimeMillis() - lastNativeBioAuthAt > 60000L) return;
            }
            MirrorNativeKit.setAppLockedRuntime(locked);
        }

        @JavascriptInterface
        public boolean isAppLockedRuntime() {
            return MirrorNativeKit.isAppLockedRuntime(MainActivity.this);
        }

        // ================= v4.0.63 Native Capabilities Bridge =================
        @JavascriptInterface
        public int getNativeApiLevel() {
            return 4201;
        }

        @JavascriptInterface
        public boolean isVaultSoftwareFallback() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.isVaultSoftwareFallback")) return false;
            return MirrorNativeKit.isVaultSoftwareFallback(MainActivity.this);
        }

        @JavascriptInterface
        public boolean hasOriginCookies(final String origin, final String acctKey) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.hasOriginCookies")) return false;
            try {
                String norm = originOfUrl(origin);
                if (norm.length() == 0) return false;
                if (MirrorNativeKit.isValidAcctKey(acctKey)) {
                    String h = getAcctCookieHeader(norm + "/", acctKey);
                    if (h != null && h.length() > 0) return true;
                }
                synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                    CookieManager cm = CookieManager.getInstance();
                    String[] ps = new String[]{"", "/api/user/auth/refresh", "/auth/status"};
                    for (String p : ps) {
                        String c = cm.getCookie(norm + p);
                        if (c != null && c.length() > 0) return true;
                    }
                }
            } catch (Exception ignored) {}
            return false;
        }

        @JavascriptInterface
        public String getDeviceDiagInfo() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getDeviceDiagInfo")) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return MirrorNativeKit.getDeviceDiagInfoJson(MainActivity.this);
        }

        @JavascriptInterface
        public float getSystemFontScale() {
            try {
                float fs = getResources().getConfiguration().fontScale;
                if (fs < 0.80f) fs = 0.80f;
                if (fs > 1.80f) fs = 1.80f;
                return fs;
            } catch (Exception ignored) {
                return 1.0f;
            }
        }

        @JavascriptInterface
        public String getThemeMode() {
            return MirrorNativeKit.getThemeMode(MainActivity.this);
        }

        @JavascriptInterface
        public boolean setThemeMode(final String mode) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.setThemeMode")) return false;
            boolean okTheme = MirrorNativeKit.setThemeMode(MainActivity.this, mode);
            if (!okTheme) return false;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    applyChrome(resolveEffectiveDark());
                }
            });
            return true;
        }

        @JavascriptInterface
        public void clearDnsCache() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.clearDnsCache")) return;
            dnsFailHosts.clear();
            resetRustHttpPoolAsync();
        }

        @JavascriptInterface
        public void haptic(final String kind) {
            MirrorNativeKit.haptic(MainActivity.this, kind);
        }

        @JavascriptInterface
        public boolean isHapticsEnabled() {
            return MirrorNativeKit.isHapticsEnabled(MainActivity.this);
        }

        @JavascriptInterface
        public boolean setHapticsEnabled(final boolean on) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.setHapticsEnabled")) return false;
            return MirrorNativeKit.setHapticsEnabled(MainActivity.this, on);
        }

        @JavascriptInterface
        /** J-35 receipt: confirmed=commit landed; failed=not applied. */
        public String setProxyMap(final String json) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            boolean ok = MirrorNativeKit.setProxyMapJson(MainActivity.this, json);
            if (ok) dnsFailHosts.clear();
            return ok ? "{\"ok\":true,\"state\":\"confirmed\"}"
                    : "{\"ok\":false,\"state\":\"failed\",\"error\":\"proxy_map_commit_failed\"}";
        }

        @JavascriptInterface
        public String getProxyMap() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{}";
            return MirrorNativeKit.getProxyMapJson(MainActivity.this);
        }

        @JavascriptInterface
        /** Q P0 disk readback: bypasses proxyMapCache/SP memory. */
        public String getProxyMapDisk() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\"}";
            return MirrorNativeKit.getProxyMapJsonFromDisk(MainActivity.this);
        }

        @JavascriptInterface
        public boolean acctLsSave(final String origin, final String acctKey, final String pairsJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.saveAcctLs(MainActivity.this, origin, acctKey, pairsJson);
        }

        @JavascriptInterface
        public String acctLsGet(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            return MirrorNativeKit.getAcctLs(MainActivity.this, origin, acctKey);
        }

        @JavascriptInterface
        public boolean acctLsClear(final String origin, final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.clearAcctLs(MainActivity.this, origin, acctKey);
        }

        @JavascriptInterface
        public void logDiag(final String cat, final String target, final int status, final String msg) {
            MirrorNativeKit.appendDiagLog(MainActivity.this, cat, target, status, msg);
        }

        @JavascriptInterface
        public void logDiagEx(final String lvl, final String cat, final String target, final int status, final String msg) {
            boolean sync = "CRASH".equalsIgnoreCase(lvl);
            MirrorNativeKit.appendDiagLogEx(MainActivity.this, lvl, cat, target, status, msg, sync);
        }

        @JavascriptInterface
        public String getDiagLogs() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return MirrorNativeKit.getDiagLogsJson(MainActivity.this);
        }

        @JavascriptInterface
        public void clearDiagLogs() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.clearDiagLogs")) return;
            MirrorNativeKit.clearDiagLogs(MainActivity.this);
        }

        @JavascriptInterface
        public String getLockMode() {
            return MirrorNativeKit.getLockMode(MainActivity.this);
        }

        /** J-07/W01: native clipboard bridge with receipt. JS tries this
         *  first (WebView navigator.clipboard is unreliable on file://). */
        @JavascriptInterface
        public String copyToClipboard(final String text) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.copyToClipboard"))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            if (text == null) return "{\"ok\":false,\"state\":\"failed\",\"error\":\"empty_text\"}";
            final java.util.concurrent.atomic.AtomicReference<String> result =
                    new java.util.concurrent.atomic.AtomicReference<String>(
                            "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"clipboard_timeout\"}");
            final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        android.content.ClipboardManager cm = (android.content.ClipboardManager)
                                getSystemService(Context.CLIPBOARD_SERVICE);
                        if (cm == null) {
                            result.set("{\"ok\":false,\"state\":\"failed\",\"error\":\"clipboard_unavailable\"}");
                        } else {
                            cm.setPrimaryClip(android.content.ClipData.newPlainText("mirror", text));
                            result.set("{\"ok\":true,\"state\":\"confirmed\"}");
                        }
                    } catch (Exception e) {
                        result.set("{\"ok\":false,\"state\":\"failed\",\"error\":\"clipboard_write_failed\"}");
                    } finally { latch.countDown(); }
                }
            });
            try { latch.await(3L, TimeUnit.SECONDS); } catch (Exception ignored) {}
            return result.get();
        }

        /** J-35: setWebUa true receipt (commit result). */
        @JavascriptInterface
        public String setWebUa(final String ua) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.setWebUa"))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            boolean ok = MirrorNativeKit.setWebUa(MainActivity.this, ua);
            if (ok) webUa = ua.trim();
            return ok ? "{\"ok\":true,\"state\":\"confirmed\"}"
                    : "{\"ok\":false,\"state\":\"failed\",\"error\":\"web_ua_commit_failed\"}";
        }

        // Keep KeyStore IPC and software-vault migration off the WebView bridge thread.
        @JavascriptInterface
        public void getVaultSecurityStateAsync(final String callbackId) {
            final String failure = "{\"ok\":false}";
            try {
                wsIoPool.execute(new Runnable() {
                    @Override public void run() {
                        String result = failure;
                        try {
                            if (MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getVaultSecurityStateAsync"))
                                result = MirrorNativeKit.getVaultSecurityStateJson(MainActivity.this);
                        } finally {
                            deliverHttpResult(callbackId, result);
                        }
                    }
                });
            } catch (RejectedExecutionException e) { deliverHttpResult(callbackId, failure); }
        }

        /** Compatibility for previously bundled pages. */
        @JavascriptInterface
        public String getVaultSecurityState() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getVaultSecurityState"))
                return "{\"ok\":false,\"error\":\"app_locked\"}";
            return MirrorNativeKit.getVaultSecurityStateJson(MainActivity.this);
        }

        @JavascriptInterface
        public boolean setLockMode(final String mode) {
            String prev = MirrorNativeKit.getLockMode(MainActivity.this);
            String target = ("sensitive".equals(mode) || "launch".equals(mode)) ? mode : "off";
            // J-04: ANY downgrade (launch->sensitive, launch->off,
            // sensitive->off) requires native auth within 60s. Previously
            // launch->sensitive was ungated and an insecure device bypassed
            // the gate entirely.
            int prevLvl = "launch".equals(prev) ? 2 : ("sensitive".equals(prev) ? 1 : 0);
            int tgtLvl = "launch".equals(target) ? 2 : ("sensitive".equals(target) ? 1 : 0);
            if (tgtLvl < prevLvl
                    && System.currentTimeMillis() - lastNativeBioAuthAt > 60000L) {
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "lock", "setLockMode", 0,
                        "锁降级被拒：60 秒内无原生认证 (" + prev + "->" + target + ")", false);
                return false;
            }
            boolean okLock = MirrorNativeKit.setLockMode(MainActivity.this, target);
            if (!okLock) return false;
            runOnUiThread(new Runnable() {
                @Override public void run() { applyFlagSecure(); }
            });
            return true;
        }

        @JavascriptInterface
        public boolean isBiometricReady() {
            try {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                return km != null && km.isDeviceSecure();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void requestBiometricAuth(final String title, final String subtitle, final String callbackId) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startBiometricPrompt(title, subtitle, callbackId);
                }
            });
        }

        @JavascriptInterface
        public boolean hasNotificationPermission() {
            return MirrorNativeKit.canPostNotifications(MainActivity.this);
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.requestNotificationPermission")) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    MirrorNativeKit.ensureNotificationChannels(MainActivity.this);
                    if (Build.VERSION.SDK_INT >= 33 && !MirrorNativeKit.canPostNotifications(MainActivity.this)) {
                        try {
                            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF_PERM);
                        } catch (Exception ignored) {}
                    }
                }
            });
        }

        @JavascriptInterface
        /** Misreport fix: JSON three-state receipt (confirmed / failed
         *  app_locked|meta_write_failed / unconfirmed timeout with
         *  versionBefore for JS readback), no longer boolean false. */
        public void syncNativeMetaAsync(final String bgMetaJson, final String widgetSnapJson, final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.syncNativeMetaAsync")) {
                deliverHttpResult(callbackId, "{\"state\":\"failed\",\"error\":\"app_locked\"}");
                return;
            }
            MirrorNativeKit.enqueueNativeMeta(MainActivity.this, bgMetaJson, widgetSnapJson,
                    new MirrorNativeKit.MetaCallback() {
                        @Override public void done(String receipt) { deliverHttpResult(callbackId, receipt); }
                    });
        }

        @JavascriptInterface
        public String syncNativeMeta(final String bgMetaJson, final String widgetSnapJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            return MirrorNativeKit.syncNativeMetaReceipt(MainActivity.this, bgMetaJson, widgetSnapJson);
        }

        @JavascriptInterface
        /** Readback for the unconfirmed case: current committed bg-meta
         *  version; JS compares against versionBefore to prove landing. */
        public String getNativeMetaSyncState() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            return MirrorNativeKit.getNativeMetaSyncStateJson(MainActivity.this);
        }

        @JavascriptInterface
        public boolean clearBgExpiredCooldown(final String acctKey) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.clearBgExpiredCooldown(MainActivity.this, acctKey);
        }

        @JavascriptInterface
        public boolean getExactAlarmStatus() {
            return MirrorNativeKit.canScheduleExactAlarmsCompat(MainActivity.this);
        }

        @JavascriptInterface
        public boolean requestExactAlarmPermission() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.requestExactAlarmPermission")) return false;
            if (Build.VERSION.SDK_INT < 31) return true;
            if (MirrorNativeKit.canScheduleExactAlarmsCompat(MainActivity.this)) return true;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        android.content.Intent it = new android.content.Intent(
                                android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                android.net.Uri.parse("package:" + getPackageName()));
                        startActivity(it);
                    } catch (Exception ignored) {
                        try {
                            startActivity(new android.content.Intent(
                                    android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                    android.net.Uri.parse("package:" + getPackageName())));
                        } catch (Exception ignored2) {}
                    }
                }
            });
            return false;
        }

        @JavascriptInterface
        public boolean setBgSchedule(final String cfgJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.saveBgScheduleConfig(MainActivity.this, cfgJson);
        }

        @JavascriptInterface
        public String getBgSchedule() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getBgSchedule")) return "{}";
            return MirrorNativeKit.getBgScheduleConfigJson(MainActivity.this);
        }

        @JavascriptInterface
        public boolean runBgCheckinNow() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return false;
            return MirrorNativeKit.enqueueImmediateBgJobStatus(
                    MainActivity.this, true, true, true, true) > 0;
        }

        @JavascriptInterface
        public String peekBgUpdates() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "[]";
            return MirrorNativeKit.peekBgUpdatesJson(MainActivity.this);
        }

        @JavascriptInterface
        public String peekBgUpdatesBatch(final int limit) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true,"
                        + "\"items\":[],\"remaining\":0,\"hasMore\":false}";
            return MirrorNativeKit.peekBgUpdatesBatchJson(MainActivity.this, limit);
        }

        @JavascriptInterface
        public void ackBgUpdates(final long maxAt) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.ackBgUpdates")) return;
            MirrorNativeKit.ackBgUpdates(MainActivity.this, maxAt);
        }

        @JavascriptInterface
        public void ackBgUpdatesSelective(final String ackKeysJson) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.ackBgUpdatesSelective")) return;
            MirrorNativeKit.ackBgUpdatesSelective(MainActivity.this, ackKeysJson);
        }

        @JavascriptInterface
        public String consumeBgUpdates() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "[]";
            return MirrorNativeKit.consumeBgUpdatesJson(MainActivity.this);
        }

        @JavascriptInterface
        public String consumePendingShortcut() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.consumePendingShortcut")) return "";
            String act = pendingShortcutAction.getAndSet(null);
            return act == null ? "" : act;
        }

        @JavascriptInterface
        public String consumePendingShareUrl() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.consumePendingShareUrl")) return "";
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            String u = pendingExternalShareUrl.getAndSet(null);
            return u == null ? "" : u;
        }

        @JavascriptInterface
        public void saveWebDavConfig(final String url, final String user, final String pass,
                                     final String remoteFile, final boolean autoDaily, final String encPass) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            MirrorNativeKit.saveWebDavConfig(MainActivity.this, url, user, pass, remoteFile, autoDaily, encPass, false);
        }

        @JavascriptInterface
        public void saveWebDavConfigEx(final String url, final String user, final String pass,
                                       final String remoteFile, final boolean autoDaily,
                                       final String encPass, final boolean clearEncPass) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            MirrorNativeKit.saveWebDavConfig(MainActivity.this, url, user, pass, remoteFile, autoDaily, encPass, clearEncPass);
        }

        @JavascriptInterface
        public String getWebDavConfig() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return MirrorNativeKit.getWebDavConfigJson(MainActivity.this);
        }

        @JavascriptInterface
        public void webdavTest(final String url, final String user, final String pass, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"message\":\"应用已锁定\"}");
                return;
            }
            final long enqAt = System.currentTimeMillis();
            executeCancellableNet(pool, "__museWebDavResult", callbackId, new Runnable() {
                @Override
                public void run() {
                    if (System.currentTimeMillis() - enqAt > 20000L) {
                        deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"message\":\"排队超时，未执行\"}");
                        return;
                    }
                    JSONObject r = MirrorNativeKit.webdavTest(MainActivity.this, url, user, pass);
                    deliverBackupResult("__museWebDavResult", callbackId, r.toString());
                }
            });
        }

        @JavascriptInterface
        public void webdavUpload(final String baseJson, final boolean includeVault,
                                 final String vaultKeysJson, final boolean includeCookies,
                                 final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true,\"message\":\"应用处于锁定状态\"}");
                return;
            }
            final long enqAt = System.currentTimeMillis();
            executeCancellableNet(pool, "__museWebDavResult", callbackId, new Runnable() {
                @Override
                public void run() {
                    /* 批二: 排队过期不执行, 防 JS 超时重试后迟到重复上传 */
                    if (System.currentTimeMillis() - enqAt > 20000L) {
                        deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"message\":\"排队超时，未执行上传\"}");
                        return;
                    }
                    try {
                        String encPass = vaultRead("sys:webdav_enc");
                        boolean hasSensInPayload = backupJsonHasSensitiveData(baseJson);
                        if ((includeVault || includeCookies || hasSensInPayload) && (encPass == null || encPass.length() == 0)) {
                            JSONObject err = new JSONObject();
                            err.put("ok", false);
                            err.put("message", "备份含密钥、敏感请求头、密码或 Cookie，必须先设置加密口令");
                            deliverBackupResult("__museWebDavResult", callbackId, err.toString());
                            return;
                        }
                        JSONObject root = enrichBackupJson(baseJson, includeVault, vaultKeysJson, includeCookies);
                        root.remove("_metaVaultCount");
                        root.remove("_metaCookieCount");
                        JSONObject r = MirrorNativeKit.webdavUpload(MainActivity.this, root.toString(2));
                        deliverBackupResult("__museWebDavResult", callbackId, r.toString());
                    } catch (Exception e) {
                        JSONObject err = new JSONObject();
                        try {
                            err.put("ok", false);
                            err.put("message", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
                        } catch (Exception ignored) {}
                        deliverBackupResult("__museWebDavResult", callbackId, err.toString());
                    }
                }
            });
        }

        @JavascriptInterface
        public void webdavDownload(final String overrideEncPass, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true,\"message\":\"应用处于锁定状态\"}");
                return;
            }
            final long enqAt = System.currentTimeMillis();
            executeCancellableNet(pool, "__museWebDavResult", callbackId, new Runnable() {
                @Override
                public void run() {
                    if (System.currentTimeMillis() - enqAt > 20000L) {
                        deliverBackupResult("__museWebDavResult", callbackId, "{\"ok\":false,\"message\":\"排队超时，未执行拉取\"}");
                        return;
                    }
                    JSONObject r = MirrorNativeKit.webdavDownload(MainActivity.this, overrideEncPass);
                    if (r != null && r.optBoolean("ok", false) && r.has("content")) {
                        try {
                            r.put("content", stageVaultFromBackupJson(r.optString("content", "")));
                        } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museWebDavResult", callbackId, r != null ? r.toString() : "{}");
                }
            });
        }

        @JavascriptInterface
        public void decryptBackupText(final String encryptedJson, final String password, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museBackupDecrypted", callbackId, "{\"ok\":false,\"error\":\"应用处于锁定状态\",\"locked\":true}");
                return;
            }
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    JSONObject res = new JSONObject();
                    try {
                        String plain = MirrorNativeKit.decryptWithPassword(encryptedJson, password);
                        if (plain != null && plain.getBytes("UTF-8").length > 12 * 1024 * 1024) {
                            res.put("ok", false);
                            res.put("error", "解密后的备份体积超过 12MB 上限，已拒绝导入");
                        } else {
                            res.put("ok", true);
                            res.put("content", stageVaultFromBackupJson(plain));
                        }
                    } catch (Exception e) {
                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "backup", "decrypt", 0,
                                "备份解密失败: " + MirrorNativeKit.formatThrowableBrief(e), false);
                        try {
                            res.put("ok", false);
                            res.put("error", "口令错误或文件已损坏");
                        } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museBackupDecrypted", callbackId, res.toString());
                }
            });
        }

        @JavascriptInterface
        public int applyStagedVault(final String stageId, final String remapJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return 0;
            if (stageId == null || stageId.length() == 0) return 0;
            JSONObject vaultObj = stagedVaultImports.remove(stageId);
            Long stagedAt = stagedVaultTimes.remove(stageId);
            if (vaultObj == null) return 0;
            // J-46: staged imports expire after 120s (same bound as cleanup).
            if (stagedAt == null || System.currentTimeMillis() - stagedAt.longValue() > 120000L) {
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "WARN", "backup", "staged-vault", 0,
                        "备份暂存已过期（>120s），已拒绝应用", false);
                return 0;
            }
            int restored = 0;
            try {
                JSONObject remap = (remapJson != null && remapJson.length() > 2) ? new JSONObject(remapJson) : new JSONObject();
                Iterator<String> it = remap.keys();
                while (it.hasNext()) {
                    String srcKey = it.next();
                    String dstKey = remap.optString(srcKey, "");
                    if (!VAULT_PW_KEY_RE.matcher(dstKey).matches()) continue;
                    JSONObject pwObj = vaultObj.optJSONObject(srcKey);
                    if (pwObj != null && pwObj.optString("u", "").length() > 0 && pwObj.optString("p", "").length() > 0) {
                        JSONObject clean = new JSONObject();
                        clean.put("u", pwObj.optString("u", ""));
                        clean.put("p", pwObj.optString("p", ""));
                        if (pwObj.has("origin")) clean.put("origin", pwObj.optString("origin", ""));
                        if (pwObj.has("host")) clean.put("host", pwObj.optString("host", ""));
                        vaultWrite(dstKey, clean.toString());
                        restored++;
                    }
                }
            } catch (Exception ignored) {}
            return restored;
        }

        @JavascriptInterface
        public void exportBackupFile(final String filename,
                                     final String baseJson,
                                     final boolean includeVault,
                                     final String vaultKeysJson,
                                     final boolean includeCookies,
                                     final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museBackupSaved", callbackId, "{\"ok\":false,\"error\":\"应用处于锁定状态\",\"locked\":true}");
                return;
            }
            exportBackupFileEx(filename, baseJson, includeVault, vaultKeysJson, includeCookies, "", callbackId);
        }

        @JavascriptInterface
        public void exportBackupFileEx(final String filename,
                                       final String baseJson,
                                       final boolean includeVault,
                                       final String vaultKeysJson,
                                       final boolean includeCookies,
                                       final String encryptPassword,
                                       final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museBackupSaved", callbackId, "{\"ok\":false,\"error\":\"应用处于锁定状态\",\"locked\":true}");
                return;
            }
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    JSONObject res = new JSONObject();
                    try {
                        boolean isEnc = encryptPassword != null && encryptPassword.length() > 0;
                        boolean hasSensInPayload = backupJsonHasSensitiveData(baseJson);
                        if ((includeVault || includeCookies || hasSensInPayload) && !isEnc) {
                            res.put("ok", false);
                            res.put("error", "导出含密钥、敏感请求头、密码或 Cookie 的备份必须设置加密口令");
                            deliverBackupResult("__museBackupSaved", callbackId, res.toString());
                            return;
                        }
                        String safeName = (filename == null || filename.trim().length() == 0)
                                ? ("jingzhan-backup-" + System.currentTimeMillis() + ".json")
                                : filename.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
                        if (!safeName.endsWith(".json")) safeName = safeName + ".json";
                        JSONObject enriched = enrichBackupJson(baseJson, includeVault, vaultKeysJson, includeCookies);
                        int vaultCount = enriched.optInt("_metaVaultCount", 0);
                        int cookieCount = enriched.optInt("_metaCookieCount", 0);
                        enriched.remove("_metaVaultCount");
                        enriched.remove("_metaCookieCount");
                        final String plainStr = enriched.toString(2);
                        final int plainBytes = plainStr.getBytes("UTF-8").length;
                        final int MAX_BACKUP_PLAIN_BYTES = 12 * 1024 * 1024;
                        final int MAX_BACKUP_ENC_BYTES = 17 * 1024 * 1024;
                        if (plainBytes > MAX_BACKUP_PLAIN_BYTES) {
                            res.put("ok", false);
                            res.put("error", String.format(java.util.Locale.US,
                                    "备份体积 %.2fMB 超过 12MB 导入上限（无法被本版本恢复），已取消导出",
                                    plainBytes / (1024.0 * 1024.0)));
                            deliverBackupResult("__museBackupSaved", callbackId, res.toString());
                            return;
                        }
                        final String outStr = isEnc
                                ? MirrorNativeKit.encryptWithPassword(plainStr, encryptPassword)
                                : plainStr;
                        final byte[] bytes = outStr.getBytes("UTF-8");
                        if (bytes.length > (isEnc ? MAX_BACKUP_ENC_BYTES : MAX_BACKUP_PLAIN_BYTES)) {
                            res.put("ok", false);
                            res.put("error", "加密后备份体积超过安全上限，已取消导出");
                            deliverBackupResult("__museBackupSaved", callbackId, res.toString());
                            return;
                        }
                        String savedPath = null;
                        String actualName = safeName;
                        if (Build.VERSION.SDK_INT >= 29) {
                            ContentValues cv = new ContentValues();
                            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                            cv.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                            cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
                            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                            if (uri != null) {
                                try {
                                    OutputStream os = getContentResolver().openOutputStream(uri);
                                    if (os == null) throw new Exception("无法打开下载目录输出流");
                                    try {
                                        os.write(bytes);
                                        os.flush();
                                    } finally {
                                        os.close();
                                    }
                                } catch (Exception writeEx) {
                                    try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                                    throw writeEx;
                                }
                                WorkspaceKit.publishPendingDownload(MainActivity.this, uri);
                                actualName = WorkspaceKit.actualDisplayName(MainActivity.this, uri, safeName);
                                savedPath = "Download/" + actualName;
                            }
                        } else {
                            try {
                                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                                if (dir != null && (dir.exists() || dir.mkdirs())) {
                                    File outF = WorkspaceKit.createUniqueFile(dir, safeName);
                                    try {
                                        FileOutputStream fos = new FileOutputStream(outF);
                                        try {
                                            fos.write(bytes);
                                            fos.flush();
                                        } finally {
                                            fos.close();
                                        }
                                    } catch (Exception writeEx) {
                                        try { outF.delete(); } catch (Exception ignored) {}
                                        throw writeEx;
                                    }
                                    actualName = outF.getName();
                                    savedPath = outF.getAbsolutePath();
                                }
                            } catch (Exception ignored) {}
                            if (savedPath == null) {
                                final String fName = safeName;
                                final int fVc = vaultCount;
                                final int fCc = cookieCount;
                                final boolean fEnc = isEnc;
                                runOnUiThread(new Runnable() {
                                    @Override
                                    public void run() {
                                        if (pendingCreateBackupCb != null && !pendingCreateBackupCb.equals(callbackId)) {
                                            deliverBackupResult("__museBackupSaved", pendingCreateBackupCb,
                                                    "{\"ok\":false,\"error\":\"已被新保存请求取代\"}");
                                        }
                                        pendingCreateBackupCb = callbackId;
                                        pendingCreateBackupContent = outStr;
                                        pendingCreateBackupName = fName;
                                        pendingCreateVaultCount = fVc;
                                        pendingCreateCookieCount = fCc;
                                        pendingCreateEncrypted = fEnc;
                                        try {
                                            deliverBackupResult("__museBackupSaved", callbackId, "{\"pending\":true,\"picker\":true}");
                                            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                                            intent.addCategory(Intent.CATEGORY_OPENABLE);
                                            intent.setType("application/json");
                                            intent.putExtra(Intent.EXTRA_TITLE, fName);
                                            persistPendingPicker(REQ_CREATE_BACKUP); startActivityForResult(intent, REQ_CREATE_BACKUP);
                                        } catch (Exception eSaf) {
                                            pendingCreateBackupCb = null;
                                            pendingCreateBackupContent = null;
                                            deliverBackupResult("__museBackupSaved", callbackId,
                                                    "{\"ok\":false,\"error\":\"无法打开保存对话框\"}");
                                        }
                                    }
                                });
                                return;
                            }
                        }
                        if (savedPath != null) {
                            res.put("ok", true);
                            res.put("filename", actualName);
                            res.put("path", savedPath);
                            res.put("encrypted", isEnc);
                            res.put("vaultCount", vaultCount);
                            res.put("cookieCount", cookieCount);
                        } else {
                            MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "backup", safeName, 0, "写入下载目录返回空路径", false);
                            res.put("ok", false);
                            res.put("error", "写入下载目录失败");
                        }
                    } catch (Exception e) {
                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "backup", "export", 0,
                                MirrorNativeKit.formatThrowableBrief(e), false);
                        try {
                            res.put("ok", false);
                            res.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
                        } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museBackupSaved", callbackId, res.toString());
                }
            });
        }

        @JavascriptInterface
        public void pickBackupFile(final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museBackupPicked", callbackId, "{\"ok\":false,\"cancelled\":true,\"error\":\"app_locked\"}");
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (pendingPickBackupCb != null && !pendingPickBackupCb.equals(callbackId)) {
                        deliverBackupResult("__museBackupPicked", pendingPickBackupCb, "{\"ok\":false,\"cancelled\":true}");
                    }
                    pendingPickBackupCb = callbackId;
                    try {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("*/*");
                        intent.putExtra(Intent.EXTRA_MIME_TYPES,
                                new String[]{"application/json", "text/plain", "application/octet-stream"});
                        persistPendingPicker(REQ_PICK_BACKUP); startActivityForResult(intent, REQ_PICK_BACKUP);
                    } catch (Exception e) {
                        pendingPickBackupCb = null;
                        MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "backup", "pick", 0,
                                MirrorNativeKit.formatThrowableBrief(e), false);
                        deliverBackupResult("__museBackupPicked", callbackId,
                                "{\"ok\":false,\"error\":\"无法打开系统文件选择器\"}");
                    }
                }
            });
        }

        @JavascriptInterface
        public void importSensitiveCookies(final String cookiesJson) {
            if (cookiesJson == null || cookiesJson.length() <= 2) return;
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                try {
                    JSONObject wrap = new JSONObject(cookiesJson);
                    java.util.HashSet<String> allowedOrgs = new java.util.HashSet<String>();
                    JSONArray allowArr = wrap.optJSONArray("allowedOrigins");
                    if (allowArr != null) {
                        for (int ai = 0; ai < allowArr.length(); ai++) {
                            String ao = originOfUrl(allowArr.optString(ai, ""));
                            if (ao.length() > 0 && !WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(ao))) {
                                allowedOrgs.add(ao);
                            }
                        }
                    }
                    if (allowedOrgs.isEmpty()) return;
                    JSONObject acctObj = wrap.optJSONObject("acct");
                    if (acctObj != null) {
                        SharedPreferences sp = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                        SharedPreferences.Editor ed = sp.edit();
                        Iterator<String> it = acctObj.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            String v = acctObj.optString(k, "");
                            // OAuth snapshots are never imported from a backup
                            // either (mirrors the export exclusion above).
                            if (k != null && k.startsWith("ck|") && !k.contains("|__oauth") && v.length() > 2) {
                                String rest = k.substring(3);
                                int bar = rest.indexOf('|');
                                if (bar <= 0) continue;
                                String ckOrg = originOfUrl(rest.substring(0, bar));
                                String impAcctKey = rest.substring(bar + 1);
                                if (ckOrg.length() == 0 || !allowedOrgs.contains(ckOrg)
                                        || !MirrorNativeKit.isValidAcctKey(impAcctKey)) continue;
                                try {
                                    JSONObject valid = new JSONObject(v);
                                    ed.putString("ck|" + ckOrg + "|" + impAcctKey, MirrorNativeKit.encryptPrefValue(MainActivity.this, valid.toString()));
                                    JSONObject acctAttrs = wrap.optJSONObject("acctAttrs");
                                    JSONObject aValid = new JSONObject();
                                    if (acctAttrs != null) {
                                        String aJson = acctAttrs.optString(k, "");
                                        if (aJson.length() > 2) aValid = new JSONObject(aJson);
                                    }
                                    // 导入 cookie session 型：缺属性标 session，
                                    // 不再按未知属性恢复成 30 天持久型。
                                    ResidualFixLogic.fillImportCookieAttrs(valid, aValid);
                                    if (aValid.length() > 0) {
                                        ed.putString("cka|" + ckOrg + "|" + impAcctKey,
                                                MirrorNativeKit.encryptPrefValue(MainActivity.this, aValid.toString()));
                                    }
                                } catch (Exception ignored) {}
                            }
                        }
                        ed.commit();
                    }
                    JSONObject liveObj = wrap.optJSONObject("live");
                    if (liveObj != null) {
                        CookieManager cm = CookieManager.getInstance();
                        Iterator<String> it2 = liveObj.keys();
                        while (it2.hasNext()) {
                            String org = it2.next();
                            String ckStr = liveObj.optString(org, "");
                            if (!MirrorNativeKit.isHttpOrHttpsUrl(org) || ckStr.length() == 0) continue;
                            String normOrg = originOfUrl(org);
                            if (normOrg.length() == 0 || !allowedOrgs.contains(normOrg)) continue;
                            boolean isHttps = normOrg.startsWith("https://");
                            JSONObject liveAttrsWrap = wrap.optJSONObject("liveAttrs");
                            JSONObject liveAttrs = liveAttrsWrap == null ? null
                                    : liveAttrsWrap.optJSONObject(org);
                            if (liveAttrs == null && liveAttrsWrap != null) {
                                liveAttrs = liveAttrsWrap.optJSONObject(normOrg);
                            }
                            String[] parts = ckStr.split(";");
                            for (String p : parts) {
                                int eq = p.indexOf('=');
                                if (eq <= 0) continue;
                                String name = p.substring(0, eq).trim();
                                String val = p.substring(eq + 1).trim();
                                if (name.length() > 0 && !name.contains("\r") && !name.contains("\n") && !val.contains("\r") && !val.contains("\n")) {
                                    // 导入 live cookie 缺属性按 session 型
                                    // 恢复（有界 Max-Age），不给未知 30 天。
                                    JSONObject at = liveAttrs == null ? null : liveAttrs.optJSONObject(name);
                                    if (at == null) {
                                        JSONObject oneCk = new JSONObject();
                                        oneCk.put(name, val);
                                        JSONObject oneAt = new JSONObject();
                                        ResidualFixLogic.fillImportCookieAttrs(oneCk, oneAt);
                                        at = oneAt.optJSONObject(name);
                                    }
                                    String ra = cookieRestoreAttrs(at, "/", isHttps);
                                    if (ra == null) continue;
                                    cm.setCookie(normOrg, name + "=" + val + ra);
                                }
                            }
                            bumpOriginSessionGeneration(normOrg);
                        }
                        cm.flush();
                    }
                } catch (Exception e) {
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "backup", "importCookies", 0,
                            MirrorNativeKit.formatThrowableBrief(e), false);
                }
            }
        }

        // ================= v4.0.14 In-App APK Downloader & Installer =================
        @JavascriptInterface
        public boolean canInstallPackages() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.canInstallPackages")) return false;
            if (Build.VERSION.SDK_INT >= 26) {
                try {
                    return getPackageManager().canRequestPackageInstalls();
                } catch (Exception ignored) {
                    return false;
                }
            }
            return true;
        }

        @JavascriptInterface
        public String getDownloadedApkInfo() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.getDownloadedApkInfo")) return "{\"exists\":false,\"valid\":false,\"error\":\"app_locked\"}";
            JSONObject info = inspectDownloadedApkJson();
            return info.toString();
        }

        @JavascriptInterface
        public void cancelApkDownload() {
            cancelApkDownloadInternal();
        }

        @JavascriptInterface
        public void installDownloadedApk(final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                JSONObject err = new JSONObject();
                try { err.put("phase", "error"); err.put("error", "应用处于锁定状态，已拒绝更新安装"); } catch (Exception ignored) {}
                deliverUpdateProgress(callbackId != null ? callbackId : "inst", err);
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launchVerifiedApkInstaller(callbackId != null ? callbackId : "inst", -1);
                }
            });
        }

        @JavascriptInterface
        public void downloadAndInstallApk(final String url, final String expectedSha256, final String callbackId) {
            final String cb = (callbackId != null && callbackId.length() > 0) ? callbackId : "upd";
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                JSONObject err = new JSONObject();
                try { err.put("phase", "error"); err.put("error", "应用处于锁定状态，已拒绝更新安装"); } catch (Exception ignored) {}
                deliverUpdateProgress(cb, err);
                return;
            }
            if (!isSafeApkDownloadUrl(url)) {
                JSONObject err = new JSONObject();
                try {
                    err.put("phase", "error");
                    err.put("error", "仅允许通过 HTTPS 安全链接下载安装包");
                } catch (Exception ignored) {}
                deliverUpdateProgress(cb, err);
                return;
            }
            cancelApkDownloadInternal();
            final int mySeq = apkDlSeq.incrementAndGet();
            apkDlCancelled.set(false);
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    runApkDownloadAndInstall(url.trim(), expectedSha256 == null ? "" : expectedSha256.trim(), cb, mySeq);
                }
            });
        }

        // ================= v4.0.32 Codex Workstation, External Browser, Web Search, Image Search & Built-in Runtime =================
        @JavascriptInterface
        public void openExternalBrowser(final String url) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) return;
            runOnUiThread(new Runnable() { @Override public void run() { openUrlInSystemBrowser(url.trim()); } });
        }
        @JavascriptInterface
        public void setScreenOrientation(final String mode) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.setScreenOrientation")) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        if ("landscape".equals(mode)) setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                        else if ("portrait".equals(mode)) setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                        else setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                    } catch (Exception ignored) {}
                }
            });
        }
        @JavascriptInterface
        public String saveSearchApiKey(final String key) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            boolean ok = WorkspaceKit.saveSearchApiKey(MainActivity.this, key);
            return ok ? "{\"ok\":true,\"state\":\"confirmed\"}" : "{\"ok\":false,\"state\":\"failed\",\"error\":\"vault_write_failed\"}";
        }
        @JavascriptInterface
        public boolean hasSearchApiKey() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.hasSearchApiKey")) return false; return WorkspaceKit.hasSearchApiKey(MainActivity.this); }
        @JavascriptInterface
        public void netWebSearch(final String query, final int maxResults, final String callbackId) {
            netWebSearchEx(query, maxResults, "auto", "any", callbackId);
        }
        @JavascriptInterface
        public void netWebSearchEx(final String query, final int maxResults, final String langHint, final String freshness, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            /* 批二: 入口即定总 deadline(110s < JS guard 125s); 排队过期
               不执行, 引擎链 70s + WebView 兜底吃剩余, 部分结果如实降级 */
            final long searchDeadlineAt = System.currentTimeMillis() + 110000L;
            executeCancellableNet(wsIoPool, "__museWsResult", callbackId, new Runnable() {
                @Override public void run() {
                    if (System.currentTimeMillis() > searchDeadlineAt - 5000L) {
                        deliverBackupResult("__museWsResult", callbackId,
                                "{\"ok\":false,\"degraded\":true,\"searchFailed\":true,\"error\":\"搜索排队超时，未执行检索\",\"sourceNote\":\"搜索排队超时，未执行检索，不能据此判断网上没有相关信息\"}");
                        return;
                    }
                    long engineDeadline = Math.min(searchDeadlineAt - 25000L,
                            System.currentTimeMillis() + WorkspaceKit.SEARCH_BUDGET_MS);
                    JSONObject res = WorkspaceKit.webSearch(MainActivity.this, query, maxResults, webUa, langHint, freshness, engineDeadline, callbackId);
                    // P1 首引擎弱结果截断：原生链只出弱结果（少/低分）时也要
                    // 走 WebView 补充并合并去重，不再 1 条弱结果就收工；
                    // 空画像类确定性拒绝（searchFailed=false 且无结果）不浪费 WebView。
                    boolean resOk = res != null && res.optBoolean("ok", false);
                    boolean resWeak = resOk && (res.optBoolean("weak", false)
                            || "wikipedia".equals(res.optString("engine", "")));
                    boolean deterministicEmpty = res != null && !resOk
                            && res.optString("error", "").contains("缺少可核对的实体词");
                    if (((!resOk && !deterministicEmpty) || resWeak)
                            && !WorkspaceKit.isSearchCancelled(callbackId)
                            && System.currentTimeMillis() < searchDeadlineAt - 8000L) {
                        JSONObject wvRes = runWebViewSearchFallbackSync(query, maxResults, langHint, freshness, searchDeadlineAt);
                        if (wvRes != null && wvRes.optBoolean("ok", false)) {
                            res = resOk ? mergeSearchResults(res, wvRes, maxResults) : wvRes;
                        }
                    }
                    deliverBackupResult("__museWsResult", callbackId, res != null ? res.toString() : "{\"ok\":false,\"error\":\"搜索失败\"}");
                }
            });
        }
        @JavascriptInterface
        public void wsCancel(final String callbackId) {
            WorkspaceKit.cancelSearch(callbackId);
        }
        @JavascriptInterface
        public void netFetchPage(final String url, final int maxChars, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            executeCancellableNet(wsIoPool, "__museWsResult", callbackId, new Runnable() {
                @Override public void run() {
                    JSONObject res = WorkspaceKit.fetchWebPage(MainActivity.this, url, maxChars, webUa);
                    boolean needBrowserRender = (res == null || !res.optBoolean("ok", false)
                            || res.optString("text", "").trim().length() < 240);
                    if (needBrowserRender && MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                        JSONObject wvPage = runWebViewFetchPageFallbackSync(url, maxChars);
                        if (wvPage != null && wvPage.optBoolean("ok", false)
                                && wvPage.optString("text", "").trim().length() > (res != null ? res.optString("text", "").trim().length() : 0)) {
                            res = wvPage;
                        }
                    }
                    deliverBackupResult("__museWsResult", callbackId, res != null ? res.toString() : "{\"ok\":false,\"error\":\"读取失败\"}");
                }
            });
        }
        @JavascriptInterface
        public void netImageSearch(final String query, final int count, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            executeCancellableNet(pool, "__museWsResult", callbackId, new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.searchImages(MainActivity.this, query, count, webUa).toString());
                }
            });
        }
        @JavascriptInterface
        public void httpStreamStart(final String url, final String method, final String headersJson,
                                    final String body, final int timeoutMs, final String streamId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                try {
                    JSONObject err = new JSONObject();
                    err.put("type", "error"); err.put("status", -1); err.put("error", "应用已锁定");
                    deliverStreamEvent("__museStreamEvent", streamId, err);
                } catch (Exception ignored) {}
                return;
            }
            WorkspaceKit.startHttpStream(MainActivity.this, url, method, headersJson, body,
                    timeoutMs, webUa, streamId, new WorkspaceKit.StreamEventSink() {
                        @Override public void emit(String sid, JSONObject payload) { deliverStreamEvent("__museStreamEvent", sid, payload); }
                    });
        }
        @JavascriptInterface
        public void httpStreamCancel(final String streamId) { WorkspaceKit.cancelHttpStream(streamId); }
        @JavascriptInterface
        /** J-35 three-state: confirmed / failed / unconfirmed (escalation
         *  pending biometric; JS must re-read state, not assume enabled). */
        public String setShellPolicy(final boolean enable, final boolean allowRoot) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            boolean currentlyEnabled = MirrorNativeKit.isShellEnabled(MainActivity.this);
            boolean currentlyRoot = MirrorNativeKit.isShellRootEnabled(MainActivity.this);
            boolean escalation = enable && (!currentlyEnabled || (allowRoot && !currentlyRoot));
            if (!escalation) {
                // Disable / downgrade / idempotent startup sync: no prompt.
                if (!enable && "shell".equals(pendingSensitivePolicyKind)) {
                    pendingSensitivePolicyAction = null;
                    pendingSensitivePolicyKind = null;
                }
                boolean okShell = MirrorNativeKit.setShellPolicy(MainActivity.this, enable, allowRoot);
                return okShell ? "{\"ok\":true,\"state\":\"confirmed\"}"
                        : "{\"ok\":false,\"state\":\"failed\",\"error\":\"shell_policy_commit_failed\"}";
            }
            requestSensitivePolicyEnable("shell", allowRoot ? "Shell（Root）" : "Shell",
                    new Runnable() {
                        @Override public void run() {
                            MirrorNativeKit.setShellPolicy(MainActivity.this, true, allowRoot);
                        }
                    });
            return "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"biometric_pending\"}";
        }
        @JavascriptInterface
        public void shellRun(final String command, final String wsId, final boolean useRoot, final int timeoutMs, final String streamId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                try {
                    JSONObject err = new JSONObject();
                    err.put("type", "error"); err.put("status", -1); err.put("error", "安全拦截：应用已锁定，禁止执行 Shell 命令");
                    deliverStreamEvent("__museShellEvent", streamId, err);
                } catch (Exception ignored) {}
                return;
            }
            WorkspaceKit.runShell(MainActivity.this, command, wsId, useRoot, timeoutMs, streamId, new WorkspaceKit.StreamEventSink() {
                @Override public void emit(String sid, JSONObject payload) { deliverStreamEvent("__museShellEvent", sid, payload); }
            });
        }
        @JavascriptInterface
        public void shellCancel(final String streamId) { WorkspaceKit.cancelShell(streamId); }
        @JavascriptInterface
        public void openNativePreview(final String title, final String htmlStr) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.openNativePreview")) return;
            runOnUiThread(new Runnable() { @Override public void run() { openIsolatedNativePreview(title, htmlStr); } });
        }
        @JavascriptInterface
        public void closeNativePreview() {
            runOnUiThread(new Runnable() { @Override public void run() { closeIsolatedNativePreview(); } });
        }
        @JavascriptInterface
        public void sandboxRunJs(final String runId, final String code, final String entryPath, final String filesJson, final String argsJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            runOnUiThread(new Runnable() { @Override public void run() { startIsolatedJsSandbox(runId, code, entryPath, filesJson, argsJson); } });
        }
        @JavascriptInterface
        public void sandboxRunPy(final String runId, final String code, final String entryPath, final String filesJson, final String argsJson) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            runOnUiThread(new Runnable() { @Override public void run() { startIsolatedPySandbox(runId, code, entryPath, filesJson, argsJson); } });
        }
        @JavascriptInterface
        public void sandboxCancelRun(final String runId) {
            runOnUiThread(new Runnable() { @Override public void run() { cancelIsolatedSandboxRun(runId); } });
        }
        @JavascriptInterface
        public String wsList() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "[]";
            return WorkspaceKit.listWorkspacesJson(MainActivity.this);
        }
        @JavascriptInterface
        public String wsEnsureDefault() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return WorkspaceKit.ensureDefaultWorkstation(MainActivity.this).toString();
        }
        @JavascriptInterface
        public String wsCreate(final String name) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return WorkspaceKit.createPrivateWorkspace(MainActivity.this, name).toString();
        }
        @JavascriptInterface
        public String wsDelete(final String wsId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            WorkspaceKit.markWorkspaceDeletedTombstone(wsId);
            WorkspaceKit.cancelPendingWorkspaceArchive(wsId);
            return WorkspaceKit.deleteWorkspace(MainActivity.this, wsId).toString();
        }
        @JavascriptInterface
        public String wsRename(final String wsId, final String newName) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return WorkspaceKit.renameWorkspace(MainActivity.this, wsId, newName).toString();
        }
        @JavascriptInterface
        /** 入队即回（同工作区 pending 最新覆盖，单写线程串行落盘）；
         *  JS 轮询 wsArchiveStatus 确认 landed，不再同步等 5 秒把
         *  队列等待误判成保存失败。exportedAt 以字符串传防 JS 数值
         *  精度/桥类型问题。 */
        public String wsSaveArchiveAsync(final String wsId, final String jsonStr, final String exportedAtStr) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            long exportedAt = 0L;
            try { exportedAt = Long.parseLong(exportedAtStr == null ? "0" : exportedAtStr.trim()); }
            catch (Exception ignored) {}
            return WorkspaceKit.enqueueWorkspaceArchive(MainActivity.this, wsId, jsonStr, exportedAt).toString();
        }
        @JavascriptInterface
        /** 轻量落盘状态：landed/pending/writing/lastError，不解密整份归档。 */
        public String wsArchiveStatus(final String wsId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return WorkspaceKit.workspaceArchiveStatusJson(MainActivity.this, wsId).toString();
        }
        @JavascriptInterface
        /** J-35 three-state 兼容旧调用：入合并队列后等落盘至多 5 秒；
         *  超时回 unconfirmed（写入继续，JS 回读/状态核对），真失败
         *  回原生错误码，不再一律 archive_write_failed。 */
        public String wsSaveArchive(final String wsId, final String jsonStr) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            long exportedAt = 0L;
            try {
                org.json.JSONObject probe = new org.json.JSONObject(jsonStr == null ? "{}" : jsonStr);
                exportedAt = probe.optLong("exportedAt", 0L);
            } catch (Exception ignored) {}
            org.json.JSONObject receipt = WorkspaceKit.enqueueWorkspaceArchive(
                    MainActivity.this, wsId, jsonStr, exportedAt);
            if ("confirmed".equals(receipt.optString("state", "")))
                return "{\"ok\":true,\"state\":\"confirmed\"}";
            if ("failed".equals(receipt.optString("state", ""))) return receipt.toString();
            long deadline = System.currentTimeMillis() + 5000L;
            for (;;) {
                org.json.JSONObject st = WorkspaceKit.workspaceArchiveStatusJson(MainActivity.this, wsId);
                if (exportedAt > 0 && st.optLong("landedExportedAt", 0L) >= exportedAt)
                    return "{\"ok\":true,\"state\":\"confirmed\"}";
                String lastError = st.optString("lastError", "");
                if (lastError.length() > 0 && st.optLong("pendingExportedAt", 0L) < exportedAt) {
                    org.json.JSONObject fail = new org.json.JSONObject();
                    try {
                        fail.put("ok", false); fail.put("state", "failed"); fail.put("error", lastError);
                    } catch (Exception ignored) {}
                    return fail.toString();
                }
                if (System.currentTimeMillis() >= deadline)
                    return "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"archive_write_timeout\"}";
                try { Thread.sleep(50L); } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"archive_write_timeout\"}";
                }
            }
        }
        @JavascriptInterface
        public String wsLoadArchive(final String wsId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
            return WorkspaceKit.loadWorkspaceArchiveData(MainActivity.this, wsId);
        }
        @JavascriptInterface
        public void wsExportArchive(final String filename, final String archiveJson, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    wsIoPool.execute(new Runnable() {
                        @Override public void run() {
                            deliverBackupResult("__museWsResult", callbackId,
                                    WorkspaceKit.exportWorkspaceArchiveToDownloads(MainActivity.this, filename, archiveJson).toString());
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void wsPickArchive(final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingPickWsArchiveCb != null && !pendingPickWsArchiveCb.equals(callbackId)) {
                        deliverBackupResult("__museWsResult", pendingPickWsArchiveCb, "{\"ok\":false,\"cancelled\":true}");
                    }
                    pendingPickWsArchiveCb = callbackId;
                    try {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("*/*");
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain", "application/octet-stream"});
                        persistPendingPicker(REQ_PICK_WS_ARCHIVE); startActivityForResult(intent, REQ_PICK_WS_ARCHIVE);
                    } catch (Exception e) {
                        pendingPickWsArchiveCb = null;
                        deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开系统文件选择器\"}");
                    }
                }
            });
        }
        @JavascriptInterface
        public void wsPickSafDir(final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingPickWsDirCb != null && !pendingPickWsDirCb.equals(callbackId)) deliverBackupResult("__museWsResult", pendingPickWsDirCb, "{\"ok\":false,\"cancelled\":true}");
                    pendingPickWsDirCb = callbackId;
                    try {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                        persistPendingPicker(REQ_PICK_WS_DIR); startActivityForResult(intent, REQ_PICK_WS_DIR);
                    } catch (Exception e) { pendingPickWsDirCb = null; deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开系统文件夹选择器\"}"); }
                }
            });
        }
        @JavascriptInterface
        public void wsImportZip(final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingPickWsZipCb != null && !pendingPickWsZipCb.equals(callbackId)) deliverBackupResult("__museWsResult", pendingPickWsZipCb, "{\"ok\":false,\"cancelled\":true}");
                    pendingPickWsZipCb = callbackId;
                    try {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("*/*");
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"});
                        persistPendingPicker(REQ_PICK_WS_ZIP); startActivityForResult(intent, REQ_PICK_WS_ZIP);
                    } catch (Exception e) { pendingPickWsZipCb = null; deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开 ZIP 选择器\"}"); }
                }
            });
        }
        @JavascriptInterface
        public void wsPickAttachFiles(final String callbackId) {
            wsPickAttachFilesEx("", callbackId);
        }
        @JavascriptInterface
        public void wsPickAttachFilesEx(final String wsId, final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.wsPickAttachFilesEx")) { deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}"); return; }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingPickChatFilesCb != null && !pendingPickChatFilesCb.equals(callbackId)) deliverBackupResult("__museWsResult", pendingPickChatFilesCb, "{\"ok\":false,\"cancelled\":true}");
                    pendingPickChatFilesCb = callbackId;
                    pendingPickChatFilesWsId = wsId;
                    try {
                        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("*/*");
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        persistPendingPicker(REQ_PICK_CHAT_FILES); startActivityForResult(intent, REQ_PICK_CHAT_FILES);
                    } catch (Exception e) { pendingPickChatFilesCb = null; pendingPickChatFilesWsId = null; deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开系统文件选择器\"}"); }
                }
            });
        }
        @JavascriptInterface
        public void wsExportZip(final String wsId, final String filename, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() {
                @Override public void run() {
                    String safeName = (filename == null || filename.trim().length() == 0) ? ("jingzhan-workspace-" + System.currentTimeMillis() + ".zip") : filename.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
                    if (!safeName.toLowerCase(Locale.US).endsWith(".zip")) safeName = safeName + ".zip";
                    JSONObject res = new JSONObject();
                    try {
                        if (Build.VERSION.SDK_INT >= 29) {
                            ContentValues cv = new ContentValues();
                            cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                            cv.put(MediaStore.MediaColumns.MIME_TYPE, "application/zip");
                            cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                            cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
                            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                            if (uri == null) throw new Exception("无法在下载目录创建 ZIP 文件");
                            try {
                                OutputStream os = getContentResolver().openOutputStream(uri);
                                if (os == null) throw new Exception("无法打开输出流");
                                try {
                                    WorkspaceKit.exportWorkspaceToZipStream(MainActivity.this, wsId, os);
                                    os.flush();
                                } finally {
                                    os.close();
                                }
                            } catch (Exception ex) {
                                try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                                throw ex;
                            }
                            WorkspaceKit.publishPendingDownload(MainActivity.this, uri);
                            String actualZipName = WorkspaceKit.actualDisplayName(MainActivity.this, uri, safeName);
                            res.put("ok", true); res.put("filename", actualZipName); res.put("path", "Download/" + actualZipName);
                            deliverBackupResult("__museWsResult", callbackId, res.toString());
                            return;
                        }
                        final String fName = safeName;
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                if (pendingExportWsZipCb != null && !pendingExportWsZipCb.equals(callbackId)) {
                                    deliverBackupResult("__museWsResult", pendingExportWsZipCb, "{\"ok\":false,\"cancelled\":true}");
                                }
                                pendingExportWsZipCb = callbackId; pendingExportWsId = wsId; pendingExportWsName = fName;
                                try {
                                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                                    intent.setType("application/zip");
                                    intent.putExtra(Intent.EXTRA_TITLE, fName);
                                    persistPendingPicker(REQ_EXPORT_WS_ZIP); startActivityForResult(intent, REQ_EXPORT_WS_ZIP);
                                } catch (Exception e) { pendingExportWsZipCb = null; deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开保存对话框\"}"); }
                            }
                        });
                    } catch (Exception e) {
                        try { res.put("ok", false); res.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
                        deliverBackupResult("__museWsResult", callbackId, res.toString());
                    }
                }
            });
        }
        private boolean rejectIfLockedWs(String cbName, String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult(cbName, callbackId, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}");
                return true;
            }
            return false;
        }
        @JavascriptInterface
        public void wsListFiles(final String wsId, final String subPath, final int maxEntries, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.listFiles(MainActivity.this, wsId, subPath, maxEntries).toString()); } });
        }
        @JavascriptInterface
        public void wsGlobFiles(final String wsId, final String pattern, final int maxEntries, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.globFiles(MainActivity.this, wsId, pattern, maxEntries).toString()); } });
        }
        @JavascriptInterface
        public void wsSearchText(final String wsId, final String query, final boolean isRegex, final int maxHits, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.searchText(MainActivity.this, wsId, query, isRegex, maxHits).toString()); } });
        }
        @JavascriptInterface
        public void wsReadFile(final String wsId, final String relPath, final int startLine, final int endLine, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.readFileLines(MainActivity.this, wsId, relPath, startLine, endLine).toString()); } });
        }
        @JavascriptInterface
        public void wsReadRawFile(final String wsId, final String relPath, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.readRawFile(MainActivity.this, wsId, relPath).toString()); } });
        }
        @JavascriptInterface
        public void wsReadBundle(final String wsId, final int maxFiles, final int maxChars, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.readWorkspaceBundle(MainActivity.this, wsId, maxFiles, maxChars).toString()); } });
        }
        @JavascriptInterface
        public void wsWriteFile(final String wsId, final String relPath, final String content, final String snapshotId, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.writeFileWithBackup(MainActivity.this, wsId, relPath, content, snapshotId).toString()); } });
        }
        @JavascriptInterface
        public void wsPatchFile(final String wsId, final String relPath, final String searchStr, final String replaceStr, final boolean replaceAll, final String snapshotId, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.patchFileWithBackup(MainActivity.this, wsId, relPath, searchStr, replaceStr, replaceAll, snapshotId).toString()); } });
        }
        @JavascriptInterface
        public void wsDeleteFile(final String wsId, final String relPath, final String snapshotId, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.deleteFileWithBackup(MainActivity.this, wsId, relPath, snapshotId).toString()); } });
        }
        @JavascriptInterface
        public void wsRollback(final String wsId, final String snapshotId, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            pool.execute(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.rollbackSnapshot(MainActivity.this, wsId, snapshotId).toString()); } });
        }
        @JavascriptInterface
        public String connSaveToken(final String provider, final String token) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return WorkspaceKit.saveConnectorToken(MainActivity.this, provider, token);
        }
        @JavascriptInterface
        public String connSaveTokenEx(final String provider, final String token, final String baseUrl, final String bindOrigin) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return WorkspaceKit.saveConnectorToken(MainActivity.this, provider, token, baseUrl, bindOrigin);
        }
        @JavascriptInterface
        public boolean connHasToken(final String provider) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.connHasToken")) return false; return WorkspaceKit.hasConnectorToken(MainActivity.this, provider); }
        @JavascriptInterface
        public void connApiFetch(final String provider, final String baseUrl, final String pathOrUrl, final String method, final String body, final String callbackId) {
            connApiFetchEx(provider, baseUrl, pathOrUrl, method, body, 28000, callbackId);
        }
        /* 批二: 下载类长超时 + 排队 deadline(排队过期不执行, 防 JS
           已超时放弃后迟到下载/重复请求) */
        @JavascriptInterface
        public void connApiFetchEx(final String provider, final String baseUrl, final String pathOrUrl, final String method, final String body, final int timeoutMs, final String callbackId) {
            if (rejectIfLockedWs("__museGhResult", callbackId)) return;
            final int effTimeout = Math.max(5000, Math.min(120000, timeoutMs));
            final long deadlineAt = System.currentTimeMillis() + effTimeout + 10000L;
            executeCancellableNet(pool, "__museGhResult", callbackId, new Runnable() { @Override public void run() {
                long remain = deadlineAt - System.currentTimeMillis();
                if (remain < 5000L) {
                    deliverBackupResult("__museGhResult", callbackId, "{\"ok\":false,\"status\":0,\"error\":\"连接器请求排队超时，未执行\"}");
                    return;
                }
                deliverBackupResult("__museGhResult", callbackId, WorkspaceKit.connectorApiFetch(MainActivity.this, provider, baseUrl, pathOrUrl, method, body, webUa, (int) Math.min(effTimeout, remain)).toString());
            } });
        }
        @JavascriptInterface
        public String saveGhToken(final String token) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return WorkspaceKit.saveConnectorToken(MainActivity.this, "github", token);
        }
        @JavascriptInterface
        public boolean hasGhToken() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.hasGhToken")) return false; return WorkspaceKit.hasConnectorToken(MainActivity.this, "github"); }
        @JavascriptInterface
        public void ghApiFetch(final String url, final String method, final String body, final String callbackId) {
            if (rejectIfLockedWs("__museGhResult", callbackId)) return;
            executeCancellableNet(pool, "__museGhResult", callbackId, new Runnable() { @Override public void run() { deliverBackupResult("__museGhResult", callbackId, WorkspaceKit.ghApiFetch(MainActivity.this, url, method, body, webUa).toString()); } });
        }
        // ================= v4.0.35 Full HTTP (Background Polling/Cancel), Native Drafts, Vision Images, Export & Foreground Service =================
        @JavascriptInterface
        public void httpRequestFull(final String url, final String method, final String headersJson,
                                    final String body, final int timeoutMs, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            executeCancellableNet(wsIoPool, "__museWsResult", callbackId, new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId,
                            WorkspaceKit.httpRequestFull(MainActivity.this, url, method, headersJson, body, timeoutMs, webUa, callbackId).toString());
                }
            });
        }
        @JavascriptInterface
        public void httpRequestFullCancel(final String callbackId) {
            WorkspaceKit.cancelHttpRequestFull(callbackId);
        }
        @JavascriptInterface
        public void chatDraftSave(final String sessId, final String jsonStr) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            wsIoPool.execute(new Runnable() {
                @Override public void run() { WorkspaceKit.saveChatDraft(MainActivity.this, sessId, jsonStr); }
            });
        }
        @JavascriptInterface
        public String chatDraftLoad(final String sessId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            return WorkspaceKit.loadChatDraft(MainActivity.this, sessId);
        }
        @JavascriptInterface
        public void chatDraftClear(final String sessId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            pool.execute(new Runnable() {
                @Override public void run() { WorkspaceKit.clearChatDraft(MainActivity.this, sessId); }
            });
        }
        @JavascriptInterface
        public String chatDraftList() {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "[]";
            return WorkspaceKit.listChatDraftsJson(MainActivity.this);
        }
        @JavascriptInterface
        public void chatPickImages(final String callbackId) {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.chatPickImages")) { deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}"); return; }
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingPickChatImagesCb != null && !pendingPickChatImagesCb.equals(callbackId)) {
                        deliverBackupResult("__museWsResult", pendingPickChatImagesCb, "{\"ok\":false,\"cancelled\":true}");
                    }
                    pendingPickChatImagesCb = callbackId;
                    boolean launched = false;
                    if (Build.VERSION.SDK_INT >= 33) {
                        try {
                            Intent pickIntent = new Intent(MediaStore.ACTION_PICK_IMAGES);
                            pickIntent.setType("image/*");
                            pickIntent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 4);
                            pickIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            persistPendingPicker(REQ_PICK_CHAT_IMAGES); startActivityForResult(pickIntent, REQ_PICK_CHAT_IMAGES);
                            launched = true;
                        } catch (Exception ignoredPick) {}
                    }
                    if (!launched) {
                        try {
                            Intent getIntent = new Intent(Intent.ACTION_GET_CONTENT);
                            getIntent.addCategory(Intent.CATEGORY_OPENABLE);
                            getIntent.setType("image/*");
                            getIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                            getIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            persistPendingPicker(REQ_PICK_CHAT_IMAGES); startActivityForResult(Intent.createChooser(getIntent, "选择要识别的图片"), REQ_PICK_CHAT_IMAGES);
                            launched = true;
                        } catch (Exception ignoredGet) {}
                    }
                    if (!launched) {
                        try {
                            Intent docIntent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                            docIntent.addCategory(Intent.CATEGORY_OPENABLE);
                            docIntent.setType("image/*");
                            docIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                            docIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            persistPendingPicker(REQ_PICK_CHAT_IMAGES); startActivityForResult(docIntent, REQ_PICK_CHAT_IMAGES);
                            launched = true;
                        } catch (Exception e) {
                            pendingPickChatImagesCb = null;
                            deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法打开系统相册选择器\"}");
                        }
                    }
                }
            });
        }
        @JavascriptInterface
        /** J-35 three-state receipt, same semantics as setShellPolicy. */
        public String setPhoneControlEnabled(final boolean enabled) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this))
                return "{\"ok\":false,\"state\":\"failed\",\"error\":\"app_locked\"}";
            if (!enabled || WorkspaceKit.isPhoneControlEnabled()) {
                if (!enabled && "phone".equals(pendingSensitivePolicyKind)) {
                    pendingSensitivePolicyAction = null;
                    pendingSensitivePolicyKind = null;
                }
                boolean okPhone = WorkspaceKit.setPhoneControlEnabled(MainActivity.this, enabled);
                return okPhone ? "{\"ok\":true,\"state\":\"confirmed\"}"
                        : "{\"ok\":false,\"state\":\"failed\",\"error\":\"phone_policy_commit_failed\"}";
            }
            requestSensitivePolicyEnable("phone", "手机控制", new Runnable() {
                @Override public void run() {
                    WorkspaceKit.setPhoneControlEnabled(MainActivity.this, true);
                }
            });
            return "{\"ok\":false,\"state\":\"unconfirmed\",\"error\":\"biometric_pending\"}";
        }
        @JavascriptInterface
        public void phoneCancelAll() {
            WorkspaceKit.cancelAllPhoneControl();
        }
        @JavascriptInterface
        public void phoneSetPaused(final boolean paused) {
            WorkspaceKit.setPhonePaused(paused);
        }
        @JavascriptInterface
        public void phoneCheckRoot(final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"安全拦截：应用已锁定\"}");
                return;
            }
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.phoneCheckRoot(MainActivity.this).toString());
                }
            });
        }
        @JavascriptInterface
        public void phoneListApps(final String query, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"安全拦截：应用已锁定\"}");
                return;
            }
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.phoneListApps(MainActivity.this, query).toString());
                }
            });
        }
        @JavascriptInterface
        public void phoneLaunchApp(final String pkgOrQuery, final int waitMs, final boolean captureAfter, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"安全拦截：应用已锁定\"}");
                return;
            }
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.phoneLaunchApp(MainActivity.this, pkgOrQuery, waitMs, captureAfter).toString());
                }
            });
        }
        @JavascriptInterface
        public void phoneCaptureScreen(final boolean withUiTree, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"安全拦截：应用已锁定\"}");
                return;
            }
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.phoneCaptureScreen(MainActivity.this, withUiTree).toString());
                }
            });
        }
        @JavascriptInterface
        public void phoneAction(final String actionJson, final String callbackId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"安全拦截：应用已锁定\"}");
                return;
            }
            wsIoPool.execute(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId, WorkspaceKit.phoneAction(MainActivity.this, actionJson).toString());
                }
            });
        }
        @JavascriptInterface
        public String chatReadAttachBase64(final String attachId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "";
            return WorkspaceKit.readAttachImageBase64(MainActivity.this, attachId);
        }
        @JavascriptInterface
        public void chatDeleteAttach(final String attachId) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            pool.execute(new Runnable() {
                @Override public void run() { WorkspaceKit.deleteAttachImage(MainActivity.this, attachId); }
            });
        }
        @JavascriptInterface
        public String chatSaveDataUriAttach(final String dataUri, final String dispName) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return "{\"ok\":false,\"error\":\"app_locked\"}";
            return WorkspaceKit.saveDataUriAsAttachment(MainActivity.this, dataUri, dispName).toString();
        }
        /* 批二: 外链生成图异步落盘, 结果经 __museWsResult 回 JS */
        @JavascriptInterface
        public void chatSaveUrlAttach(final String url, final String dispName, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            executeCancellableNet(pool, "__museWsResult", callbackId, new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", callbackId,
                            WorkspaceKit.saveUrlAsAttachment(MainActivity.this, url, dispName, webUa).toString());
                }
            });
        }
        @JavascriptInterface
        public void startVoiceInput(final String lang, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (pendingSpeechCb != null && !pendingSpeechCb.equals(callbackId)) {
                        deliverBackupResult("__museWsResult", pendingSpeechCb, "{\"ok\":false,\"cancelled\":true}");
                    }
                    pendingSpeechCb = callbackId;
                    try {
                        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                        String effLang = (lang != null && lang.trim().length() > 0) ? lang.trim() : "zh-CN";
                        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, effLang);
                        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "请说话，识别后自动填入输入框…");
                        startActivityForResult(intent, REQ_SPEECH_INPUT);
                    } catch (ActivityNotFoundException e) {
                        pendingSpeechCb = null;
                        deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"当前系统未安装语音识别服务\"}");
                    } catch (Exception e) {
                        pendingSpeechCb = null;
                        deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"无法拉起系统语音输入\"}");
                    }
                }
            });
        }
        @JavascriptInterface
        public void ttsSpeak(final String text) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            final String clean = text == null ? "" : text.trim();
            if (clean.length() == 0) return;
            runOnUiThread(new Runnable() {
                @Override public void run() { speakChatTextNative(clean); }
            });
        }
        @JavascriptInterface
        public void ttsStop() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    pendingTtsText = null;
                    if (chatTts != null) { try { chatTts.stop(); } catch (Exception ignored) {} }
                }
            });
        }
        private Runnable makePermDeniedCb(final String callbackId) {
            return new Runnable() {
                @Override public void run() {
                    if (callbackId != null && callbackId.startsWith("wvdl_")) {
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                Toast.makeText(MainActivity.this, "未授予存储权限，无法保存到下载目录", Toast.LENGTH_SHORT).show();
                            }
                        });
                    } else if (callbackId != null && callbackId.length() > 0) {
                        deliverBackupResult("__museWsResult", callbackId, "{\"ok\":false,\"error\":\"未授予存储权限，无法保存到下载目录\"}");
                    }
                }
            };
        }
        @JavascriptInterface
        public void chatExportMarkdown(final String filename, final String markdownContent, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    pool.execute(new Runnable() {
                        @Override public void run() {
                            deliverBackupResult("__museWsResult", callbackId,
                                    WorkspaceKit.exportMarkdownToDownloads(MainActivity.this, filename, markdownContent).toString());
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void saveTextToDownloads(final String filename, final String mimeType, final String textContent, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    pool.execute(new Runnable() {
                        @Override public void run() {
                            try {
                                byte[] bytes = (textContent == null ? "" : textContent).getBytes("UTF-8");
                                deliverBackupResult("__museWsResult", callbackId,
                                        WorkspaceKit.saveBytesToDownloads(MainActivity.this, filename, mimeType, bytes).toString());
                            } catch (Exception e) {
                                JSONObject err = new JSONObject();
                                try { err.put("ok", false); err.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
                                deliverBackupResult("__museWsResult", callbackId, err.toString());
                            }
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void saveBase64ToDownloads(final String filename, final String mimeType, final String base64Data, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    pool.execute(new Runnable() {
                        @Override public void run() {
                            final JSONObject res = WorkspaceKit.saveBase64ToDownloads(MainActivity.this, filename, mimeType, base64Data);
                            if (callbackId != null && callbackId.startsWith("wvdl_")) {
                                runOnUiThread(new Runnable() {
                                    @Override public void run() {
                                        String msg = res.optBoolean("ok", false)
                                                ? ("已保存到下载目录：" + res.optString("path", filename))
                                                : ("保存失败：" + res.optString("error", "未知错误"));
                                        Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                                    }
                                });
                            } else {
                                deliverBackupResult("__museWsResult", callbackId, res.toString());
                            }
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void wsSaveFileToDownloads(final String wsId, final String relPath, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    pool.execute(new Runnable() {
                        @Override public void run() {
                            deliverBackupResult("__museWsResult", callbackId,
                                    WorkspaceKit.saveWorkspaceFileToDownloads(MainActivity.this, wsId, relPath).toString());
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void downloadUrlToDownloads(final String url, final String filename, final String callbackId) {
            downloadUrlToDownloadsEx(url, filename, "", callbackId);
        }
        @JavascriptInterface
        public void downloadUrlToDownloadsEx(final String url, final String filename, final String referer, final String callbackId) {
            if (rejectIfLockedWs("__museWsResult", callbackId)) return;
            runWithDownloadStoragePerm(new Runnable() {
                @Override public void run() {
                    executeCancellableNet(pool, "__museWsResult", callbackId, new Runnable() {
                        @Override public void run() {
                            deliverBackupResult("__museWsResult", callbackId,
                                    WorkspaceKit.downloadUrlToDownloads(MainActivity.this, url, filename, webUa, referer).toString());
                        }
                    });
                }
            }, makePermDeniedCb(callbackId));
        }
        @JavascriptInterface
        public void continuousServiceStart(final String title, final String detail, final int step) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            ContinuousTaskService.setChatTaskActive(MainActivity.this, true, title, detail, step, false);
        }
        @JavascriptInterface
        public void continuousServiceUpdate(final String title, final String detail, final int step, final boolean paused) {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) return;
            ContinuousTaskService.setChatTaskActive(MainActivity.this, true, title, detail, step, paused);
        }
        @JavascriptInterface
        public void continuousServiceStop() {
            ContinuousTaskService.setChatTaskActive(MainActivity.this, false, null, null, 0, false);
        }

        @JavascriptInterface
        public String gatewayInvoke(final String cmd, final String payloadJson) {
            if (cmd == null) return "{\"ok\":false,\"error\":\"empty_cmd\"}";
            final String c = cmd.trim();
            if (!"gateway_start".equals(c) && !"gateway_stop".equals(c)
                    && !"gateway_sync_routes".equals(c) && !"gateway_status".equals(c)
                    && !"gateway_clear_logs".equals(c) && !"gateway_self_test".equals(c)
                    && !"gateway_self_test_cancel".equals(c)
                    && !"gateway_self_test_progress".equals(c)) {
                return "{\"ok\":false,\"error\":\"unsupported_gateway_cmd\"}";
            }
            if (!RustCoreBridge.isAvailable()) {
                return "{\"ok\":false,\"error\":\"Rust 核心网络库未加载，无法启动本地聚合网关\"}";
            }
            /* 批一+安全加固: 应用锁未解锁时原生层拒绝除 gateway_stop 外的全部网关命令;
               gateway_status 仅返回最小 running 布尔值，不泄露路由/日志/统计。 */
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(MainActivity.this)) {
                if ("gateway_status".equals(c)) {
                    try {
                        org.json.JSONObject stRaw = new org.json.JSONObject(RustCoreBridge.invoke("gateway_status", "{}"));
                        return "{\"ok\":true,\"running\":" + stRaw.optBoolean("running", false) + ",\"locked\":true}";
                    } catch (Exception eSt) {
                        return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
                    }
                }
                if (!"gateway_stop".equals(c)) {
                    return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true,\"message\":\"应用处于锁定状态，网关操作已拦截\"}";
                }
            }
            String finalPayload = (payloadJson != null && payloadJson.length() > 0) ? payloadJson : "{}";
            final org.json.JSONArray proxyInvalidRoutes = new org.json.JSONArray();
            if ("gateway_start".equals(c) || "gateway_sync_routes".equals(c)) {
                try {
                    JSONObject obj = new JSONObject(finalPayload);
                    org.json.JSONArray routes = obj.optJSONArray("routes");
                    if (routes != null) {
                        // Reverse walk: proxy-invalid routes are REMOVED
                        // below, never handed to Rust. Rust treats an
                        // empty proxySpec as direct/no_proxy, so keeping
                        // an http/socks route with an empty/invalid spec
                        // would silently bypass the configured proxy.
                        for (int i = routes.length() - 1; i >= 0; i--) {
                            JSONObject r = routes.optJSONObject(i);
                            if (r == null) continue;
                            String apiBase = r.optString("apiBase", "");
                            if (apiBase.length() > 0) {
                                String proxyMode = r.optString("proxyMode", "");
                                if ("direct".equals(proxyMode)) {
                                    r.put("proxySpec", "direct");
                                } else if ("http".equals(proxyMode) || "socks".equals(proxyMode)) {
                                    String spec = r.optString("proxySpec", "").trim();
                                    if (!isValidGatewayProxySpec(proxyMode, spec)) {
                                        JSONObject bad = new JSONObject();
                                        bad.put("stId", r.optString("stId", ""));
                                        bad.put("stName", r.optString("stName", ""));
                                        bad.put("proxyMode", proxyMode);
                                        bad.put("proxyInvalid", true);
                                        bad.put("error", "proxy_invalid");
                                        proxyInvalidRoutes.put(bad);
                                        routes.remove(i);
                                        continue;
                                    }
                                    r.put("proxySpec", spec);
                                } else {
                                    r.put("proxySpec", RustCoreBridge.resolveProxySpec(MainActivity.this, apiBase));
                                }
                                // allowPrivate native authority (never trust caller-supplied allowPrivate boolean):
                                // strictly derived from user-configured station (privateHostGate)
                                // OR VPN/proxy + configured station origin.
                                r.put("allowPrivate", WorkspaceKit.isUserConfiguredStationUrl(MainActivity.this, apiBase)
                                        || WorkspaceKit.isVpnConfiguredStationAllowed(MainActivity.this, apiBase));
                            }
                        }
                    }
                    if ("gateway_start".equals(c)) {
                        java.io.File stFile = new java.io.File(getFilesDir(), "mirror_gateway_state.json");
                        obj.put("stateFile", stFile.getAbsolutePath());
                    }
                    finalPayload = obj.toString();
                } catch (Exception e) {
                    // Never fall through with the raw JS payload: an
                    // unvalidated http/socks route could reach Rust
                    // with an empty proxySpec and silently go direct.
                    return "{\"ok\":false,\"error\":\"gateway_payload_invalid\","
                            + "\"message\":\"网关 routes 校验失败，未启动/未同步（防代理失效静默直连）\"}";
                }
            }
            String res = RustCoreBridge.invoke(c, finalPayload);
            try {
                if ("gateway_start".equals(c)) {
                    JSONObject ro = new JSONObject(res);
                    if (ro.optBoolean("ok", false)) {
                        gatewayKeepAliveActive = true;
                        int p = ro.optInt("port", 18080);
                        boolean lan = ro.optBoolean("allowLan", false);
                        int am = ro.optInt("autoModels", 0);
                        String detail = "127.0.0.1:" + p + (lan ? " · 局域网已开" : " · 仅本机") + (am > 0 ? (" · " + am + " 聚合模型") : "");
                        gatewayKeepAliveDetail = detail;
                        ContinuousTaskService.setGatewayKeepAlive(MainActivity.this, true, detail);
                    } else {
                        // gatewayStillRunning: only drop keep-alive when
                        // confirmed not running; unknown keeps it.
                        boolean gatewayStillRunning = ro.optBoolean("running", false);
                        if (!gatewayStillRunning) {
                            try {
                                JSONObject st = new JSONObject(RustCoreBridge.invoke("gateway_status", "{}"));
                                gatewayStillRunning = st.optBoolean("ok", false) && st.optBoolean("running", false);
                                if (st.optBoolean("ok", false) && !gatewayStillRunning
                                        && (gatewayKeepAliveActive || ContinuousTaskService.isGatewayKeepAliveActive())) {
                                    gatewayKeepAliveActive = false;
                                    ContinuousTaskService.setGatewayKeepAlive(MainActivity.this, false, null);
                                }
                            } catch (Exception ignoredSt) {}
                        }
                    }
                } else if ("gateway_stop".equals(c)) {
                    JSONObject ro2 = new JSONObject(res);
                    boolean gatewayStillRunning = !ro2.optBoolean("ok", false);
                    if (gatewayStillRunning) {
                        try {
                            JSONObject st = new JSONObject(RustCoreBridge.invoke("gateway_status", "{}"));
                            gatewayStillRunning = !(st.optBoolean("ok", false) && !st.optBoolean("running", false));
                        } catch (Exception ignoredSt2) {}
                    }
                    if (!gatewayStillRunning) {
                        gatewayKeepAliveActive = false;
                        ContinuousTaskService.setGatewayKeepAlive(MainActivity.this, false, null);
                    }
                }
            } catch (Exception ignored) {}
            if (proxyInvalidRoutes.length() > 0) {
                try {
                    JSONObject ro3 = new JSONObject(res);
                    ro3.put("proxyInvalid", true);
                    ro3.put("proxyInvalidRoutes", proxyInvalidRoutes);
                    res = ro3.toString();
                } catch (Exception ignored) {
                    // Rust reply unparseable: still surface the dropped
                    // routes explicitly instead of pretending success.
                    res = "{\"ok\":false,\"error\":\"proxy_invalid\",\"proxyInvalid\":true,"
                            + "\"proxyInvalidRoutes\":" + proxyInvalidRoutes.toString() + "}";
                }
            }
            return res;
        }

        /* http/socks 代理规格校验：scheme 须与 proxyMode 对应
           （http->http://、socks->socks5h://|socks5://），host 非空、
           port 1-65535、无 userinfo。JS 拼规格失败时 proxySpec 为空，
           此处判 invalid 由调用方移除 route，绝不直连。 */
        private boolean isValidGatewayProxySpec(String proxyMode, String spec) {
            if (spec == null || spec.length() == 0) return false;
            try {
                java.net.URI u = new java.net.URI(spec);
                String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
                boolean schemeOk = "http".equals(proxyMode)
                        ? "http".equals(scheme)
                        : ("socks5h".equals(scheme) || "socks5".equals(scheme));
                return schemeOk
                        && u.getHost() != null && u.getHost().trim().length() > 0
                        && u.getPort() > 0 && u.getPort() <= 65535
                        && u.getUserInfo() == null;
            } catch (Exception e) {
                return false;
            }
        }

        /* 批二·网关同步冻屏：sync_routes 原在 JS 线程同步解析全量
           routes+逐条 resolveProxySpec+Rust 同步调用, 站多时冻屏。
           异步版走 pool 线程, 结果经 __museWsResult 回 JS; 应用锁
           拒绝逻辑在 gatewayInvoke 内不变。 */
        @JavascriptInterface
        public void gatewayInvokeAsync(final String cmd, final String payloadJson, final String callbackId) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    String res;
                    try { res = gatewayInvoke(cmd, payloadJson); }
                    catch (Exception e) { res = "{\"ok\":false,\"error\":\"gateway_async_failed\"}"; }
                    deliverBackupResult("__museWsResult", callbackId, res);
                }
            });
        }

        @JavascriptInterface
        public String gatewayGetLanIps() {
            if (!MirrorNativeKit.bridgeAllowed(MainActivity.this, "MainActivity.gatewayGetLanIps")) return "[]";
            org.json.JSONArray preferred = new org.json.JSONArray();
            org.json.JSONArray fallback = new org.json.JSONArray();
            try {
                java.util.Enumeration<java.net.NetworkInterface> nics = java.net.NetworkInterface.getNetworkInterfaces();
                while (nics != null && nics.hasMoreElements()) {
                    java.net.NetworkInterface nic = nics.nextElement();
                    if (nic == null || !nic.isUp() || nic.isLoopback() || nic.isVirtual()) continue;
                    String nName = nic.getName() != null ? nic.getName().toLowerCase(Locale.US) : "";
                    if (nName.startsWith("rmnet") || nName.startsWith("ccmni") || nName.startsWith("pdp") || nName.startsWith("tun") || nName.startsWith("dummy")) continue;
                    boolean isWifiOrEth = nName.startsWith("wlan") || nName.startsWith("ap") || nName.startsWith("swlan") || nName.startsWith("eth");
                    java.util.Enumeration<java.net.InetAddress> addrs = nic.getInetAddresses();
                    while (addrs != null && addrs.hasMoreElements()) {
                        java.net.InetAddress addr = addrs.nextElement();
                        if (addr instanceof java.net.Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                            String ip = addr.getHostAddress();
                            if (ip != null && ip.length() >= 7) {
                                if (isWifiOrEth) preferred.put(ip);
                                else fallback.put(ip);
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
            if (preferred.length() > 0) return preferred.toString();
            return fallback.toString();
        }
    }

    private volatile boolean gatewayKeepAliveActive = false;
    private volatile String gatewayKeepAliveDetail = "";


    // =========================================================================
    // v4.1.4: Real Chromium WebView Search & Dynamic JS Page Reader Fallback
    // 解决 Java TLS 指纹被 Bing 静默返回无关缓存页（如亚马逊）
    // 以及天气/SPA 网页需 JS 渲染才能读到实时数据的顽疾
    // =========================================================================
    private final Set<WebView> activeAuxWebViews = Collections.newSetFromMap(new ConcurrentHashMap<WebView, Boolean>());

    private void destroyAllAuxWebViews() {
        for (WebView wv : new java.util.ArrayList<WebView>(activeAuxWebViews)) {
            activeAuxWebViews.remove(wv);
            safeDestroyWebView(wv);
        }
    }

    private String evalInEphemeralWebViewSync(final String targetUrl, final String extractJs,
                                              final long settleMs, final long timeoutMs) {
        if (isFinishing() || isDestroyed() || !MirrorNativeKit.isHttpOrHttpsUrl(targetUrl)) return null;
        try {
            WorkspaceKit.validatePublicUrl(MainActivity.this, targetUrl);
        } catch (Exception ssrfEx) {
            return null;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<String> outRef = new AtomicReference<String>(null);
        final AtomicReference<WebView> wvRef = new AtomicReference<WebView>(null);
        final AtomicBoolean done = new AtomicBoolean(false);
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (isFinishing() || isDestroyed() || offscreenHost == null) {
                    latch.countDown();
                    return;
                }
                try {
                    final WebView wv = new WebView(MainActivity.this);
                    wvRef.set(wv);
                    activeAuxWebViews.add(wv);
                    WebSettings s = wv.getSettings();
                    s.setJavaScriptEnabled(true);
                    s.setDomStorageEnabled(true);
                    s.setDatabaseEnabled(false);
                    s.setBlockNetworkImage(true);
                    s.setAllowFileAccess(false);
                    s.setAllowContentAccess(false);
                    s.setGeolocationEnabled(false);
                    s.setAllowFileAccessFromFileURLs(false);
                    s.setAllowUniversalAccessFromFileURLs(false);
                    s.setJavaScriptCanOpenWindowsAutomatically(false);
                    if (Build.VERSION.SDK_INT >= 21) {
                        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                    }
                    if (webUa != null && webUa.length() > 0) {
                        s.setUserAgentString(webUa);
                    }
                    final Runnable[] evalTask = new Runnable[1];
                    wv.setWebViewClient(new WebViewClient() {
                        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                            WebResourceResponse blocked = maybeBlockOffscreenResource(req, false);
                            return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
                        }
                        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                            Uri u = req != null ? req.getUrl() : null;
                            return u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                                    || WorkspaceKit.isDisallowedHostLiteral(u.getHost());
                        }
                        @Override public void onReceivedSslError(WebView v, SslErrorHandler h, SslError err) {
                            if (h != null) h.cancel();
                            if (done.compareAndSet(false, true)) latch.countDown();
                        }
                        @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                            if (req != null && !req.isForMainFrame()) return;
                            String desc = (Build.VERSION.SDK_INT >= 23 && err != null && err.getDescription() != null)
                                    ? err.getDescription().toString() : "";
                            if (desc.contains("ERR_ABORTED")) return;
                            if (done.compareAndSet(false, true)) latch.countDown();
                        }
                        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                            if (done.compareAndSet(false, true)) latch.countDown();
                            return true;
                        }
                        @Override public void onPageFinished(WebView v, String u) {
                            if (done.get() || u == null || u.startsWith("about:")) return;
                            if (evalTask[0] != null) uiHandler.removeCallbacks(evalTask[0]);
                            evalTask[0] = new Runnable() {
                                @Override public void run() {
                                    if (done.get()) return;
                                    try {
                                        v.evaluateJavascript(extractJs, new ValueCallback<String>() {
                                            @Override public void onReceiveValue(String value) {
                                                if (done.compareAndSet(false, true)) {
                                                    outRef.set(value);
                                                    latch.countDown();
                                                }
                                            }
                                        });
                                    } catch (Exception e) {
                                        if (done.compareAndSet(false, true)) latch.countDown();
                                    }
                                }
                            };
                            uiHandler.postDelayed(evalTask[0], settleMs);
                        }
                    });
                    offscreenHost.addView(wv, new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                    wv.loadUrl(targetUrl);
                } catch (Exception e) {
                    if (done.compareAndSet(false, true)) latch.countDown();
                }
            }
        });
        try {
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {}
        done.set(true);
        final WebView toDestroy = wvRef.getAndSet(null);
        if (toDestroy != null) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    activeAuxWebViews.remove(toDestroy);
                    safeDestroyWebView(toDestroy);
                }
            });
        }
        String raw = outRef.get();
        if (raw == null || "null".equals(raw) || raw.length() < 2) return null;
        try {
            if (raw.startsWith("\"") && raw.endsWith("\"")) {
                return new JSONObject("{\"v\":" + raw + "}").optString("v", null);
            }
            return raw;
        } catch (Exception e) {
            return null;
        }
    }


    /** P1 合并原生链与 WebView 两批搜索结果：按 URL 去重，弱批不占首位
     *  （WebView 批在前），today/sourceNote/engine 一并保留不丢。 */
    private JSONObject mergeSearchResults(JSONObject a, JSONObject b, int maxResults) {
        try {
            int cap = (maxResults <= 0 || maxResults > 12) ? 6 : maxResults;
            JSONArray merged = new JSONArray();
            java.util.Set<String> seen = new java.util.HashSet<String>();
            JSONArray[] batches = new JSONArray[]{b.optJSONArray("results"), a.optJSONArray("results")};
            for (JSONArray batch : batches) {
                if (batch == null) continue;
                for (int i = 0; i < batch.length() && merged.length() < cap; i++) {
                    JSONObject it = batch.optJSONObject(i);
                    if (it == null) continue;
                    String u = it.optString("url", "");
                    if (u.length() > 0 && !seen.add(u)) continue;
                    merged.put(it);
                }
            }
            JSONObject out = new JSONObject();
            out.put("ok", merged.length() > 0);
            String ea = a.optString("engine", ""), eb = b.optString("engine", "");
            out.put("engine", ea.length() == 0 ? eb : (eb.length() == 0 || ea.contains(eb) ? ea : ea + "+" + eb));
            out.put("today", a.has("today") ? a.optString("today") : b.optString("today", ""));
            out.put("weak", merged.length() < Math.min(cap, 3));
            out.put("degraded", a.optBoolean("degraded", false) || b.optBoolean("degraded", false));
            String na = a.optString("sourceNote", ""), nb = b.optString("sourceNote", "");
            out.put("sourceNote", na.length() == 0 ? nb : (nb.length() == 0 || na.contains(nb) ? na : na + "；" + nb));
            out.put("query", a.optString("query", b.optString("query", "")));
            out.put("count", merged.length());
            out.put("results", merged);
            out.put("searchFailed", false);
            return out;
        } catch (Exception e) {
            return b;
        }
    }

    private JSONObject runWebViewSearchFallbackSync(String query, int maxResults, String langHint, String freshness) {
        return runWebViewSearchFallbackSync(query, maxResults, langHint, freshness,
                System.currentTimeMillis() + 45000L);
    }
    private JSONObject runWebViewSearchFallbackSync(String query, int maxResults, String langHint, String freshness, long deadlineAt) {
        if (query == null || query.trim().length() == 0) return null;
        try {
            String q = query.trim();
            boolean intl = WorkspaceKit.isInternationalOrTechQuery(q, langHint);
            String encQ = java.net.URLEncoder.encode(q, "UTF-8");
            String bingFresh = "";
            if ("day".equalsIgnoreCase(freshness)) bingFresh = "&filters=ex1%3a%22ez1%22";
            else if ("week".equalsIgnoreCase(freshness)) bingFresh = "&filters=ex1%3a%22ez2%22";
            else if ("month".equalsIgnoreCase(freshness)) bingFresh = "&filters=ex1%3a%22ez3%22";

            String[] urls = intl
                    ? new String[]{ "https://www.bing.com/search?q=" + encQ + "&ensearch=1&setlang=en" + bingFresh }
                    : new String[]{
                        "https://cn.bing.com/search?q=" + encQ + "&setlang=zh-Hans" + bingFresh,
                        "https://www.bing.com/search?q=" + encQ + "&setlang=zh-Hans" + bingFresh,
                        "https://m.baidu.com/s?word=" + encQ
                    };
            String[] engines = intl
                    ? new String[]{ "bing-chrome" }
                    : new String[]{ "bing-chrome", "bing-global-chrome", "baidu-chrome" };

            String extractBingJs = "(function(){try{"
                    + "var ans='';var ansNodes=document.querySelectorAll('.wtr_card,#wtr_card,.b_wtr,[class*=\"weather\"],#b_results>.b_ans,.b_ans .rwrl,.b_ans .b_focusTextLarge,.b_ans .b_focusTextMedium');"
                    + "for(var a=0;a<ansNodes.length;a++){var t=(ansNodes[a].innerText||'').replace(/\\s+/g,' ').trim();if(t.length>=12&&t.length<=1200){ans=t;break;}}"
                    + "var items=[];var lis=document.querySelectorAll('li.b_algo,.b_algo');"
                    + "for(var i=0;i<lis.length&&items.length<12;i++){var li=lis[i];var lnk=li.querySelector('h2 a,a.tilk,a[href^=\"http\"]');if(!lnk)continue;"
                    + "var href=lnk.href||'';var h2=li.querySelector('h2');var title=((h2?h2.innerText:'')||lnk.innerText||lnk.textContent||'').replace(/\\s+/g,' ').trim();"
                    + "var cap=li.querySelector('.b_caption p,.b_caption .b_lineclamp2,.b_caption .b_lineclamp3,.b_caption,p');var snip=cap?(cap.innerText||'').replace(/\\s+/g,' ').trim():'';"
                    + "if(href&&title)items.push({title:title,url:href,snippet:snip.slice(0,320)});}"
                    + "return JSON.stringify({ans:ans,items:items});}catch(e){return '{}';}})()";

            String extractBaiduJs = "(function(){try{"
                    + "var ans='';var wNodes=document.querySelectorAll('.wa-weather,[class*=\"weather\"],.op_weather4_twoicon');"
                    + "for(var wi=0;wi<wNodes.length;wi++){var wt=(wNodes[wi].innerText||'').replace(/\\s+/g,' ').trim();if(wt.length>=14&&wt.length<=1200&&/°|℃|湿度|风|晴|多云|阴|雨|雪/.test(wt)){ans=wt;break;}}"
                    + "var items=[];var cards=document.querySelectorAll('.c-result,.result,.c-container');"
                    + "for(var i=0;i<cards.length&&items.length<12;i++){var c=cards[i];var log=c.getAttribute('data-log')||'';var mu='';"
                    + "try{var j=JSON.parse(log);if(j&&j.mu)mu=j.mu;}catch(e){}"
                    + "if(!mu)mu=c.getAttribute('mu')||'';"
                    + "var lnk=c.querySelector('a[href^=\"http\"]');var u=mu||(lnk?lnk.href:'');"
                    + "var h=c.querySelector('h3,.c-title,.t');var title=h?(h.innerText||'').replace(/\\s+/g,' ').trim():'';"
                    + "var txt=(c.innerText||'').replace(/\\s+/g,' ').trim();"
                    + "if(!ans&&i<=3&&txt.length>=16&&txt.length<=1200&&/°|℃|湿度|风力|空气质量|晴|多云|阴|雨|雪/.test(txt))ans=txt;"
                    + "if(u&&/^https?:\\/\\//i.test(u)&&title){items.push({title:title,url:u,snippet:txt.replace(title,'').trim().slice(0,300)});}}"
                    + "return JSON.stringify({ans:ans,items:items});}catch(e){return '{}';}})()";

            JSONObject bestWv = null;
            for (int ui = 0; ui < urls.length; ui++) {
                long leftMs = deadlineAt - System.currentTimeMillis() - 2000L;
                if (leftMs < 6000L) break;
                String js = engines[ui].startsWith("baidu") ? extractBaiduJs : extractBingJs;
                String jsonStr = evalInEphemeralWebViewSync(urls[ui], js, 1800L, Math.min(15000L, leftMs));
                if (jsonStr == null || !jsonStr.trim().startsWith("{")) continue;
                JSONObject parsed = new JSONObject(jsonStr);
                JSONObject filtered = WorkspaceKit.filterAndRankWebViewSearch(
                        q, parsed.optJSONArray("items"), parsed.optString("ans", ""), maxResults, engines[ui]);
                if (!filtered.optBoolean("ok", false)) continue;
                // P1 弱结果不截断：首家只出弱结果时继续下一家并合并
                bestWv = bestWv == null ? filtered : mergeSearchResults(bestWv, filtered, maxResults);
                if (!bestWv.optBoolean("weak", false)) return bestWv;
            }
            return bestWv;
        } catch (Exception ignored) {}
        return null;
    }

    private JSONObject runWebViewFetchPageFallbackSync(String url, int maxChars) {
        int cap = (maxChars <= 0 || maxChars > 24000) ? 10000 : maxChars;
        try {
            String extractPageJs = "(function(){try{"
                    + "var title=(document.title||'').trim();"
                    + "var clone=document.body?document.body.cloneNode(true):null;"
                    + "if(!clone)return JSON.stringify({title:title,text:''});"
                    + "var rm=clone.querySelectorAll('script,style,noscript,svg,nav,footer,aside,iframe');"
                    + "for(var i=0;i<rm.length;i++)try{rm[i].remove();}catch(e){}"
                    + "var main=clone.querySelector('article,main')||clone;"
                    + "var txt=(main.innerText||main.textContent||'').replace(/[ \\t]+/g,' ').replace(/\\n\\s*\\n+/g,'\\n').trim();"
                    + "if(txt.length<120)txt=(document.body.innerText||'').replace(/[ \\t]+/g,' ').replace(/\\n\\s*\\n+/g,'\\n').trim();"
                    + "return JSON.stringify({title:title,text:txt.slice(0," + cap + ")});}catch(e){return '{}';}})()";
            String jsonStr = evalInEphemeralWebViewSync(url.trim(), extractPageJs, 1400L, 11000L);
            if (jsonStr == null || !jsonStr.trim().startsWith("{")) return null;
            JSONObject parsed = new JSONObject(jsonStr);
            String txt = parsed.optString("text", "").trim();
            if (txt.length() == 0) return null;
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("url", url.trim());
            out.put("title", parsed.optString("title", ""));
            out.put("text", txt);
            out.put("truncated", txt.length() >= cap);
            out.put("rendered", true);
            return out;
        } catch (Exception ignored) {
            return null;
        }
    }

    // =========================================================================
    // v4.0.58 F-06 / F-09: Physically Isolated Native Preview & JS/Python Sandbox WebViews
    // =========================================================================
    private LinearLayout previewOverlay = null;
    private WebView previewWebView = null;
    private TextView previewTitleTv = null;
    private Button previewOrientBtn = null;
    private Button previewFixBtn = null;
    private LinearLayout previewConsoleBox = null;
    private TextView previewConsoleTv = null;
    private ScrollView previewConsoleScroll = null;
    private String previewNonce = "";
    private String previewPath = "";
    private String previewRawHtml = "";
    private boolean previewLandscape = false;
    private final java.util.ArrayList<String> previewLogs = new java.util.ArrayList<String>();
    private final java.util.ArrayList<String> previewErrLogs = new java.util.ArrayList<String>();
    private volatile long lastPreviewDlPromptAt = 0L;
    private final AtomicInteger activePreviewDls = new AtomicInteger(0);
    /* 预览下载保存确认走 App 内 appConfirm（不再用原生 AlertDialog）：Java 隐藏
       原生预览层、经主 WebView 弹 App 内确认，一次性 token 回调后恢复预览层，
       仅用户点「保存」才执行 pendingPreviewDlSave。 */
    private String pendingPreviewDlToken = "";
    private Runnable pendingPreviewDlSave = null;
    private LinearLayout pendingPreviewDlOverlay = null;
    private static final Pattern PREV_DANGER_EXT = Pattern.compile("\\.(apk|apks|xapk|sh|bash|zsh|dex|odex|vdex|jar|so|exe|bat|cmd|msi|vbs|ps1|elf|deb|rpm)(?:$|[?#])", Pattern.CASE_INSENSITIVE);

    private WebView sandboxJsWebView = null;
    private String sandboxJsNonce = "";
    private String sandboxJsActiveRunId = null;
    private WebView sandboxPyWebView = null;
    private String sandboxPyNonce = "";
    private boolean sandboxPyReady = false;
    private String sandboxPyActiveRunId = null;
    private String[] sandboxPyQueuedExec = null;
    // R-12: execution watchdogs (JS 30s / Python 90s, matching frontend).
    private Runnable sandboxJsWatchdog = null;
    private Runnable sandboxPyWatchdog = null;

    private static String genIsolatedNonce() {
        byte[] b = new byte[18]; new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }
    private static String escapeInlineScriptLiteral(String raw) {
        if (raw == null) return "";
        return raw.replace("</", "<\\/")
                .replace("<!--", "<\\!--")
                .replace("-->", "--\\>")
                .replace("\u2028", "\\u2028")
                .replace("\u2029", "\\u2029");
    }
    private void configureIsolatedWebSettings(WebSettings s, boolean blockNetwork) {
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(false); s.setDatabaseEnabled(false);
        s.setAllowFileAccess(false); s.setAllowContentAccess(false); s.setGeolocationEnabled(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false); s.setSupportMultipleWindows(false);
        s.setAllowFileAccessFromFileURLs(false); s.setAllowUniversalAccessFromFileURLs(false);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        if (blockNetwork) s.setBlockNetworkLoads(true);
    }
    private String buildIsolatedPreviewHtml(String rawHtml, String nonce) {
        String hook = "<script>(function(){"
                + "var _SINK=window.JzPreviewSink,_JSTR=JSON.stringify,_MAP=Array.prototype.map;"
                + "try{delete window.JzPreviewSink;window.JzPreviewSink=undefined;}catch(e){}"
                + "var N=" + JSONObject.quote(nonce) + ";"
                + "function s(l,a){try{if(_SINK)_SINK.log(N,l,_MAP.call(a,function(x){try{return typeof x==='object'?_JSTR(x):String(x)}catch(e){return String(x)}}).join(' '));}catch(e){}}"
                + "var ol=console.log,ow=console.warn,oe=console.error;"
                + "console.log=function(){s('log',arguments);return ol.apply(console,arguments)};"
                + "console.warn=function(){s('warn',arguments);return ow.apply(console,arguments)};"
                + "console.error=function(){s('error',arguments);return oe.apply(console,arguments)};"
                + "window.addEventListener('error',function(e){s('error',[e.message+' (L'+e.lineno+':'+e.colno+')'])});"
                + "window.addEventListener('unhandledrejection',function(e){s('error',['Promise rejection: '+(e.reason&&(e.reason.message||e.reason))])});"
                + "document.addEventListener('click',function(ev){"
                + "if(!ev.isTrusted)return;"
                + "var a=ev.target&&ev.target.closest?ev.target.closest('a[download]'):null;if(!a)return;"
                + "var href=a.getAttribute('href')||'';if(!href)return;var fn=a.getAttribute('download')||'preview-download';"
                + "if(href.indexOf('data:')===0){ev.preventDefault();if(href.length>22*1024*1024){s('error',['下载文件超过 16MB 上限']);return;}try{if(_SINK)_SINK.requestDownload(N,fn,'',href,'');}catch(e){}}"
                + "else if(href.indexOf('blob:')===0){ev.preventDefault();fetch(href).then(function(r){return r.blob();}).then(function(b){if(b.size>16*1024*1024){s('error',['下载文件超过 16MB 上限']);return;}var fr=new FileReader();fr.onloadend=function(){try{if(_SINK)_SINK.requestDownload(N,fn,b.type||'',String(fr.result||''),'');}catch(e){}};fr.readAsDataURL(b);}).catch(function(err){s('error',['下载失败: '+err]);});}"
                + "else if(/^https?:\\/\\//i.test(href)){ev.preventDefault();s('error',['离线隔离沙盒禁止外链下载，仅支持 data:/blob: 导出']);}"
                + "},true);try{if(document.currentScript)document.currentScript.remove();}catch(e){}})();</script>";
        String src = rawHtml == null ? "" : rawHtml;
        // Always prepend bootstrap before ANY user markup so untrusted preview scripts
        // cannot execute first to intercept window.JzPreviewSink or capture previewNonce.
        String trimmed = src.trim();
        if (trimmed.regionMatches(true, 0, "<!doctype", 0, 9)) {
            int gt = src.indexOf('>');
            if (gt > 0) return src.substring(0, gt + 1) + hook + src.substring(gt + 1);
        }
        return "<!DOCTYPE html>" + hook + src;
    }
    public class PreviewIsolatedSink {
        @JavascriptInterface
        public void log(final String nonce, final String level, final String msg) {
            if (nonce == null || !nonce.equals(previewNonce)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (previewOverlay == null || !nonce.equals(previewNonce)) return;
                    String lvl = (level == null || level.length() == 0) ? "log" : level;
                    String m = msg == null ? "" : (msg.length() > 1000 ? msg.substring(0, 1000) + "..." : msg);
                    previewLogs.add("[" + lvl + "] " + m); if (previewLogs.size() > 80) previewLogs.remove(0);
                    if ("error".equals(lvl)) { previewErrLogs.add(m); if (previewErrLogs.size() > 20) previewErrLogs.remove(0); }
                    refreshPreviewConsoleUi();
                }
            });
        }
        @JavascriptInterface
        public void requestDownload(final String nonce, final String filename, final String mime, final String dataUrl, final String httpUrl) {
            if (nonce == null || !nonce.equals(previewNonce)) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (previewOverlay == null || !nonce.equals(previewNonce)) return;
                    handleIsolatedPreviewDownloadRequest(filename, mime, dataUrl, httpUrl);
                }
            });
        }
    }
    private void refreshPreviewConsoleUi() {
        if (previewConsoleBox == null || previewConsoleTv == null) return;
        previewConsoleBox.setVisibility(previewLogs.isEmpty() ? View.GONE : View.VISIBLE);
        if (previewFixBtn != null) previewFixBtn.setVisibility(previewErrLogs.isEmpty() ? View.GONE : View.VISIBLE);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < previewLogs.size(); i++) { if (i > 0) sb.append('\n'); sb.append(previewLogs.get(i)); }
        previewConsoleTv.setText(sb.toString());
        if (previewConsoleScroll != null) previewConsoleScroll.post(new Runnable() { @Override public void run() { if (previewConsoleScroll != null) previewConsoleScroll.fullScroll(View.FOCUS_DOWN); } });
    }
    private void handleIsolatedPreviewDownloadRequest(String rawName, final String mime, final String dataUrl, final String httpUrl) {
        long now = System.currentTimeMillis();
        if (now - lastPreviewDlPromptAt < 2500L) { Toast.makeText(this, "下载请求过于频繁，请稍后再试", Toast.LENGTH_SHORT).show(); return; }
        if (activePreviewDls.get() >= 2) { Toast.makeText(this, "当前有下载正在进行，请稍候", Toast.LENGTH_SHORT).show(); return; }
        final String fn = (rawName == null || rawName.trim().length() == 0) ? "preview-download.txt" : rawName.trim();
        if (PREV_DANGER_EXT.matcher(fn).find()) { Toast.makeText(this, "安全拦截：禁止从预览窗下载可执行或脚本文件", Toast.LENGTH_LONG).show(); return; }
        final boolean isData = dataUrl != null && dataUrl.length() > 0;
        if (!isData) {
            if (httpUrl != null && httpUrl.trim().length() > 0) {
                Toast.makeText(this, "安全拦截：离线隔离预览沙盒禁止外链下载，仅允许保存 data:/blob: 本地数据", Toast.LENGTH_LONG).show();
            }
            return;
        }
        String sizeDesc;
        if (dataUrl.length() > 22 * 1024 * 1024) { Toast.makeText(this, "安全拦截：预览下载数据超过 16MB 上限", Toast.LENGTH_LONG).show(); return; }
        int comma = dataUrl.indexOf(',');
        int b64Len = (dataUrl.startsWith("data:") && comma > 0) ? (dataUrl.length() - comma - 1) : dataUrl.length();
        long estBytes = Math.max(0L, (b64Len * 3L) / 4L);
        if (estBytes > 16L * 1024L * 1024L) { Toast.makeText(this, "安全拦截：预览下载文件超过 16MB 上限", Toast.LENGTH_LONG).show(); return; }
        sizeDesc = estBytes < 1024L ? (estBytes + " B") : (estBytes < 1024L * 1024L ? String.format(Locale.US, "%.1f KB", estBytes / 1024.0) : String.format(Locale.US, "%.2f MB", estBytes / (1024.0 * 1024.0)));
        lastPreviewDlPromptAt = now;
        if (webView == null || pendingPreviewDlToken.length() > 0) {
            Toast.makeText(this, "无法弹出保存确认，已取消保存", Toast.LENGTH_SHORT).show();
            return;
        }
        final String dlToken = genIsolatedNonce();
        pendingPreviewDlToken = dlToken;
        pendingPreviewDlOverlay = previewOverlay;
        pendingPreviewDlSave = new Runnable() {
            @Override public void run() {
                runWithDownloadStoragePerm(new Runnable() {
                    @Override public void run() {
                        if (museBridge == null) return;
                        activePreviewDls.incrementAndGet();
                        museBridge.pool.execute(new Runnable() {
                            @Override public void run() {
                                try {
                                    final JSONObject r = WorkspaceKit.saveBase64ToDownloads(MainActivity.this, fn, mime, dataUrl);
                                    runOnUiThread(new Runnable() {
                                        @Override public void run() {
                                            String msg = (r != null && r.optBoolean("ok", false))
                                                    ? ("✓ 已保存到下载目录：" + r.optString("path", fn))
                                                    : ("保存失败：" + (r != null ? r.optString("error", "未知错误") : "未知错误"));
                                            Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                                        }
                                    });
                                } finally { activePreviewDls.decrementAndGet(); }
                            }
                        });
                    }
                }, new Runnable() { @Override public void run() { Toast.makeText(MainActivity.this, "未授予存储权限，无法保存", Toast.LENGTH_SHORT).show(); } });
            }
        };
        /* 原生预览层盖在主 WebView 之上，确认期间先隐藏它，App 内弹层才看得见；
           回调/超时/入口缺失时恢复。入口缺失或 120 秒未答一律取消保存，不落盘。 */
        if (previewOverlay != null) previewOverlay.setVisibility(View.GONE);
        webView.evaluateJavascript(
                "typeof window.__jzPreviewDownloadConfirm === 'function'"
                        + " ? (window.__jzPreviewDownloadConfirm(" + JSONObject.quote(dlToken) + ","
                        + JSONObject.quote(fn) + "," + JSONObject.quote(sizeDesc) + "), 'ok') : 'missing'",
                new ValueCallback<String>() {
                    @Override public void onReceiveValue(String v) {
                        if (v != null && v.contains("ok")) return;
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                if (!dlToken.equals(pendingPreviewDlToken)) return;
                                LinearLayout ov = pendingPreviewDlOverlay;
                                pendingPreviewDlToken = ""; pendingPreviewDlSave = null; pendingPreviewDlOverlay = null;
                                if (ov != null && ov == previewOverlay) ov.setVisibility(View.VISIBLE);
                                Toast.makeText(MainActivity.this, "无法弹出保存确认，已取消保存", Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                });
        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
            @Override public void run() {
                if (!dlToken.equals(pendingPreviewDlToken)) return;
                LinearLayout ov = pendingPreviewDlOverlay;
                pendingPreviewDlToken = ""; pendingPreviewDlSave = null; pendingPreviewDlOverlay = null;
                if (ov != null && ov == previewOverlay) ov.setVisibility(View.VISIBLE);
                if (webView != null) webView.evaluateJavascript(
                        "window.appConfirmResolve && appConfirmResolve(false)", null);
                Toast.makeText(MainActivity.this, "保存确认超时，已取消保存", Toast.LENGTH_SHORT).show();
            }
        }, 120000L);
    }
    private void openIsolatedNativePreview(String title, String htmlStr) {
        closeIsolatedNativePreview();
        if (rootContainer == null) return;
        previewPath = (title == null || title.trim().length() == 0) ? "preview.html" : title.trim();
        previewRawHtml = htmlStr == null ? "" : htmlStr;
        previewLandscape = false; previewNonce = genIsolatedNonce();
        previewLogs.clear(); previewErrLogs.clear();
        boolean night = resolveEffectiveDark();
        int barBg = night ? BG_DARK : BG_LIGHT;
        int barTx = night ? Color.parseColor("#f5f5f7") : Color.parseColor("#1d1d1f");
        int accent = night ? Color.parseColor("#0a84ff") : Color.parseColor("#0071e3");
        float den = getResources().getDisplayMetrics().density;
        int barH = (int) (50 * den), bPad = (int) (8 * den);
        previewOverlay = new LinearLayout(this); previewOverlay.setOrientation(LinearLayout.VERTICAL);
        previewOverlay.setBackgroundColor(barBg); previewOverlay.setClickable(true);
        LinearLayout bar = new LinearLayout(this); bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL); bar.setBackgroundColor(barBg); bar.setPadding(bPad, 0, bPad, 0);
        previewTitleTv = new TextView(this); previewTitleTv.setText(previewPath); previewTitleTv.setTextSize(14);
        previewTitleTv.setSingleLine(true); previewTitleTv.setEllipsize(TextUtils.TruncateAt.END); previewTitleTv.setTextColor(barTx);
        bar.addView(previewTitleTv, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        previewOrientBtn = new Button(this); previewOrientBtn.setText("横屏"); previewOrientBtn.setTextSize(12);
        previewOrientBtn.setTextColor(barTx); previewOrientBtn.setBackgroundColor(Color.TRANSPARENT);
        previewOrientBtn.setMinWidth(0); previewOrientBtn.setMinimumWidth(0); previewOrientBtn.setPadding(bPad, 0, bPad, 0);
        previewOrientBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                previewLandscape = !previewLandscape;
                if (previewOrientBtn != null) previewOrientBtn.setText(previewLandscape ? "竖屏" : "横屏");
                if (museBridge != null) museBridge.setScreenOrientation(previewLandscape ? "landscape" : "portrait");
            }
        });
        HorizontalScrollView actScroll = new HorizontalScrollView(this);
        actScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout actRow = new LinearLayout(this);
        actRow.setOrientation(LinearLayout.HORIZONTAL);
        actRow.setGravity(Gravity.CENTER_VERTICAL);
        actRow.addView(previewOrientBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        Button reloadBtn = new Button(this); reloadBtn.setText("重跑"); reloadBtn.setTextSize(13);
        reloadBtn.setTextColor(barTx); reloadBtn.setBackgroundColor(Color.TRANSPARENT);
        reloadBtn.setMinWidth((int) (48 * den)); reloadBtn.setMinimumWidth((int) (48 * den)); reloadBtn.setPadding(bPad, 0, bPad, 0);
        reloadBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                previewLogs.clear(); previewErrLogs.clear(); refreshPreviewConsoleUi();
                previewNonce = genIsolatedNonce();
                if (previewWebView != null) previewWebView.loadDataWithBaseURL("https://preview.invalid/", buildIsolatedPreviewHtml(previewRawHtml, previewNonce), "text/html", "UTF-8", null);
            }
        });
        actRow.addView(reloadBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        previewFixBtn = new Button(this); previewFixBtn.setText("修复报错"); previewFixBtn.setTextSize(13);
        previewFixBtn.setTextColor(accent); previewFixBtn.setBackgroundColor(Color.TRANSPARENT);
        previewFixBtn.setMinWidth((int) (48 * den)); previewFixBtn.setMinimumWidth((int) (48 * den)); previewFixBtn.setPadding(bPad, 0, bPad, 0);
        previewFixBtn.setVisibility(View.GONE);
        previewFixBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                StringBuilder errSb = new StringBuilder();
                int start = Math.max(0, previewErrLogs.size() - 8);
                for (int i = start; i < previewErrLogs.size(); i++) { if (errSb.length() > 0) errSb.append('\n'); errSb.append(previewErrLogs.get(i)); }
                final String targetPath = previewPath, errs = errSb.toString();
                closeIsolatedNativePreview();
                if (errs.length() > 0 && webView != null) webView.evaluateJavascript("window.__musePreviewFixErrors && window.__musePreviewFixErrors(" + JSONObject.quote(targetPath) + "," + JSONObject.quote(errs) + ")", null);
            }
        });
        actRow.addView(previewFixBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        Button closeBtn = new Button(this); closeBtn.setText("✕"); closeBtn.setContentDescription("关闭预览"); closeBtn.setTextSize(16);
        closeBtn.setTextColor(barTx); closeBtn.setBackgroundColor(Color.TRANSPARENT);
        closeBtn.setMinWidth((int) (48 * den)); closeBtn.setMinimumWidth((int) (48 * den)); closeBtn.setPadding(bPad, 0, bPad, 0);
        closeBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { closeIsolatedNativePreview(); } });
        actRow.addView(closeBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        actScroll.addView(actRow);
        bar.addView(actScroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        previewOverlay.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, barH));
        previewWebView = new WebView(this); previewWebView.setBackgroundColor(night ? BG_DARK : Color.WHITE);
        configureIsolatedWebSettings(previewWebView.getSettings(), true);
        previewWebView.addJavascriptInterface(new PreviewIsolatedSink(), "JzPreviewSink");
        previewWebView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null; if (u == null) return true;
                String s = u.toString(); return !(s.startsWith("https://preview.invalid/") || "about:blank".equals(s));
            }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) { if (handler != null) handler.cancel(); }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) { closeIsolatedNativePreview(); return true; }
        });
        previewWebView.setDownloadListener(new DownloadListener() {
            @Override public void onDownloadStart(String url, String ua, String cd, String mt, long len) {
                if (url == null || url.trim().length() == 0) return;
                String guessed = URLUtil.guessFileName(url, cd, mt);
                if (url.startsWith("data:")) handleIsolatedPreviewDownloadRequest(guessed, mt, url, null);
                else if (MirrorNativeKit.isHttpOrHttpsUrl(url)) Toast.makeText(MainActivity.this, "安全拦截：离线隔离预览沙盒禁止外链下载", Toast.LENGTH_LONG).show();
            }
        });
        previewOverlay.addView(previewWebView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        previewConsoleBox = new LinearLayout(this); previewConsoleBox.setOrientation(LinearLayout.VERTICAL);
        previewConsoleBox.setBackgroundColor(Color.parseColor("#0f172a")); previewConsoleBox.setVisibility(View.GONE);
        LinearLayout conHead = new LinearLayout(this); conHead.setOrientation(LinearLayout.HORIZONTAL);
        conHead.setGravity(Gravity.CENTER_VERTICAL); conHead.setPadding(bPad, (int) (4 * den), bPad, (int) (4 * den));
        TextView conTitle = new TextView(this); conTitle.setText("运行控制台（离线隔离沙盒）"); conTitle.setTextSize(12); conTitle.setTextColor(Color.parseColor("#cbd5e1"));
        conHead.addView(conTitle, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        Button clrBtn = new Button(this); clrBtn.setText("清空"); clrBtn.setContentDescription("清空控制台"); clrBtn.setTextSize(12); clrBtn.setTextColor(Color.parseColor("#cbd5e1"));
        clrBtn.setBackgroundColor(Color.TRANSPARENT); clrBtn.setMinWidth((int) (48 * den)); clrBtn.setMinimumWidth((int) (48 * den)); clrBtn.setMinHeight((int) (36 * den)); clrBtn.setMinimumHeight((int) (36 * den));
        clrBtn.setPadding(bPad, (int) (4 * den), bPad, (int) (4 * den));
        clrBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { previewLogs.clear(); previewErrLogs.clear(); refreshPreviewConsoleUi(); } });
        conHead.addView(clrBtn); previewConsoleBox.addView(conHead);
        previewConsoleScroll = new ScrollView(this); previewConsoleTv = new TextView(this);
        previewConsoleTv.setTextSize(12); previewConsoleTv.setTextColor(Color.parseColor("#e2e8f0")); previewConsoleTv.setPadding(bPad, 0, bPad, bPad);
        previewConsoleScroll.addView(previewConsoleTv);
        previewConsoleBox.addView(previewConsoleScroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (int) (120 * den)));
        previewOverlay.addView(previewConsoleBox, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        rootContainer.addView(previewOverlay, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        previewWebView.loadDataWithBaseURL("https://preview.invalid/", buildIsolatedPreviewHtml(previewRawHtml, previewNonce), "text/html", "UTF-8", null);
    }
    private void closeIsolatedNativePreview() {
        if (pendingPreviewDlToken.length() > 0) {
            /* 确认未答就关预览：作废一次性 token（迟到回调不再保存），并收起 App 内弹层 */
            pendingPreviewDlToken = ""; pendingPreviewDlSave = null; pendingPreviewDlOverlay = null;
            if (webView != null) webView.evaluateJavascript(
                    "window.appConfirmResolve && appConfirmResolve(false)", null);
        }
        if (previewLandscape && museBridge != null) { try { museBridge.setScreenOrientation("portrait"); } catch (Exception ignored) {} }
        previewLandscape = false; previewNonce = "";
        if (previewWebView != null) { safeDestroyWebView(previewWebView); previewWebView = null; }
        if (previewOverlay != null) {
            try { if (previewOverlay.getParent() instanceof ViewGroup) ((ViewGroup) previewOverlay.getParent()).removeView(previewOverlay); } catch (Exception ignored) {}
            previewOverlay = null;
        }
        previewTitleTv = null; previewOrientBtn = null; previewFixBtn = null; previewConsoleBox = null; previewConsoleTv = null; previewConsoleScroll = null;
    }
    private void deliverSandboxEventToMain(final String runId, final JSONObject payload) {
        if (runId == null || payload == null) return;
        final String safeJson = safeJsonObjectPayload(payload.toString());
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) webView.evaluateJavascript("window.__museSandboxEvent && window.__museSandboxEvent(" + JSONObject.quote(runId) + "," + safeJson + ")", null);
            }
        });
    }
    public class SandboxRunnerSink {
        private final boolean isPython;
        SandboxRunnerSink(boolean isPython) { this.isPython = isPython; }
        @JavascriptInterface
        public void onBoot(final String nonce) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!isPython || nonce == null || !nonce.equals(sandboxPyNonce)) return;
                    sandboxPyReady = true;
                    if (sandboxPyQueuedExec != null && sandboxPyWebView != null) {
                        String[] q = sandboxPyQueuedExec; sandboxPyQueuedExec = null;
                        dispatchIsolatedPyExec(q[0], q[1], q[2], q[3], q[4]);
                    }
                }
            });
        }
        @JavascriptInterface
        public void onRunEvent(final String nonce, final String runId, final String payloadJson) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (runId == null || payloadJson == null) return;
                    if (isPython) { if (nonce == null || !nonce.equals(sandboxPyNonce) || !runId.equals(sandboxPyActiveRunId)) return; }
                    else { if (nonce == null || !nonce.equals(sandboxJsNonce) || !runId.equals(sandboxJsActiveRunId)) return; }
                    try {
                        JSONObject ev = new JSONObject(payloadJson);
                        if ("done".equals(ev.optString("type", ""))) {
                            JSONObject cf = ev.optJSONObject("changedFiles");
                            if (cf != null) {
                                JSONObject safeCf = new JSONObject();
                                int cfCnt = 0; long cfBytes = 0L;
                                Iterator<String> cIt = cf.keys();
                                while (cIt.hasNext() && cfCnt < 25) {
                                    String k = cIt.next();
                                    String v = cf.optString(k, "");
                                    if (k != null && k.length() > 0 && k.length() <= 240 && !k.contains("..") && v.length() <= 524288 && (cfBytes + v.length()) <= 2097152L) {
                                        safeCf.put(k, v); cfCnt++; cfBytes += v.length();
                                    }
                                }
                                ev.put("changedFiles", safeCf);
                            }
                            JSONArray df = ev.optJSONArray("deletedFiles");
                            if (df != null && df.length() > 25) {
                                JSONArray safeDf = new JSONArray();
                                for (int di = 0; di < 25; di++) safeDf.put(df.optString(di, ""));
                                ev.put("deletedFiles", safeDf);
                            }
                            if (isPython) {
                                if (sandboxPyWatchdog != null) {
                                    uiHandler.removeCallbacks(sandboxPyWatchdog);
                                    sandboxPyWatchdog = null;
                                }
                                sandboxPyActiveRunId = null;
                                if (sandboxPyQueuedExec != null && sandboxPyWebView != null && sandboxPyReady) {
                                    String[] nextQ = sandboxPyQueuedExec;
                                    sandboxPyQueuedExec = null;
                                    armSandboxWatchdogs(nextQ[0], true);
                                    dispatchIsolatedPyExec(nextQ[0], nextQ[1], nextQ[2], nextQ[3], nextQ[4]);
                                }
                            } else {
                                sandboxJsActiveRunId = null;
                                destroyIsolatedJsSandbox();
                            }
                        }
                        deliverSandboxEventToMain(runId, ev);
                    } catch (Exception ignored) {}
                }
            });
        }
    }
    private void deliverSandboxTerminal(String runId, int exitCode, String stderr,
                                        boolean cancelled, boolean timeout) {
        if (runId == null) return;
        try {
            JSONObject err = new JSONObject();
            err.put("type", "done");
            err.put("ok", false);
            err.put("exitCode", exitCode);
            err.put("stdout", "");
            err.put("stderr", stderr);
            err.put("changedFiles", new JSONObject());
            err.put("deletedFiles", new JSONArray());
            if (cancelled) err.put("cancelled", true);
            if (timeout) err.put("timeout", true);
            deliverSandboxEventToMain(runId, err);
        } catch (Exception ignored) {}
    }
    private void destroyIsolatedJsSandbox() {
        if (sandboxJsWatchdog != null) {
            uiHandler.removeCallbacks(sandboxJsWatchdog);
            sandboxJsWatchdog = null;
        }
        sandboxJsNonce = ""; sandboxJsActiveRunId = null;
        if (sandboxJsWebView != null) { safeDestroyWebView(sandboxJsWebView); sandboxJsWebView = null; }
    }
    private void destroyIsolatedPySandbox() {
        if (sandboxPyWatchdog != null) {
            uiHandler.removeCallbacks(sandboxPyWatchdog);
            sandboxPyWatchdog = null;
        }
        sandboxPyNonce = ""; sandboxPyReady = false; sandboxPyActiveRunId = null; sandboxPyQueuedExec = null;
        if (sandboxPyWebView != null) { safeDestroyWebView(sandboxPyWebView); sandboxPyWebView = null; }
    }
    private void cancelIsolatedSandboxRun(String runId) {
        if (runId == null) return;
        if (runId.equals(sandboxJsActiveRunId)) {
            destroyIsolatedJsSandbox();
            deliverSandboxTerminal(runId, 130, "已取消", true, false);
        }
        if (runId.equals(sandboxPyActiveRunId)
                || (sandboxPyQueuedExec != null && runId.equals(sandboxPyQueuedExec[0]))) {
            destroyIsolatedPySandbox();
            deliverSandboxTerminal(runId, 130, "已取消", true, false);
        }
    }
    private void armSandboxWatchdogs(final String runId, final boolean isPython) {
        Runnable wd = new Runnable() {
            @Override public void run() {
                if (isPython) {
                    boolean match = runId.equals(sandboxPyActiveRunId)
                            || (sandboxPyQueuedExec != null && runId.equals(sandboxPyQueuedExec[0]));
                    if (!match) return;
                    destroyIsolatedPySandbox();
                    deliverSandboxTerminal(runId, 124, "执行超时（90s），已终止", false, true);
                } else {
                    if (!runId.equals(sandboxJsActiveRunId)) return;
                    destroyIsolatedJsSandbox();
                    deliverSandboxTerminal(runId, 124, "执行超时（30s），已终止", false, true);
                }
            }
        };
        if (isPython) {
            sandboxPyWatchdog = wd;
            uiHandler.postDelayed(wd, 90000L);
        } else {
            sandboxJsWatchdog = wd;
            uiHandler.postDelayed(wd, 30000L);
        }
    }
    private void startIsolatedJsSandbox(final String runId, final String code, final String entryPath, final String filesJson, final String argsJson) {
        String oldJsRunId = sandboxJsActiveRunId;
        destroyIsolatedJsSandbox();
        if (oldJsRunId != null && !oldJsRunId.equals(runId)) {
            deliverSandboxTerminal(oldJsRunId, 130, "已被新的运行取代", true, false);
        }
        if (offscreenHost == null) {
            try { JSONObject err = new JSONObject(); err.put("type", "done"); err.put("ok", false); err.put("exitCode", 1); err.put("stderr", "沙盒宿主未就绪"); deliverSandboxEventToMain(runId, err); } catch (Exception ignored) {}
            return;
        }
        final String nonce = genIsolatedNonce(); sandboxJsNonce = nonce; sandboxJsActiveRunId = runId;
        armSandboxWatchdogs(runId, false);
        final WebView wv = new WebView(this);
        configureIsolatedWebSettings(wv.getSettings(), true);
        wv.addJavascriptInterface(new SandboxRunnerSink(false), "JzSandboxSink");
        wv.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (wv == sandboxJsWebView) {
                    String rid = sandboxJsActiveRunId; destroyIsolatedJsSandbox();
                    if (rid != null) { try { JSONObject err = new JSONObject(); err.put("type", "done"); err.put("ok", false); err.put("exitCode", 1); err.put("stderr", "JS 沙盒渲染进程退出"); deliverSandboxEventToMain(rid, err); } catch (Exception ignored) {} }
                }
                return true;
            }
        });
        sandboxJsWebView = wv; offscreenHost.addView(wv, new FrameLayout.LayoutParams(1, 1));
        String safeFiles = escapeInlineScriptLiteral((filesJson != null && filesJson.trim().startsWith("{")) ? safeJsonObjectPayload(filesJson) : "{}");
        String safeArgs = "[]"; try { safeArgs = escapeInlineScriptLiteral(new JSONArray(argsJson == null ? "[]" : argsJson).toString()); } catch (Exception ignored) {}
        String safeCodeLit = escapeInlineScriptLiteral(JSONObject.quote(code == null ? "" : code));
        String safeEntryLit = escapeInlineScriptLiteral(JSONObject.quote(entryPath == null ? "main.js" : entryPath));
        String html = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><script>(async function(){"
                + "var _SINK=window.JzSandboxSink,_JSTR=JSON.stringify,_OKEYS=Object.keys,_HAS=Object.prototype.hasOwnProperty;try{delete window.JzSandboxSink;window.JzSandboxSink=undefined;}catch(e){}"
                + "var N=" + JSONObject.quote(nonce) + ",runId=" + JSONObject.quote(runId) + ";"
                + "var code=" + safeCodeLit + ",entryPath=" + safeEntryLit + ";"
                + "var files=Object.assign(Object.create(null)," + safeFiles + "),orig=Object.assign(Object.create(null),files),args=" + safeArgs + ";var out=[],err=[],exitCode=0;"
                + "function emit(o){try{if(_SINK)_SINK.onRunEvent(N,runId,_JSTR(o));}catch(e){}}"
                + "function fmt(a){return Array.prototype.map.call(a,function(x){if(x instanceof Error)return x.stack||x.message;if(typeof x==='object'&&x!==null){try{return JSON.stringify(x,null,2)}catch(e){return String(x)}}return String(x)}).join(' ');}"
                + "function log(s,t){(s==='stderr'?err:out).push(t);emit({type:'log',stream:s,text:t+'\\n'});}"
                + "var console={log:function(){log('stdout',fmt(arguments))},info:function(){log('stdout',fmt(arguments))},warn:function(){log('stderr',fmt(arguments))},error:function(){log('stderr',fmt(arguments))},dir:function(x){log('stdout',fmt([x]))},table:function(x){log('stdout',fmt([x]))}};"
                + "function normP(p){var s=String(p||'').replace(/\\\\/g,'/').replace(/^\\/workspace\\//,'').replace(/^\\.\\//,'').replace(/^\\//,'');var parts=[],segs=s.split('/');for(var i=0;i<segs.length;i++){if(!segs[i]||segs[i]==='.')continue;if(segs[i]==='..')parts.pop();else parts.push(segs[i]);}return parts.join('/');}"
                + "var pathMod={sep:'/',join:function(){return normP(Array.prototype.join.call(arguments,'/'))},resolve:function(){return '/workspace/'+normP(Array.prototype.join.call(arguments,'/'))},dirname:function(p){var n=normP(p),i=n.lastIndexOf('/');return i<0?'.':n.slice(0,i)},basename:function(p,ext){var n=normP(p),b=n.slice(n.lastIndexOf('/')+1);return(ext&&b.endsWith(ext))?b.slice(0,-ext.length):b},extname:function(p){var b=pathMod.basename(p),i=b.lastIndexOf('.');return i>0?b.slice(i):''},normalize:normP};"
                + "var fsMod={readFileSync:function(p){var k=normP(p);if(!(k in files))throw new Error('ENOENT: no such file: '+p);return files[k];},writeFileSync:function(p,d){files[normP(p)]=String(d==null?'':d);},appendFileSync:function(p,d){var k=normP(p);files[k]=(files[k]||'')+String(d==null?'':d);},existsSync:function(p){var k=normP(p);return(k in files)||Object.keys(files).some(function(x){return x.indexOf(k+'/')===0});},readdirSync:function(p){var k=normP(p),pre=k?(k+'/'):'',set={};Object.keys(files).forEach(function(x){if(!pre||x.indexOf(pre)===0){var rest=x.slice(pre.length);if(rest)set[rest.split('/')[0]]=1;}});return Object.keys(set);},unlinkSync:function(p){delete files[normP(p)];},mkdirSync:function(){},statSync:function(p){var k=normP(p),isF=(k in files);return{isFile:function(){return isF},isDirectory:function(){return !isF},size:isF?files[k].length:0};}};"
                + "fsMod.promises={readFile:async function(p){return fsMod.readFileSync(p)},writeFile:async function(p,d){fsMod.writeFileSync(p,d)},appendFile:async function(p,d){fsMod.appendFileSync(p,d)},readdir:async function(p){return fsMod.readdirSync(p)},unlink:async function(p){fsMod.unlinkSync(p)},mkdir:async function(){}};"
                + "var Buffer={from:function(v,enc){if(enc==='base64')return atob(String(v));return String(v);},isBuffer:function(){return false;},alloc:function(n){return new Uint8Array(n);}};"
                + "var process={argv:['node',entryPath].concat(args),env:{NODE_ENV:'development'},platform:'android',version:'v20.18.0-jz',cwd:function(){return '/workspace'},exit:function(c){exitCode=Number(c)||0;throw{__jzExit:true};}};"
                + "var modCache={};"
                + "function require(id){var clean=String(id||'').replace(/^node:/,'');if(clean==='fs')return fsMod;if(clean==='fs/promises')return fsMod.promises;if(clean==='path')return pathMod;if(clean==='os')return{EOL:'\\n',platform:function(){return 'android'},tmpdir:function(){return '/tmp'}};if(clean==='assert'){var asrt=function(c,msg){if(!c)throw new Error(msg||'AssertionError');};asrt.strictEqual=function(a,b,msg){if(a!==b)throw new Error(msg||('Expected '+a+' === '+b));};asrt.deepStrictEqual=function(a,b,msg){if(JSON.stringify(a)!==JSON.stringify(b))throw new Error(msg||'deepStrictEqual failed');};return asrt;}if(clean==='crypto')return{randomUUID:function(){return(crypto&&crypto.randomUUID)?crypto.randomUUID():String(Math.random()).slice(2)}};if(clean==='url')return{URL:URL,URLSearchParams:URLSearchParams};var base=normP(clean),cands=[base,base+'.js',base+'.json',base+'/index.js'];for(var i=0;i<cands.length;i++){var k=cands[i];if(k in files){if(modCache[k])return modCache[k].exports;if(k.endsWith('.json')){var jo=JSON.parse(files[k]);modCache[k]={exports:jo};return jo;}var mod={exports:{}};modCache[k]=mod;(new Function('require','module','exports','__filename','__dirname','console','process','Buffer',files[k]))(require,mod,mod.exports,'/workspace/'+k,'/workspace/'+pathMod.dirname(k),console,process,Buffer);return mod.exports;}}throw new Error('内置 V8 运行时未找到模块: '+id);}"
                + "try{var fn=new Function('require','console','process','Buffer','__filename','__dirname','return (async function(){\\n'+code+'\\n})();');await fn(require,console,process,Buffer,'/workspace/'+entryPath,'/workspace');}catch(e){if(!(e&&e.__jzExit)){exitCode=1;log('stderr',(e&&e.stack)?e.stack:String(e));}}"
                + "var changed={},deleted=[];_OKEYS(files).forEach(function(k){if(!_HAS.call(orig,k)||orig[k]!==files[k])changed[k]=files[k];});_OKEYS(orig).forEach(function(k){if(!_HAS.call(files,k))deleted.push(k);});"
                + "emit({type:'done',ok:exitCode===0,exitCode:exitCode,stdout:out.join('\\n'),stderr:err.join('\\n'),changedFiles:changed,deletedFiles:deleted});"
                + "})();</script></head><body></body></html>";
        wv.loadDataWithBaseURL("https://js-sandbox.invalid/", html, "text/html", "UTF-8", null);
    }
    private void startIsolatedPySandbox(final String runId, final String code, final String entryPath, final String filesJson, final String argsJson) {
        String oldPyRunId = sandboxPyActiveRunId != null ? sandboxPyActiveRunId
                : (sandboxPyQueuedExec != null ? sandboxPyQueuedExec[0] : null);
        if (offscreenHost == null) {
            destroyIsolatedPySandbox();
            if (oldPyRunId != null && !oldPyRunId.equals(runId)) {
                deliverSandboxTerminal(oldPyRunId, 130, "已被新的运行取代", true, false);
            }
            try { JSONObject err = new JSONObject(); err.put("type", "done"); err.put("ok", false); err.put("exitCode", 1); err.put("stderr", "Python 沙盒宿主未就绪"); deliverSandboxEventToMain(runId, err); } catch (Exception ignored) {}
            return;
        }
        // Always recreate a fresh isolated Pyodide WebView per run so untrusted Python
        // cannot poison window.__jzExecPy / py.globals across runs via `import js`.
        destroyIsolatedPySandbox();
        if (oldPyRunId != null && !oldPyRunId.equals(runId)) {
            deliverSandboxTerminal(oldPyRunId, 130, "已被新的运行取代", true, false);
        }
        armSandboxWatchdogs(runId, true);
        sandboxPyQueuedExec = new String[]{runId, code, entryPath, filesJson, argsJson};
        final String nonce = genIsolatedNonce(); sandboxPyNonce = nonce; sandboxPyReady = false;
        final WebView wv = new WebView(this);
        configureIsolatedWebSettings(wv.getSettings(), false);
        wv.addJavascriptInterface(new SandboxRunnerSink(true), "JzSandboxSink");
        wv.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                if (u == null) return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
                String sch = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
                String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.US);
                String path = u.getPath() == null ? "" : u.getPath();
                String rawPath = u.getEncodedPath() == null ? "" : u.getEncodedPath().toLowerCase(Locale.US);
                boolean badPath = rawPath.contains("..") || rawPath.contains("%2e") || rawPath.contains("%2f") || rawPath.contains("\\");
                int port = u.getPort();
                boolean portOk = (port == -1 || port == 443);
                boolean allow = !badPath && "https".equals(sch) && portOk && (
                        "py-sandbox.invalid".equals(host)
                        || (("cdn.jsdelivr.net".equals(host) || "fastly.jsdelivr.net".equals(host)) && path.startsWith("/pyodide/v0.26.4/"))
                        || ("unpkg.com".equals(host) && path.startsWith("/pyodide@0.26.4/")));
                if (allow) return super.shouldInterceptRequest(view, request);
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Sandbox Network Blocked", null, new ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) { if (handler != null) handler.cancel(); }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (wv == sandboxPyWebView) {
                    String rid = sandboxPyActiveRunId != null ? sandboxPyActiveRunId
                            : (sandboxPyQueuedExec != null ? sandboxPyQueuedExec[0] : null);
                    destroyIsolatedPySandbox();
                    if (rid != null) { try { JSONObject err = new JSONObject(); err.put("type", "done"); err.put("ok", false); err.put("exitCode", 1); err.put("stderr", "Python 沙盒渲染进程退出"); deliverSandboxEventToMain(rid, err); } catch (Exception ignored) {} }
                }
                return true;
            }
        });
        sandboxPyWebView = wv; offscreenHost.addView(wv, new FrameLayout.LayoutParams(1, 1));
        String html = "<!DOCTYPE html><html><head><meta charset=\"utf-8\">"
                + "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://fastly.jsdelivr.net https://unpkg.com; connect-src https://cdn.jsdelivr.net https://fastly.jsdelivr.net https://unpkg.com; worker-src blob:; child-src 'none';\">"
                + "<script>(function(){"
                + "var _SINK=window.JzSandboxSink,_JSTR=JSON.stringify,_OKEYS=Object.keys;try{delete window.JzSandboxSink;window.JzSandboxSink=undefined;}catch(e){}"
                + "var N=" + JSONObject.quote(nonce) + ",pyodideInstance=null,pyLoading=null;"
                + "var CDNS=['https://cdn.jsdelivr.net/pyodide/v0.26.4/full/','https://fastly.jsdelivr.net/pyodide/v0.26.4/full/','https://unpkg.com/pyodide@0.26.4/'];"
                + "function loadScript(u){return new Promise(function(res,rej){var s=document.createElement('script');s.src=u;s.onload=res;s.onerror=function(){rej(new Error('加载失败: '+u))};document.head.appendChild(s);});}"
                + "async function getPyodide(logFn){if(pyodideInstance)return pyodideInstance;if(pyLoading)return await pyLoading;pyLoading=(async function(){var lastErr=null;for(var i=0;i<CDNS.length;i++){try{logFn('stdout','[Python 3.12 物理隔离引擎] 正在初始化运行时（首次需联网加载，后续秒开）…\\n');if(typeof loadPyodide!=='function')await loadScript(CDNS[i]+'pyodide.js');var py=await loadPyodide({indexURL:CDNS[i]});pyodideInstance=py;return py;}catch(e){lastErr=e;}}pyLoading=null;throw lastErr||new Error('Python 运行时加载失败，请检查网络连接');})();return await pyLoading;}"
                + "window.__jzExecPy=async function(m){"
                + "var runId=m.runId,out=[],err=[],exitCode=0;"
                + "function emit(o){try{if(_SINK)_SINK.onRunEvent(N,runId,_JSTR(o));}catch(e){}}"
                + "function emitLog(st,tx){(st==='stderr'?err:out).push(tx);emit({type:'log',stream:st,text:tx});}"
                + "try{var py=await getPyodide(emitLog);"
                + "py.setStdout({batched:function(s){emitLog('stdout',s+'\\n')}});py.setStderr({batched:function(s){emitLog('stderr',s+'\\n')}});"
                + "var files=m.files||{},orig=Object.assign({},files);"
                + "py.globals.set('__jz_files_json',JSON.stringify(files));py.globals.set('__jz_entry',String(m.entryPath||'main.py'));py.globals.set('__jz_args_json',JSON.stringify(m.args||[]));py.globals.set('__jz_code',String(m.code||''));"
                + "await py.runPythonAsync('import os,sys,json,shutil\\nroot=os.path.realpath(\"/workspace\")\\nif os.path.exists(root): shutil.rmtree(root)\\nos.makedirs(root,exist_ok=True)\\nfor p,c in json.loads(__jz_files_json).items():\\n p2=str(p or \"\").replace(\"\\\\\",\"/\").lstrip(\"/\")\\n full=os.path.realpath(os.path.join(root,p2))\\n if not (full==root or full.startswith(root+os.sep)): continue\\n os.makedirs(os.path.dirname(full),exist_ok=True)\\n with open(full,\"w\",encoding=\"utf-8\") as f: f.write(c)\\nos.chdir(root)\\nif root not in sys.path: sys.path.insert(0,root)\\nsys.argv=[__jz_entry]+json.loads(__jz_args_json)\\n');"
                + "try{await py.loadPackagesFromImports(String(m.code||''));}catch(ePkg){}"
                + "try{await py.runPythonAsync(String(m.code||''));}catch(pyErr){exitCode=1;emitLog('stderr',String(pyErr)+'\\n');}"
                + "var afterJson=await py.runPythonAsync('import os,json\\nout={}\\nfor dp,_,fns in os.walk(\"/workspace\"):\\n for fn in fns:\\n  full=os.path.join(dp,fn)\\n  rel=os.path.relpath(full,\"/workspace\").replace(\"\\\\\\\\\",\"/\")\\n  try:\\n   if os.path.getsize(full)<=524288:\\n    with open(full,\"r\",encoding=\"utf-8\") as f: out[rel]=f.read()\\n  except Exception: pass\\njson.dumps(out)\\n');"
                + "var after=JSON.parse(afterJson||'{}'),changed={},deleted=[];"
                + "Object.keys(after).forEach(function(k){if(!(k in orig)||orig[k]!==after[k])changed[k]=after[k];});"
                + "Object.keys(orig).forEach(function(k){if(!(k in after))deleted.push(k);});"
                + "emit({type:'done',ok:exitCode===0,exitCode:exitCode,stdout:out.join(''),stderr:err.join(''),changedFiles:changed,deletedFiles:deleted});"
                + "}catch(e){emit({type:'done',ok:false,exitCode:1,stdout:out.join(''),stderr:err.join('')+String(e),changedFiles:{},deletedFiles:[]});}"
                + "};try{if(_SINK)_SINK.onBoot(N);}catch(e){}"
                + "})();</script></head><body></body></html>";
        wv.loadDataWithBaseURL("https://py-sandbox.invalid/", html, "text/html", "UTF-8", null);
    }
    private void dispatchIsolatedPyExec(String runId, String code, String entryPath, String filesJson, String argsJson) {
        if (sandboxPyWebView == null) return;
        sandboxPyActiveRunId = runId;
        try {
            JSONObject payload = new JSONObject();
            payload.put("runId", runId); payload.put("code", code == null ? "" : code);
            payload.put("entryPath", entryPath == null ? "main.py" : entryPath);
            payload.put("files", (filesJson != null && filesJson.trim().startsWith("{")) ? new JSONObject(filesJson) : new JSONObject());
            payload.put("args", (argsJson != null && argsJson.trim().startsWith("[")) ? new JSONArray(argsJson) : new JSONArray());
            sandboxPyWebView.evaluateJavascript("window.__jzExecPy && window.__jzExecPy(" + safeJsonObjectPayload(payload.toString()) + ")", null);
        } catch (Exception e) {
            destroyIsolatedPySandbox();
            try { JSONObject err = new JSONObject(); err.put("type", "done"); err.put("ok", false); err.put("exitCode", 1); err.put("stderr", String.valueOf(e)); deliverSandboxEventToMain(runId, err); } catch (Exception ignored) {}
        }
    }

    private void runWithDownloadStoragePerm(final Runnable onGranted, final Runnable onDenied) {
        if (onGranted == null) return;
        if (Build.VERSION.SDK_INT >= 29) {
            onGranted.run();
            return;
        }
        try {
            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED) {
                onGranted.run();
                return;
            }
            pendingStorageQueue.add(new Runnable[]{onGranted, onDenied});
            if (storagePermRequesting.compareAndSet(false, true)) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        try {
                            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE_PERM);
                        } catch (Exception e) {
                            storagePermRequesting.set(false);
                            Runnable[] pair;
                            while ((pair = pendingStorageQueue.poll()) != null) {
                                if (pair[1] != null) pair[1].run();
                            }
                        }
                    }
                });
            }
        } catch (Exception e) {
            onGranted.run();
        }
    }

    private void openUrlInSystemBrowser(String url) {
        if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            try {
                Intent fallback = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(Intent.createChooser(fallback, "选择浏览器打开"));
            } catch (Exception ignored) {
                Toast.makeText(MainActivity.this, "未找到可用的手机浏览器", Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Toast.makeText(MainActivity.this, "打开链接失败", Toast.LENGTH_SHORT).show();
        }
    }

    private void deliverStreamEvent(final String fnName, final String streamId, final JSONObject payload) {
        final String safe = safeJsonObjectPayload(payload != null ? payload.toString() : "{}");
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) webView.evaluateJavascript("window." + fnName + " && window." + fnName + "(" + JSONObject.quote(streamId) + ", " + safe + ")", null);
            }
        });
    }

    private void deliverUpdateProgress(final String callbackId, final JSONObject payload) {
        final String safe = safeJsonObjectPayload(payload != null ? payload.toString() : "{}");
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window.__museUpdateProgress && window.__museUpdateProgress("
                                    + JSONObject.quote(callbackId) + ", " + safe + ")",
                            null);
                }
            }
        });
    }

    private static boolean isSafeApkDownloadUrl(String url) {
        if (url == null || url.trim().length() == 0) return false;
        String s = url.trim();
        if (!MirrorNativeKit.isHttpOrHttpsUrl(s)) return false;
        try {
            Uri u = Uri.parse(s);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
            if ("https".equals(scheme)) {
                if (u.getUserInfo() != null && u.getUserInfo().length() > 0) return false;
                String h = u.getHost();
                if (h == null || h.length() == 0 || WorkspaceKit.isDisallowedHostLiteral(h)) return false;
                return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    private static String bytesToHex(byte[] bytes) {
        if (bytes == null) return "";
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            int v = b & 0xFF;
            if (v < 16) sb.append('0');
            sb.append(Integer.toHexString(v));
        }
        return sb.toString();
    }

    /** J-17: full signer set (all APK contents signers, or the whole
     *  rotation certificate history), SHA-256 hex set. Update verification
     *  requires set equality, not just the first certificate. */
    @SuppressWarnings("deprecation")
    private java.util.TreeSet<String> extractCertSha256Set(PackageInfo pi) {
        java.util.TreeSet<String> out = new java.util.TreeSet<String>();
        if (pi == null) return out;
        try {
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= 28 && pi.signingInfo != null) {
                sigs = pi.signingInfo.hasMultipleSigners()
                        ? pi.signingInfo.getApkContentsSigners()
                        : pi.signingInfo.getSigningCertificateHistory();
            }
            if ((sigs == null || sigs.length == 0) && pi.signatures != null) {
                sigs = pi.signatures;
            }
            if (sigs != null) {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                for (Signature sg : sigs) {
                    if (sg != null) out.add(bytesToHex(md.digest(sg.toByteArray())));
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    private String extractCertSha256(PackageInfo pi) {
        java.util.TreeSet<String> set = extractCertSha256Set(pi);
        return set.isEmpty() ? "" : set.first();
    }

    private java.util.TreeSet<String> getInstalledSigningSha256Set() {
        try {
            int flags = Build.VERSION.SDK_INT >= 28
                    ? (PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES)
                    : PackageManager.GET_SIGNATURES;
            PackageInfo cur = getPackageManager().getPackageInfo(getPackageName(), flags);
            return extractCertSha256Set(cur);
        } catch (Exception ignored) {}
        return new java.util.TreeSet<String>();
    }

    @SuppressWarnings("deprecation")
    private long getCurrentInstalledVersionCode() {
        try {
            PackageInfo cur = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (cur != null) {
                return Build.VERSION.SDK_INT >= 28 ? cur.getLongVersionCode() : cur.versionCode;
            }
        } catch (Exception ignored) {}
        return 4104L;
    }

    @SuppressWarnings("deprecation")
    private String getInstalledSigningSha256() {
        try {
            int flags = Build.VERSION.SDK_INT >= 28
                    ? (PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES)
                    : PackageManager.GET_SIGNATURES;
            PackageInfo cur = getPackageManager().getPackageInfo(getPackageName(), flags);
            return extractCertSha256(cur);
        } catch (Exception ignored) {}
        return "";
    }

    @SuppressWarnings("deprecation")
    private JSONObject verifyDownloadedApkFile(File apkFile) {
        JSONObject res = new JSONObject();
        try {
            res.put("valid", false);
            if (apkFile == null || !apkFile.exists() || !apkFile.isFile() || apkFile.length() < 65536L) {
                res.put("error", "安装包文件不完整或不存在");
                return res;
            }
            // Verify ZIP magic header (PK\x03\x04)
            byte[] magic = new byte[4];
            java.io.FileInputStream fis = new java.io.FileInputStream(apkFile);
            int readN;
            try { readN = fis.read(magic); } finally { try { fis.close(); } catch (Exception ignored) {} }
            if (readN < 4 || magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04) {
                res.put("error", "下载的文件不是有效的 APK 安装包");
                return res;
            }
            int flags = Build.VERSION.SDK_INT >= 28
                    ? (PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES)
                    : PackageManager.GET_SIGNATURES;
            PackageInfo pi = getPackageManager().getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            if (pi == null) {
                res.put("error", "无法解析安装包结构（可能已损坏）");
                return res;
            }
            if (!getPackageName().equals(pi.packageName)) {
                res.put("error", "安装包包名不匹配（" + String.valueOf(pi.packageName) + "），已拦截");
                return res;
            }
            java.util.TreeSet<String> installedSigs = getInstalledSigningSha256Set();
            java.util.TreeSet<String> archiveSigs = extractCertSha256Set(pi);
            if (installedSigs.isEmpty() || archiveSigs.isEmpty() || !installedSigs.equals(archiveSigs)) {
                res.put("error", "安装包签名证书校验失败或与当前应用不一致，已拦截安装");
                return res;
            }
            long vc = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            res.put("valid", true);
            res.put("versionName", pi.versionName == null ? "" : pi.versionName);
            res.put("versionCode", vc);
            res.put("size", apkFile.length());
        } catch (Exception e) {
            try {
                res.put("valid", false);
                res.put("error", "校验安装包失败: " + MirrorNativeKit.formatThrowableBrief(e));
            } catch (Exception ignored) {}
        }
        return res;
    }

    private JSONObject inspectDownloadedApkJson() {
        JSONObject out = new JSONObject();
        try {
            File apk = ApkUpdateProvider.getApkFile(this);
            if (!apk.exists() || !apk.isFile()) {
                out.put("exists", false);
                out.put("valid", false);
                return out;
            }
            JSONObject v = verifyDownloadedApkFile(apk);
            long curVc = getCurrentInstalledVersionCode();
            long apkVc = v.optLong("versionCode", 0L);
            if (!v.optBoolean("valid", false) || (apkVc > 0L && apkVc <= curVc)) {
                try { apk.delete(); } catch (Exception ignored) {}
                out.put("exists", false);
                out.put("valid", false);
                return out;
            }
            out.put("exists", true);
            out.put("valid", true);
            out.put("versionName", v.optString("versionName", ""));
            out.put("versionCode", apkVc);
            out.put("size", apk.length());
        } catch (Exception ignored) {}
        return out;
    }

    private void cleanupStaleDownloadedApk() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    File part = ApkUpdateProvider.getPartFile(MainActivity.this);
                    if (part.exists()) part.delete();
                    inspectDownloadedApkJson();
                } catch (Exception ignored) {}
            }
        }).start();
    }

    private void cancelApkDownloadInternal() {
        ApkUpdateProvider.revokeUpdateGrant(this);
        apkDlCancelled.set(true);
        apkDlSeq.incrementAndGet();
        pendingInstallCb = null;
        pendingInstallSeq = -1;
        RustCoreBridge.cancelApkDownload("");
    }

    private void runApkDownloadAndInstall(final String startUrl, final String expectedSha256, final String cbId, final int mySeq) {
        File partFile = new File(ApkUpdateProvider.getUpdateDir(this), "update-" + mySeq + ".tmp.apk");
        File apkFile = ApkUpdateProvider.getApkFile(this);
        boolean promoted = false;
        try {
            if (partFile.exists()) partFile.delete();
            JSONObject startMsg = new JSONObject();
            startMsg.put("phase", "connecting");
            startMsg.put("loaded", 0);
            startMsg.put("total", 0);
            startMsg.put("pct", 0);
            deliverUpdateProgress(cbId, startMsg);

            if (!RustCoreBridge.isAvailable()) {
                throw new Exception("Rust 核心库未加载，无法执行安全更新下载");
            }
            JSONObject rDl = RustCoreBridge.downloadApkWithProgress(
                    this, "apk-" + mySeq, startUrl, partFile.getAbsolutePath(),
                    webUa, MAX_APK_BYTES, new RustCoreBridge.ProgressCallback() {
                        @Override
                        public void onProgress(String progressJson) {
                            if (apkDlCancelled.get() || apkDlSeq.get() != mySeq) return;
                            try {
                                deliverUpdateProgress(cbId, new JSONObject(progressJson));
                            } catch (Exception ignoredProg) {}
                        }
                    });
            if (rDl.optBoolean("cancelled", false) || apkDlCancelled.get() || apkDlSeq.get() != mySeq) {
                JSONObject cMsg = new JSONObject();
                cMsg.put("phase", "cancelled");
                deliverUpdateProgress(cbId, cMsg);
                return;
            }
            if (!rDl.optBoolean("ok", false)) {
                throw new Exception(rDl.optString("error", "更新下载失败"));
            }
            long loaded = rDl.optLong("bytes", partFile.length());
            String actualSha = rDl.optString("sha256", "");
            if (expectedSha256.length() > 0 && (expectedSha256.length() != 64 || !expectedSha256.equalsIgnoreCase(actualSha))) {
                throw new Exception("SHA-256 校验未通过，安装包可能被篡改或下载受损");
            }
            if (expectedSha256 == null || !expectedSha256.trim().matches("^[0-9a-fA-F]{64}$")) {
                throw new Exception("安全拦截：缺少有效的 64 位 SHA-256 校验值，已拒绝安装");
            }
            JSONObject ver = verifyDownloadedApkFile(partFile);
            if (!ver.optBoolean("valid", false)) {
                throw new Exception(ver.optString("error", "安装包完整性或签名校验失败"));
            }
            if (ver.optLong("versionCode", 0L) <= getCurrentInstalledVersionCode()) {
                throw new Exception("安全拦截：安装包版本号 (" + ver.optLong("versionCode", 0L) + ") 不高于当前版本，拒绝降级/覆盖");
            }
            if (apkDlCancelled.get() || apkDlSeq.get() != mySeq) {
                JSONObject cMsg = new JSONObject();
                cMsg.put("phase", "cancelled");
                deliverUpdateProgress(cbId, cMsg);
                return;
            }
            if (apkFile.exists()) apkFile.delete();
            if (!partFile.renameTo(apkFile)) {
                throw new Exception("无法保存下载的安装包");
            }
            promoted = true;
            JSONObject doneProg = new JSONObject();
            doneProg.put("phase", "verified");
            doneProg.put("loaded", loaded);
            doneProg.put("total", loaded);
            doneProg.put("pct", 100);
            doneProg.put("versionName", ver.optString("versionName", ""));
            doneProg.put("versionCode", ver.optLong("versionCode", 0L));
            doneProg.put("sha256", actualSha);
            deliverUpdateProgress(cbId, doneProg);

            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launchVerifiedApkInstaller(cbId, mySeq);
                }
            });
        } catch (Exception e) {
            if (apkDlCancelled.get() || apkDlSeq.get() != mySeq) {
                JSONObject cMsg = new JSONObject();
                try { cMsg.put("phase", "cancelled"); } catch (Exception ignored) {}
                deliverUpdateProgress(cbId, cMsg);
            } else {
                MirrorNativeKit.appendDiagLogEx(this, "WARN", "update", startUrl, 0,
                        "更新包下载失败: " + MirrorNativeKit.formatThrowableBrief(e), false);
                JSONObject err = new JSONObject();
                try {
                    err.put("phase", "error");
                    err.put("error", e.getMessage() != null ? e.getMessage() : "下载失败");
                } catch (Exception ignored) {}
                deliverUpdateProgress(cbId, err);
            }
        } finally {
            if (!promoted && partFile.exists()) {
                try { partFile.delete(); } catch (Exception ignored) {}
            }
        }
    }

    private void launchVerifiedApkInstaller(final String cbId, final int seq) {
        // R-33: a download cancelled after promotion must not launch the
        // installer. seq < 0 is the manual "install downloaded" path.
        if (seq >= 0 && (apkDlCancelled.get() || apkDlSeq.get() != seq)) {
            JSONObject cMsg = new JSONObject();
            try { cMsg.put("phase", "cancelled"); } catch (Exception ignored) {}
            deliverUpdateProgress(cbId, cMsg);
            return;
        }
        File apkFile = ApkUpdateProvider.getApkFile(this);
        JSONObject ver = verifyDownloadedApkFile(apkFile);
        if (!ver.optBoolean("valid", false) || ver.optLong("versionCode", 0L) <= getCurrentInstalledVersionCode()) {
            ApkUpdateProvider.revokeUpdateGrant(this);
            JSONObject err = new JSONObject();
            try {
                err.put("phase", "error");
                err.put("error", ver.optString("error", "未找到有效安装包，请重新下载"));
            } catch (Exception ignored) {}
            deliverUpdateProgress(cbId, err);
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            boolean canInst = false;
            try { canInst = getPackageManager().canRequestPackageInstalls(); } catch (Exception ignored) {}
            if (!canInst) {
                pendingInstallCb = cbId;
                pendingInstallSeq = seq;
                JSONObject needP = new JSONObject();
                try {
                    needP.put("phase", "need_perm");
                    needP.put("versionName", ver.optString("versionName", ""));
                    needP.put("versionCode", ver.optLong("versionCode", 0L));
                } catch (Exception ignored) {}
                deliverUpdateProgress(cbId, needP);
                try {
                    Intent permIntent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName()));
                    startActivityForResult(permIntent, REQ_INSTALL_UNKNOWN_APP);
                } catch (Exception e) {
                    ApkUpdateProvider.revokeUpdateGrant(this);
                    pendingInstallCb = null;
                    pendingInstallSeq = -1;
                    JSONObject err = new JSONObject();
                    try {
                        err.put("phase", "error");
                        err.put("error", "无法打开「安装未知应用」权限设置，请到系统设置手动开启");
                    } catch (Exception ignored) {}
                    deliverUpdateProgress(cbId, err);
                }
                return;
            }
        }
        try {
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(ApkUpdateProvider.APK_URI, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
            // Grant must stay alive while the system installer reads the APK;
            // revoke it when the user comes back to this activity (install
            // cancelled) -- on success this process is replaced anyway.
            installGrantPendingRevoke = true;
            JSONObject inst = new JSONObject();
            inst.put("phase", "installing");
            inst.put("versionName", ver.optString("versionName", ""));
            inst.put("versionCode", ver.optLong("versionCode", 0L));
            deliverUpdateProgress(cbId, inst);
        } catch (Exception e) {
            ApkUpdateProvider.revokeUpdateGrant(this);
            MirrorNativeKit.appendDiagLogEx(this, "ERR", "update", "install", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
            JSONObject err = new JSONObject();
            try {
                err.put("phase", "error");
                err.put("error", "无法拉起系统安装器: " + String.valueOf(e.getMessage()));
            } catch (Exception ignored) {}
            deliverUpdateProgress(cbId, err);
        }
    }

    private String stageVaultFromBackupJson(String plainJson) {
        try {
            long now = System.currentTimeMillis();
            for (Map.Entry<String, Long> ent : stagedVaultTimes.entrySet()) {
                if (now - ent.getValue().longValue() > 120000L) {
                    stagedVaultImports.remove(ent.getKey());
                    stagedVaultTimes.remove(ent.getKey());
                }
            }
            JSONObject root = new JSONObject(plainJson);
            JSONObject vaultObj = root.optJSONObject("vault");
            if (vaultObj != null && vaultObj.length() > 0) {
                String stageId = "vs_" + genNonce();
                stagedVaultImports.put(stageId, vaultObj);
                stagedVaultTimes.put(stageId, now);
                JSONArray keyList = new JSONArray();
                Iterator<String> it = vaultObj.keys();
                while (it.hasNext()) {
                    keyList.put(it.next());
                }
                root.remove("vault");
                root.put("vaultStageId", stageId);
                root.put("vaultKeys", keyList);
                return root.toString();
            }
        } catch (Exception ignored) {}
        return plainJson;
    }

    private static boolean isSensitiveHeaderName(String name) {
        if (name == null) return false;
        String low = name.trim().toLowerCase(Locale.US);
        return "authorization".equals(low) || "proxy-authorization".equals(low)
                || "cookie".equals(low) || "x-api-key".equals(low) || "x-goog-api-key".equals(low)
                || "api-key".equals(low) || "private-token".equals(low) || "x-csrf-token".equals(low)
                || "x-auth-session".equals(low) || "x-auth-token".equals(low)
                || low.contains("token") || low.contains("secret") || low.contains("key");
    }

    private static boolean containsSecretValuePattern(String val) {
        if (val == null || val.length() < 12) return false;
        return val.contains("sk-") || val.contains("Bearer ") || val.contains("bearer ")
                || val.contains("eyJ") || val.contains("ghp_") || val.contains("AIza")
                || val.contains("cr_") || val.contains("ak-");
    }

    private static boolean scanJsonNodeSensitive(Object node, int depth) {
        if (node == null || depth > 12) return false;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            Iterator<String> it = obj.keys();
            while (it.hasNext()) {
                String k = it.next();
                Object v = obj.opt(k);
                if (v == null || v == JSONObject.NULL) continue;
                String kl = k == null ? "" : k.trim().toLowerCase(Locale.US);
                boolean sensKey = "vault".equals(kl) || "cookies".equals(kl) || "cookie".equals(kl)
                        || "cred".equals(kl) || "sensitiveheaders".equals(kl) || "apikey".equals(kl)
                        || "apikeys".equals(kl) || "webtoken".equals(kl) || "webrefresh".equals(kl)
                        || "webaccesstoken".equals(kl) || "password".equals(kl) || "passwd".equals(kl)
                        || "secret".equals(kl) || "authorization".equals(kl) || "x-api-key".equals(kl)
                        || "x-goog-api-key".equals(kl) || "private-token".equals(kl) || "x-auth-token".equals(kl);
                if (sensKey) {
                    if (v instanceof String && ((String) v).trim().length() > 0) return true;
                    if (v instanceof JSONObject && ((JSONObject) v).length() > 0) return true;
                    if (v instanceof JSONArray && ((JSONArray) v).length() > 0) return true;
                }
                if (isSensitiveHeaderName(k) && v instanceof String && ((String) v).trim().length() > 0
                        && !kl.endsWith("key") && !kl.equals("keypage") && !kl.equals("ckpage")
                        && !kl.equals("keystations") && !kl.equals("acctkey")
                        && !kl.equals("vaultkey") && !kl.equals("credkey")) {
                    return true;
                }
                if (scanJsonNodeSensitive(v, depth + 1)) return true;
            }
            return false;
        }
        if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            for (int i = 0; i < arr.length(); i++) {
                if (scanJsonNodeSensitive(arr.opt(i), depth + 1)) return true;
            }
            return false;
        }
        if (node instanceof String) {
            return containsSecretValuePattern((String) node);
        }
        return false;
    }

    private static boolean backupJsonHasSensitiveData(String baseJson) {
        if (baseJson == null || baseJson.trim().length() < 2) return false;
        try {
            return scanJsonNodeSensitive(new JSONObject(baseJson), 0);
        } catch (Exception e) {
            return true;
        }
    }

    private JSONObject enrichBackupJson(String baseJson, boolean includeVault,
                                        String vaultKeysJson, boolean includeCookies) throws Exception {
        JSONObject root = new JSONObject(baseJson == null ? "{}" : baseJson);
        int vaultCount = 0;
        int cookieCount = 0;
        if (includeVault) {
            JSONObject vaultObj = new JSONObject();
            LinkedHashSet<String> keysToRead = new LinkedHashSet<String>();
            if (vaultKeysJson != null && vaultKeysJson.length() > 2) {
                try {
                    JSONArray ka = new JSONArray(vaultKeysJson);
                    for (int i = 0; i < ka.length(); i++) {
                        String k = ka.optString(i, "");
                        if (k != null && VAULT_PW_KEY_RE.matcher(k).matches()) keysToRead.add(k);
                    }
                } catch (Exception ignored) {}
            }
            for (String vk : keysToRead) {
                String plain = vaultRead(vk);
                if (plain != null && plain.length() > 0) {
                    try {
                        vaultObj.put(vk, new JSONObject(plain));
                        vaultCount++;
                    } catch (Exception ignored) {}
                }
            }
            if (vaultCount > 0) root.put("vault", vaultObj);
        }
        if (includeCookies) {
            JSONObject cookiesWrap = new JSONObject();
            JSONObject acctCkObj = new JSONObject();
            JSONObject acctAttrsObj = new JSONObject();
            JSONObject liveCkObj = new JSONObject();
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                try {
                    SharedPreferences sp = getSharedPreferences(ACCT_COOKIE_PREFS, MODE_PRIVATE);
                    Map<String, ?> allC = sp.getAll();
                    if (allC != null) {
                        for (Map.Entry<String, ?> ent : allC.entrySet()) {
                            String k = ent.getKey();
                            Object v = ent.getValue();
                            // Exclude EVERY OAuth snapshot form (per-account,
                            // identity global, legacy global, orphan, clear
                            // tombstone): decrypted OAuth cookies must never
                            // enter a backup export.
                            if (k != null && k.startsWith("ck|") && !k.contains("|__oauth") && v instanceof String && ((String) v).length() > 2) {
                                String dec = MirrorNativeKit.decryptAndMigratePref(MainActivity.this, sp, k, (String) v);
                                if (dec != null && dec.length() > 2) {
                                    acctCkObj.put(k, dec);
                                    cookieCount++;
                                    // J-30/J-45: export attribute table too.
                                    String aKey = "cka|" + k.substring(3);
                                    String aRaw = sp.getString(aKey, null);
                                    String aDec = MirrorNativeKit.decryptAndMigratePref(
                                            MainActivity.this, sp, aKey, aRaw);
                                    if (aDec != null && aDec.length() > 2) acctAttrsObj.put(k, aDec);
                                }
                            }
                        }
                    }
                } catch (Exception ignored) {}
            }
            try {
                JSONArray stArr = root.optJSONArray("stations");
                if (stArr != null) {
                    CookieManager cm = CookieManager.getInstance();
                    cm.flush();
                    LinkedHashSet<String> orgs = new LinkedHashSet<String>();
                    for (int i = 0; i < stArr.length(); i++) {
                        JSONObject so = stArr.optJSONObject(i);
                        if (so == null) continue;
                        String o1 = originOfUrl(so.optString("siteUrl", ""));
                        if (o1.length() > 0) orgs.add(o1);
                        String o2 = originOfUrl(so.optString("apiHost", ""));
                        if (o2.length() > 0) orgs.add(o2);
                    }
                    for (String org : orgs) {
                        boolean oauthOrg = false;
                        for (String oo : OAUTH_COOKIE_ORIGINS) if (oo.equals(org)) { oauthOrg = true; break; }
                        if (oauthOrg) continue; // live OAuth cookies stay out of backups too
                        String ck = cm.getCookie(org);
                        if (ck != null && ck.length() > 0) {
                            liveCkObj.put(org, ck);
                            cookieCount++;
                        }
                    }
                }
            } catch (Exception ignored) {}
            cookiesWrap.put("acct", acctCkObj);
            cookiesWrap.put("acctAttrs", acctAttrsObj);
            cookiesWrap.put("live", liveCkObj);
            if (cookieCount > 0) root.put("cookies", cookiesWrap);
        }
        root.put("_metaVaultCount", vaultCount);
        root.put("_metaCookieCount", cookieCount);
        return root;
    }

    private void applyFlagSecure() {
        try {
            String lm = MirrorNativeKit.getLockMode(this);
            if ("launch".equals(lm) || "sensitive".equals(lm)) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            } else {
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
        } catch (Exception ignored) {}
    }

    @SuppressWarnings("deprecation")
    private boolean launchDeviceCredentialFallback(final String title, final String subtitle, final String callbackId) {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isDeviceSecure()) {
                Intent i = km.createConfirmDeviceCredentialIntent(title, subtitle);
                if (i != null) {
                    if (pendingBiometricCb != null && !pendingBiometricCb.equals(callbackId)) {
                        if (NATIVE_POLICY_CB.equals(pendingBiometricCb)) {
                            resolveNativePolicyAuth(false, "身份验证被新的请求取代，未开启");
                        } else {
                            deliverBackupResult("__museBiometricResult", pendingBiometricCb, "{\"ok\":false,\"cancelled\":true}");
                        }
                    }
                    pendingBiometricCb = callbackId;
                    startActivityForResult(i, REQ_AUTH_CRED);
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    @SuppressWarnings("deprecation")
    private boolean isDeviceSecureForPolicy() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isDeviceSecure();
        } catch (Exception e) {
            return false;
        }
    }

    private void emitNativePolicyResult(final String kind, final boolean ok, final String error) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (!ok) {
                    Toast.makeText(MainActivity.this,
                            error != null && error.length() > 0 ? error : "已取消开启",
                            Toast.LENGTH_LONG).show();
                }
                if (webView == null) return;
                try {
                    JSONObject o = new JSONObject();
                    o.put("kind", kind);
                    o.put("ok", ok);
                    if (error != null && error.length() > 0) o.put("error", error);
                    webView.evaluateJavascript(
                            "window.__museNativePolicyResult&&window.__museNativePolicyResult("
                                    + o.toString() + ")", null);
                } catch (Exception ignored) {}
            }
        });
    }

    private void resolveNativePolicyAuth(boolean ok, String error) {
        Runnable action = pendingSensitivePolicyAction;
        String kind = pendingSensitivePolicyKind;
        pendingSensitivePolicyAction = null;
        pendingSensitivePolicyKind = null;
        if (action == null) return;
        if (ok) {
            try { action.run(); } catch (Exception ignored) {}
            emitNativePolicyResult(kind, true, null);
        } else {
            emitNativePolicyResult(kind, false,
                    error != null && error.length() > 0 ? error : "身份验证未通过，未开启");
        }
    }

    private void requestSensitivePolicyEnable(final String kind, final String label,
                                              final Runnable action) {
        if (MirrorNativeKit.isSensitiveActionBlockedByLock(this)) {
            emitNativePolicyResult(kind, false, "应用已锁定，未开启" + label);
            return;
        }
        // 高危能力（Shell/Root/控屏）授权严禁复用启动解锁宽限期，必须显式完成独立生物识别确认
        if (!isDeviceSecureForPolicy()) {
            emitNativePolicyResult(kind, false,
                    "设备未设置锁屏密码/指纹，为安全起见未开启" + label + "，请先设置锁屏后再开启");
            return;
        }
        if (pendingSensitivePolicyAction != null || activeBioCancel != null
                || pendingBiometricCb != null) {
            emitNativePolicyResult(kind, false, "已有身份验证进行中，未开启" + label);
            return;
        }
        pendingSensitivePolicyAction = action;
        pendingSensitivePolicyKind = kind;
        runOnUiThread(new Runnable() {
            @Override public void run() {
                startBiometricPrompt("确认开启" + label,
                        "开启后页面脚本可调用该能力，请验证指纹、面容或锁屏密码",
                        NATIVE_POLICY_CB);
            }
        });
    }

    private void startBiometricPrompt(final String title, final String subtitle, final String callbackId) {
        final String t = (title != null && title.length() > 0) ? title : "身份验证";
        final String sub = (subtitle != null && subtitle.length() > 0) ? subtitle : "请验证指纹、面容或锁屏密码";
        if (activeBioCancel != null) {
            try { activeBioCancel.cancel(); } catch (Exception ignored) {}
            activeBioCancel = null;
        }
        if (Build.VERSION.SDK_INT >= 28) {
            try {
                BiometricPrompt.Builder b = new BiometricPrompt.Builder(this)
                        .setTitle(t)
                        .setSubtitle(sub);
                if (Build.VERSION.SDK_INT >= 30) {
                    b.setAllowedAuthenticators(
                            BiometricManager.Authenticators.BIOMETRIC_STRONG
                                    | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
                } else if (Build.VERSION.SDK_INT == 29) {
                    b.setDeviceCredentialAllowed(true);
                } else {
                    b.setNegativeButton("取消", getMainExecutor(), new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            if (NATIVE_POLICY_CB.equals(callbackId)) {
                                resolveNativePolicyAuth(false, "已取消，未开启");
                            } else {
                                deliverBackupResult("__museBiometricResult", callbackId, "{\"ok\":false,\"cancelled\":true}");
                            }
                        }
                    });
                }
                BiometricPrompt bp = b.build();
                CancellationSignal cs = new CancellationSignal();
                activeBioCancel = cs;
                bp.authenticate(cs, getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        if (activeBioCancel == cs) activeBioCancel = null;
                        lastNativeBioAuthAt = System.currentTimeMillis();
                        MirrorNativeKit.setAppLockedRuntime(false);
                        MirrorNativeKit.haptic(MainActivity.this, "success");
                        if (NATIVE_POLICY_CB.equals(callbackId)) {
                            resolveNativePolicyAuth(true, null);
                        } else {
                            deliverBackupResult("__museBiometricResult", callbackId, "{\"ok\":true}");
                        }
                    }
                    @Override
                    public void onAuthenticationError(int errorCode, CharSequence errString) {
                        if (activeBioCancel == cs) activeBioCancel = null;
                        if (Build.VERSION.SDK_INT < 30 && (errorCode == 1 || errorCode == 7 || errorCode == 9
                                || errorCode == 11 || errorCode == 12 || errorCode == 14)) {
                            if (launchDeviceCredentialFallback(t, sub, callbackId)) return;
                        }
                        if (NATIVE_POLICY_CB.equals(callbackId)) {
                            resolveNativePolicyAuth(false,
                                    errString != null ? errString.toString() : "验证取消");
                            return;
                        }
                        JSONObject o = new JSONObject();
                        try {
                            o.put("ok", false);
                            o.put("error", errString != null ? errString.toString() : "验证取消");
                        } catch (Exception ignored) {}
                        deliverBackupResult("__museBiometricResult", callbackId, o.toString());
                    }
                });
                return;
            } catch (Exception ignored) {}
        }
        if (launchDeviceCredentialFallback(t, sub, callbackId)) return;
        boolean confirmedUnsecured = false;
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            confirmedUnsecured = (km != null && !km.isDeviceSecure());
        } catch (Exception ignored) {}
        boolean lockEnabled = !"off".equals(MirrorNativeKit.getLockMode(this));
        if (NATIVE_POLICY_CB.equals(callbackId)) {
            // Never treat "unsupported" as approval for sensitive policy.
            resolveNativePolicyAuth(false, "身份验证组件不可用，未开启");
        } else if (confirmedUnsecured && !lockEnabled) {
            deliverBackupResult("__museBiometricResult", callbackId, "{\"ok\":true,\"unsupported\":true}");
        } else {
            deliverBackupResult("__museBiometricResult", callbackId, "{\"ok\":false,\"error\":\"身份验证组件不可用\"}");
        }
    }

    private String extractExternalShareOriginUrl(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        String candidate = null;
        if (Intent.ACTION_SEND.equals(action)) {
            String txt = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (txt == null || txt.trim().length() == 0) txt = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (txt != null) {
                java.util.regex.Matcher m = java.util.regex.Pattern
                        .compile("https?://[A-Za-z0-9._~:/?#\\[\\]@!$&'()*+,;=%-]+")
                        .matcher(txt);
                if (m.find()) candidate = m.group();
            }
        } else if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null && "jingzhan".equals(data.getScheme()) && "checkin-done".equals(data.getHost())) {
                String qUrl = data.getQueryParameter("url");
                String qHost = data.getQueryParameter("host");
                if (qUrl != null && qUrl.trim().length() > 0) candidate = qUrl.trim();
                else if (qHost != null && qHost.trim().length() > 0) candidate = "https://" + qHost.trim();
            }
        }
        if (candidate == null || candidate.length() == 0) return null;
        if (candidate.length() > 512) candidate = candidate.substring(0, 512);
        String origin = originOfUrl(candidate);
        if (origin == null || origin.length() == 0 || !MirrorNativeKit.isHttpOrHttpsUrl(origin)) return null;
        if (WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(origin))) return null;
        return origin;
    }

    private void handleExternalShareIntent(Intent intent, boolean dispatchImmediately) {
        final String origin = extractExternalShareOriginUrl(intent);
        if (origin == null) return;
        try { intent.setAction(null); intent.setData(null); } catch (Exception ignoredClr) {}
        if (MirrorNativeKit.isAppLockedRuntime(this)) {
            pendingExternalShareUrl.set(origin);
            return;
        }
        if (dispatchImmediately && mainPageLoaded && webView != null && webView.getProgress() >= 100) {
            pendingExternalShareUrl.set(null);
            uiHandler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__mirrorExternalShareUrl && window.__mirrorExternalShareUrl("
                                        + JSONObject.quote(origin) + ")",
                                null);
                    }
                }
            }, 220);
        } else {
            pendingExternalShareUrl.set(origin);
        }
    }

    private void handleShortcutIntent(Intent intent, boolean dispatchImmediately) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        if (!"mirror".equals(data.getScheme()) || !"action".equals(data.getHost())) return;
        String path = data.getPath();
        if (path == null) return;
        String act = path.startsWith("/") ? path.substring(1) : path;
        if (!"checkin".equals(act) && !"conn".equals(act) && !"add".equals(act)) return;
        if (Build.VERSION.SDK_INT >= 22) {
            try {
                Uri ref = getReferrer();
                if (ref != null && "android-app".equals(ref.getScheme())) {
                    String refPkg = ref.getHost() == null ? "" : ref.getHost().toLowerCase(Locale.US);
                    String defHomePkg = "";
                    try {
                        Intent hi = new Intent(Intent.ACTION_MAIN);
                        hi.addCategory(Intent.CATEGORY_HOME);
                        android.content.pm.ResolveInfo ri = getPackageManager().resolveActivity(hi, android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            defHomePkg = ri.activityInfo.packageName.toLowerCase(Locale.US);
                        }
                    } catch (Exception ignoredHome) {}
                    boolean trustedRef = refPkg.length() == 0
                            || refPkg.equals(getPackageName().toLowerCase(Locale.US))
                            || (defHomePkg.length() > 0 && refPkg.equals(defHomePkg))
                            || "com.android.systemui".equals(refPkg)
                            || "com.google.android.apps.nexuslauncher".equals(refPkg)
                            || "com.miui.home".equals(refPkg)
                            || "com.android.launcher3".equals(refPkg);
                    if (!trustedRef) {
                        MirrorNativeKit.appendDiagLogEx(this, "WARN", "shortcut", act, 0, "已拦截非桌面来源的快捷调用: " + refPkg, false);
                        return;
                    }
                }
            } catch (Exception ignoredRef) {}
        }
        if (MirrorNativeKit.isAppLockedRuntime(this)) {
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "shortcut", act, 0, "应用处于锁定状态，已延迟/拒绝快捷动作", false);
            return;
        }
        if (dispatchImmediately && mainPageLoaded && webView != null && webView.getProgress() >= 100) {
            pendingShortcutAction.set(null);
            final String fAct = act;
            uiHandler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) {
                        webView.evaluateJavascript(
                                "window.__mirrorShortcutAction && window.__mirrorShortcutAction("
                                        + JSONObject.quote(fAct) + ")",
                                null);
                    }
                }
            }, 220);
        } else {
            pendingShortcutAction.set(act);
        }
    }

    private void deliverBackupResult(final String fnName, final String callbackId, final String payload) {
        final String safePayload = safeJsonObjectPayload(payload);
        /* 批二: 杀进程恢复的选择器结果暂存待 JS 认领(原回调已失) */
        if (callbackId != null && callbackId.equals(recoveredPickerCb)
                && recoveredPickerKind != null) {
            try {
                JSONObject stash = new JSONObject();
                stash.put("kind", recoveredPickerKind);
                stash.put("channel", fnName);
                stash.put("cb", callbackId);
                stash.put("at", System.currentTimeMillis());
                stash.put("payload", new JSONObject(safePayload));
                MirrorNativeKit.storePutSync(this, PENDING_PICKER_RES_KEY, stash.toString());
            } catch (Exception ignored) {}
            recoveredPickerCb = null;
            recoveredPickerKind = null;
            return;
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(
                            "window." + fnName + " && window." + fnName + "("
                                    + JSONObject.quote(callbackId) + ", " + safePayload + ")",
                            null);
                }
            }
        });
    }

    private String queryDisplayName(Uri uri) {
        if (uri == null) return "";
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String n = cursor.getString(idx);
                    if (n != null) return n;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) {}
            }
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "";
    }

    /** System night mode from current configuration. */
    private boolean isNightMode() {
        int mask = getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK;
        return mask == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Effective dark state honoring the user's persisted in-app preference. */
    private boolean resolveEffectiveDark() {
        String tm = MirrorNativeKit.getThemeMode(this);
        if ("dark".equals(tm)) return true;
        if ("light".equals(tm)) return false;
        return isNightMode();
    }

    /** Keep native chrome (window bg, root, cover, status/nav bars) in step with the mode,
     *  so nothing flashes black or the wrong color around the WebView. */
    private void applyChrome(boolean night) {
        currentDark = night;
        int bg = night ? BG_DARK : BG_LIGHT;
        Window w = getWindow();
        w.setBackgroundDrawable(new ColorDrawable(bg));
        w.setStatusBarColor(bg);
        if (night || Build.VERSION.SDK_INT >= 26) {
            w.setNavigationBarColor(bg);
        } else {
            w.setNavigationBarColor(BG_DARK);
        }
        View decor = w.getDecorView();
        int vis = decor.getSystemUiVisibility();
        if (night) {
            vis &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) {
                vis &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        } else {
            vis |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) {
                vis |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        }
        decor.setSystemUiVisibility(vis);
        if (rootContainer != null) rootContainer.setBackgroundColor(bg);
        if (offscreenHost != null) offscreenHost.setBackgroundColor(bg);
        if (launchCover != null && !launchCoverDismissed) launchCover.setBackgroundColor(bg);
        if (webView != null) webView.setBackgroundColor(bg);
    }

    private void dismissLaunchCover() {
        if (launchCoverDismissed) return;
        launchCoverDismissed = true;
        final View cover = launchCover;
        if (cover == null) return;
        try {
            cover.animate().cancel();
            cover.animate()
                    .alpha(0f)
                    .setDuration(90L)
                    .withEndAction(new Runnable() {
                        @Override public void run() {
                            try {
                                cover.setVisibility(View.GONE);
                                if (cover.getParent() instanceof ViewGroup) {
                                    ((ViewGroup) cover.getParent()).removeView(cover);
                                }
                            } catch (Exception ignored) {}
                            if (launchCover == cover) launchCover = null;
                        }
                    })
                    .start();
        } catch (Exception e) {
            try { cover.setVisibility(View.GONE); } catch (Exception ignored) {}
            launchCover = null;
        }
    }

    /** Push system mode into the page; page resolves against user's themeMode. */
    private void injectNight() {
        if (webView == null) return;
        webView.evaluateJavascript(
                "window.__nativeDark&&window.__nativeDark(" + isNightMode() + ")",
                null);
    }

    private void syncNight() {
        applyChrome(resolveEffectiveDark());
        injectNight();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeMainRef = new WeakReference<MainActivity>(this);
        MirrorNativeKit.installCrashHandler(this);
        WorkspaceKit.syncPhoneControlFromPrefs(this);
        cleanupStaleDownloadedApk();
        applyFlagSecure();
        final boolean initDark = resolveEffectiveDark();
        final int initBg = initDark ? BG_DARK : BG_LIGHT;
        applyChrome(initDark);

        webView = new WebView(this);
        webView.setBackgroundColor(initBg);

        WebSettings settings = webView.getSettings();
        /* Same default UA the login window's WebView will present (neither
         * activity overrides it) — captured once for the bridge requests. */
        String rawUa = settings.getUserAgentString();
        // J-26: whichever side runs first (foreground or background)
        // generates+persist the UA once; both then read the same value.
        webUa = MirrorNativeKit.ensureWebUa(this, rawUa);
        if (webUa.length() > 0) settings.setUserAgentString(webUa);
        settings.setJavaScriptEnabled(true);
        // DOM storage ON: the page persists custom station names in localStorage.
        settings.setDomStorageEnabled(true);
        /* 批二·缓存模式版本号：主页面是打包资产, 默认缓存模式下覆盖
           安装可能继续拿旧页(此前画图报错版本之争无法定案)。主
           WebView 禁缓存 + 资产 URL 带 versionCode 查询串双保险;
           离屏/登录 WebView 不动(站点缓存照常)。 */
        settings.setCacheMode(WebSettings.LOAD_DEFAULT); /* 同版覆盖靠下方 lastUpdateTime 破缓存,同次安装内允许缓存 */
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setLoadWithOverviewMode(false);
        settings.setUseWideViewPort(false);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        /* v4.0.27：锁定 WebView 内置 textZoom=100%，防止与前端 --ui-scale/--font-scale 叠乘；
           用户开启「跟随系统字号」时由 MuseBridge.getSystemFontScale() 精准同步。 */
        settings.setTextZoom(100);
        /* v2.3.8：关掉主 WebView 自带的 overscroll 拉伸/光晕——纵向回弹
           由页面自研橡皮筋接管（design-final.html 的 .wrap 回弹层，
           SPRING_PAGE 弹簧归位），两套效果同开会出双影。只改主界面；
           登录窗 LoginActivity 不动。 */
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        /* 不强制 LAYER_TYPE_HARDWARE:窗口已硬件加速,避免全屏离屏 FBO 二次合成 */

        // External http(s) links (each station's "官方网站" entry) must open in
        // the system browser, not inside this WebView.
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null) return true;
                String url = uri.toString();
                if (url.startsWith("file:///android_asset/design-final.html")) {
                    return false;
                }
                if (request != null && !request.isForMainFrame() && "about:blank".equals(url)) {
                    return false;
                }
                if (MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                    openUrlInSystemBrowser(url);
                    return true;
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && !request.isForMainFrame()) return;
                String u = (request != null && request.getUrl() != null) ? request.getUrl().toString() : "main";
                String msg = (Build.VERSION.SDK_INT >= 23 && error != null)
                        ? ("code=" + error.getErrorCode() + " " + String.valueOf(error.getDescription()))
                        : "main webview error";
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "webview-err", u, 0, msg, false);
                /* 批二: 主帧加载失败保留遮罩并提示, 不露白屏假装已启动 */
                if (!mainPageLoaded) {
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            Toast.makeText(MainActivity.this, "页面加载失败，请重启应用重试", Toast.LENGTH_LONG).show();
                        }
                    });
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(MainActivity.this, "CRASH", "webview-crash", "main", 0,
                        "主界面 WebView 渲染进程崩溃 didCrash=" + crashed, true);
                // R-35: recreate once instead of killing the process; a
                // second crash within 30s falls through to process death
                // to avoid a recreate loop.
                long nowMs = System.currentTimeMillis();
                if (nowMs - lastMainRenderRecreateAt > 30000L) {
                    lastMainRenderRecreateAt = nowMs;
                    uiHandler.post(new Runnable() {
                        @Override public void run() {
                            try { recreate(); } catch (Exception ignored) {}
                        }
                    });
                    return true;
                }
                return false;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                /* 批二: 不在此撤罩(JS 可能还没跑完), 等 pageReady/兜底 */
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                mainPageLoaded = true;
                syncWebViewNetworkState();
                injectNight();
                /* 批二: 撤罩等 JS pageReady 首帧信号(4s 兜底) */
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm != null && cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    String src = (cm.sourceId() != null ? cm.sourceId() : "page") + ":" + cm.lineNumber();
                    MirrorNativeKit.appendDiagLogEx(MainActivity.this, "ERR", "js-console", src, 0,
                            cm.message() != null ? cm.message() : "console.error", false);
                }
                return super.onConsoleMessage(cm);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileChooserCb != null) {
                    try { pendingFileChooserCb.onReceiveValue(null); } catch (Exception ignored) {}
                    pendingFileChooserCb = null;
                }
                pendingFileChooserCb = filePathCallback;
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    if (fileChooserParams != null && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    persistPendingPicker(REQ_FILE_CHOOSER); startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    pendingFileChooserCb = null;
                    return false;
                }
            }
        });

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");
        museBridge = new MuseBridge();
        webView.addJavascriptInterface(museBridge, "MuseBridge");
        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(final String url, final String userAgent, final String contentDisposition,
                                        final String mimetype, final long contentLength) {
                if (url == null || url.trim().length() == 0) return;
                final String guessedName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                if (url.startsWith("blob:") || url.startsWith("data:")) {
                    final String cbId = "wvdl_" + System.currentTimeMillis();
                    String extractJs = "(function(){" +
                            "var u=" + JSONObject.quote(url) + ",fn=" + JSONObject.quote(guessedName) + ",mt=" + JSONObject.quote(mimetype == null ? "" : mimetype) + ",cb=" + JSONObject.quote(cbId) + ";" +
                            "fetch(u).then(function(r){return r.blob();}).then(function(b){" +
                            "if(b.size>16*1024*1024){if(window.tipMsg)tipMsg('安全拦截：单次下载超过 16MB 上限');return;}" +
                            "var fr=new FileReader();fr.onloadend=function(){if(window.MuseBridge&&MuseBridge.saveBase64ToDownloads)MuseBridge.saveBase64ToDownloads(fn,b.type||mt,String(fr.result||''),cb);};fr.readAsDataURL(b);" +
                            "}).catch(function(e){if(window.tipMsg)tipMsg('下载失败: '+e);});" +
                            "})();";
                    if (webView != null) webView.evaluateJavascript(extractJs, null);
                    return;
                }
                if (MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                    runWithDownloadStoragePerm(new Runnable() {
                        @Override public void run() {
                            if (museBridge != null) {
                                museBridge.pool.execute(new Runnable() {
                                    @Override public void run() {
                                        final JSONObject r = WorkspaceKit.downloadUrlToDownloads(MainActivity.this, url, guessedName, webUa, null);
                                        runOnUiThread(new Runnable() {
                                            @Override public void run() {
                                                String msg = r.optBoolean("ok", false)
                                                        ? ("已保存到下载目录：" + r.optString("path", guessedName))
                                                        : ("下载失败：" + r.optString("error", "未知错误"));
                                                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
                                            }
                                        });
                                    }
                                });
                            }
                        }
                    }, new Runnable() {
                        @Override public void run() {
                            runOnUiThread(new Runnable() {
                                @Override public void run() {
                                    Toast.makeText(MainActivity.this, "未授予存储权限，无法保存到下载目录", Toast.LENGTH_SHORT).show();
                                }
                            });
                        }
                    });
                }
            }
        });
        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(initBg);
        offscreenHost = new FrameLayout(this);
        offscreenHost.setBackgroundColor(initBg);
        offscreenHost.setClickable(false);
        offscreenHost.setFocusable(false);
        if (Build.VERSION.SDK_INT >= 19) {
            offscreenHost.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }
        launchCover = new View(this);
        launchCover.setBackgroundColor(initBg);
        launchCover.setClickable(false);
        launchCover.setFocusable(false);
        rootContainer.addView(offscreenHost, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        rootContainer.addView(launchCover, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(rootContainer);
        ContinuousTaskService.setActionListener(new ContinuousTaskService.ActionListener() {
            @Override public void onContinuousAction(final String action) {
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        if (webView != null) {
                            webView.evaluateJavascript(
                                    "window.__museContinuousAction && window.__museContinuousAction(" + JSONObject.quote(action) + ")", null);
                        }
                    }
                });
            }
        });
        handleShortcutIntent(getIntent(), false);
        handleExternalShareIntent(getIntent(), false);
        registerWebViewNetworkSync();
        syncWebViewNetworkState();
        /* 批二·启动遮罩：撤罩以 JS pageReady(首帧已绘)为准, 4s 兜底
           防 JS 异常永久遮罩; 旧 700ms 定时慢机露白屏。 */
        int vc = 0; long lut = 0L;
        try { android.content.pm.PackageInfo pi0 = getPackageManager().getPackageInfo(getPackageName(), 0); vc = pi0.versionCode; lut = pi0.lastUpdateTime; } catch (Exception ignored) {}
        webView.loadUrl("file:///android_asset/design-final.html?v=" + vc + "&t=" + lut);
        uiHandler.postDelayed(new Runnable() {
            @Override public void run() { dismissLaunchCover(); }
        }, 4000L);
        /* 60-120fps 高刷锁频：API 23+ 同分辨率选最高刷新率 Display.Mode 写 preferredDisplayModeId，
           API 30+ 同步写 preferredRefreshRate，覆盖主流 MIUI/ColorOS/OriginOS/OneUI 90/120Hz 面板。 */
        applyHighRefreshRate(this);
        /* R-03：后台闹钟排程、漏签补跑与通知通道初始化移至 webView.loadUrl 启动后的后台线程，
           不阻塞首帧 HTML 解析与 120Hz 渲染管线。 */
        final android.content.Context bgInitCtx = getApplicationContext();
        MirrorNativeKit.enqueuePersist(new Runnable() {
            @Override public void run() {
                try { MirrorNativeKit.ensureNotificationChannels(bgInitCtx); } catch (Throwable ignored) {}
                try { BgAlarmReceiver.ensureBgScheduleAndCatchUp(bgInitCtx); } catch (Throwable ignored) {}
            }
        });
    }

    @SuppressWarnings("deprecation")
    static void applyHighRefreshRate(Activity act) {
        if (act == null || Build.VERSION.SDK_INT < 23) return;
        try {
            android.view.Display disp = Build.VERSION.SDK_INT >= 30
                    ? act.getDisplay()
                    : act.getWindowManager().getDefaultDisplay();
            if (disp == null) return;
            android.view.Display.Mode cur = disp.getMode();
            int curW = cur != null ? cur.getPhysicalWidth() : 0;
            int curH = cur != null ? cur.getPhysicalHeight() : 0;
            android.view.Display.Mode bestMode = cur;
            float bestRate = cur != null ? cur.getRefreshRate() : 60f;
            android.view.Display.Mode[] modes = disp.getSupportedModes();
            if (modes != null) {
                for (android.view.Display.Mode m : modes) {
                    if (m == null) continue;
                    if (curW > 0 && curH > 0
                            && (m.getPhysicalWidth() != curW || m.getPhysicalHeight() != curH)) {
                        continue;
                    }
                    if (m.getRefreshRate() > bestRate + 0.5f) {
                        bestRate = m.getRefreshRate();
                        bestMode = m;
                    }
                }
            }
            if (bestRate > 60.5f && bestMode != null) {
                android.view.WindowManager.LayoutParams lp = act.getWindow().getAttributes();
                boolean changed = false;
                if (lp.preferredDisplayModeId != bestMode.getModeId()) {
                    lp.preferredDisplayModeId = bestMode.getModeId();
                    changed = true;
                }
                if (Build.VERSION.SDK_INT >= 30 && Math.abs(lp.preferredRefreshRate - bestRate) > 0.5f) {
                    lp.preferredRefreshRate = bestRate;
                    changed = true;
                }
                if (changed) act.getWindow().setAttributes(lp);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShortcutIntent(intent, true);
        handleExternalShareIntent(intent, true);
        if (webView != null && mainPageLoaded && webView.getProgress() >= 100) {
            dismissLaunchCover();
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // configChanges="uiMode": system dark/light toggled while the app is
        // alive — refresh in place instead of recreating the WebView.
        syncNight();
    }

    @Override
    protected void onResume() {
        super.onResume();
        mainResumed = true;
        if (webView != null) {
            try { webView.evaluateJavascript("window.__jzSetNativeHidden&&window.__jzSetNativeHidden(false)", null); } catch (Exception ignored) {}
        }
        if (installGrantPendingRevoke) {
            installGrantPendingRevoke = false;
            ApkUpdateProvider.revokeUpdateGrant(this);
        }
        ContinuousTaskService.setAppForeground(true);
        applyFlagSecure();
        if (webView != null) {
            try { webView.onResume(); } catch (Exception ignored) {}
            try { webView.resumeTimers(); } catch (Exception ignored) {}
            syncWebViewNetworkState();
            if (mainPageLoaded && webView.getProgress() >= 100) {
                dismissLaunchCover();
            }
            try { webView.invalidate(); } catch (Exception ignored) {}
        }
        for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
            if (webFetchViews[i] != null) {
                try { webFetchViews[i].onResume(); } catch (Exception ignored) {}
            }
        }
        for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
            if (webActViews[i] != null) {
                try { webActViews[i].onResume(); } catch (Exception ignored) {}
            }
        }
        if (webLsView != null) { try { webLsView.onResume(); } catch (Exception ignored) {} }
        if (webCopyView != null) { try { webCopyView.onResume(); } catch (Exception ignored) {} }
        syncNight();
        if (webView != null && mainPageLoaded) {
            webView.evaluateJavascript("window.__mirrorOnNativeResume && window.__mirrorOnNativeResume()", null);
        }
    }

    @Override
    protected void onPause() {
        stopFrameCapture(true);
        mainResumed = false;
        /* 批二: 通知 JS 进入隐藏, guard 计时暂停(冻结竞态) */
        if (webView != null) {
            try { webView.evaluateJavascript("window.__jzSetNativeHidden&&window.__jzSetNativeHidden(true)", null); } catch (Exception ignored) {}
        }
        ContinuousTaskService.setAppForeground(false);
        lastNativeBioAuthAt = 0L;
        boolean keepChatAlive = ContinuousTaskService.isRunning() || WorkspaceKit.hasActiveStreams();
        if (webView != null && !keepChatAlive) {
            try { webView.onPause(); } catch (Exception ignored) {}
        }
        for (int i = 0; i < WEB_FETCH_POOL_SIZE; i++) {
            if (webFetchViews[i] != null && webFetchCurrents[i] == null && !webFetchLoading[i]) {
                try { webFetchViews[i].onPause(); } catch (Exception ignored) {}
            }
        }
        for (int i = 0; i < WEB_ACT_POOL_SIZE; i++) {
            if (webActViews[i] != null && webActCurrents[i] == null && !webActPromoted[i]) {
                try { webActViews[i].onPause(); } catch (Exception ignored) {}
            }
        }
        if (webLsView != null && webLsCurrent == null) {
            try { webLsView.onPause(); } catch (Exception ignored) {}
        }
        if (webCopyView != null && webCopyCurrent == null) {
            try { webCopyView.onPause(); } catch (Exception ignored) {}
        }
        /* 全局流畅：退后台把异步合并待写凭据与 CookieManager 刷盘全部移至后台线程，不阻塞 Android UI 线程 */
        MirrorNativeKit.enqueuePersist(new Runnable() {
            @Override public void run() {
                MirrorNativeKit.flushStorePending();
                try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
            }
        });
        // P1: onPause 无账号上下文，不再把 live OAuth 会话存进全局槽（防串号）
        super.onPause();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIF_PERM && webView != null) {
            boolean granted = MirrorNativeKit.canPostNotifications(this);
            webView.evaluateJavascript(
                    "window.__museNotifPermResult && window.__museNotifPermResult(" + granted + ")", null);
        }
        if (requestCode == REQ_STORAGE_PERM) {
            storagePermRequesting.set(false);
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            Runnable[] pair;
            while ((pair = pendingStorageQueue.poll()) != null) {
                if (granted) {
                    if (pair[0] != null) pair[0].run();
                } else {
                    if (pair[1] != null) pair[1].run();
                }
            }
        }
    }

    private void notifyTtsFinished() {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null) {
                    webView.evaluateJavascript("window.__museTtsDone && window.__museTtsDone()", null);
                }
            }
        });
    }

    private void speakChatTextNative(final String rawText) {
        final String clipped = rawText.length() > 3200 ? rawText.substring(0, 3200) : rawText;
        try {
            if (chatTts == null) {
                pendingTtsText = clipped;
                chatTtsReady = false;
                chatTts = new TextToSpeech(getApplicationContext(), new TextToSpeech.OnInitListener() {
                    @Override public void onInit(int status) {
                        if (status == TextToSpeech.SUCCESS && chatTts != null) {
                            try {
                                int r = chatTts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                                    chatTts.setLanguage(Locale.getDefault());
                                }
                            } catch (Exception ignored) {}
                            try {
                                chatTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                    @Override public void onStart(String utteranceId) {}
                                    @Override public void onDone(String utteranceId) { notifyTtsFinished(); }
                                    @Override public void onError(String utteranceId) { notifyTtsFinished(); }
                                    @Override public void onStop(String utteranceId, boolean interrupted) { notifyTtsFinished(); }
                                });
                            } catch (Exception ignoredL) {}
                            chatTtsReady = true;
                            String todo = pendingTtsText;
                            pendingTtsText = null;
                            if (todo != null && todo.length() > 0) {
                                try { chatTts.speak(todo, TextToSpeech.QUEUE_FLUSH, null, "jz_tts_" + System.currentTimeMillis()); } catch (Exception ignored2) {}
                            }
                        } else {
                            chatTtsReady = false;
                            pendingTtsText = null;
                            runOnUiThread(new Runnable() {
                                @Override public void run() { Toast.makeText(MainActivity.this, "系统语音朗读引擎不可用", Toast.LENGTH_SHORT).show(); }
                            });
                        }
                    }
                });
                return;
            }
            if (!chatTtsReady) { pendingTtsText = clipped; return; }
            chatTts.speak(clipped, TextToSpeech.QUEUE_FLUSH, null, "jz_tts_" + System.currentTimeMillis());
        } catch (Exception e) {
            Toast.makeText(MainActivity.this, "朗读启动失败", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        restorePendingPicker(requestCode);
        if (requestCode == REQ_PICK_WS_ARCHIVE) {
            final String cb = pendingPickWsArchiveCb; pendingPickWsArchiveCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}");
                return;
            }
            final Uri uri = data.getData();
            new Thread(new Runnable() {
                @Override public void run() {
                    deliverBackupResult("__museWsResult", cb, WorkspaceKit.readArchiveUri(MainActivity.this, uri).toString());
                }
            }).start();
            return;
        }
        if (requestCode == REQ_SPEECH_INPUT) {
            final String cb = pendingSpeechCb; pendingSpeechCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null) {
                deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}");
                return;
            }
            try {
                java.util.ArrayList<String> list = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String text = (list != null && !list.isEmpty() && list.get(0) != null) ? list.get(0).trim() : "";
                JSONObject out = new JSONObject();
                out.put("ok", text.length() > 0);
                out.put("text", text);
                if (text.length() == 0) out.put("error", "未识别到语音内容");
                deliverBackupResult("__museWsResult", cb, out.toString());
            } catch (Exception e) {
                deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"error\":\"语音识别结果解析失败\"}");
            }
            return;
        }
        if (requestCode == REQ_PICK_CHAT_IMAGES) {
            final String cb = pendingPickChatImagesCb; pendingPickChatImagesCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            final java.util.ArrayList<Uri> uris = new java.util.ArrayList<Uri>();
            if (data.getClipData() != null) {
                ClipData cd = data.getClipData();
                for (int i = 0; i < cd.getItemCount() && uris.size() < 4; i++) {
                    Uri u = cd.getItemAt(i) != null ? cd.getItemAt(i).getUri() : null;
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) uris.add(data.getData());
            if (uris.isEmpty()) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            new Thread(new Runnable() {
                @Override public void run() {
                    JSONObject out = new JSONObject(); JSONArray allItems = new JSONArray();
                    try {
                        String lastErr = "";
                        for (Uri u : uris) {
                            JSONObject r = WorkspaceKit.readImageAttachUri(MainActivity.this, u);
                            if (r.optBoolean("ok", false)) {
                                JSONArray items = r.optJSONArray("items");
                                if (items != null) {
                                    for (int k = 0; k < items.length(); k++) allItems.put(items.get(k));
                                }
                            } else if (r != null && r.optString("error", "").length() > 0) {
                                lastErr = r.optString("error", "");
                            }
                        }
                        out.put("ok", allItems.length() > 0);
                        out.put("images", allItems);
                        if (allItems.length() == 0) out.put("error", lastErr.length() > 0 ? lastErr : "未能解析所选图片");
                    } catch (Exception e) {
                        try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museWsResult", cb, out.toString());
                }
            }).start();
            return;
        }
        if (requestCode == REQ_PICK_CHAT_FILES) {
            final String cb = pendingPickChatFilesCb; pendingPickChatFilesCb = null;
            final String targetWsId = pendingPickChatFilesWsId; pendingPickChatFilesWsId = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            final java.util.ArrayList<Uri> uris = new java.util.ArrayList<Uri>();
            if (data.getClipData() != null) {
                ClipData cd = data.getClipData();
                for (int i = 0; i < cd.getItemCount() && uris.size() < 8; i++) { Uri u = cd.getItemAt(i) != null ? cd.getItemAt(i).getUri() : null; if (u != null) uris.add(u); }
            } else if (data.getData() != null) uris.add(data.getData());
            if (uris.isEmpty()) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            new Thread(new Runnable() {
                @Override public void run() {
                    JSONObject out = new JSONObject(); JSONArray arr = new JSONArray();
                    try { for (Uri u : uris) arr.put(WorkspaceKit.readAttachUri(MainActivity.this, u, targetWsId)); out.put("ok", true); out.put("files", arr); }
                    catch (Exception e) { try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {} }
                    deliverBackupResult("__museWsResult", cb, out.toString());
                }
            }).start();
            return;
        }
        if (requestCode == REQ_PICK_WS_DIR) {
            final String cb = pendingPickWsDirCb; pendingPickWsDirCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            final Uri treeUri = data.getData();
            try { getContentResolver().takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) {}
            String name = "";
            try { String docId = android.provider.DocumentsContract.getTreeDocumentId(treeUri); if (docId != null) { int col = docId.indexOf(':'); String tail = col >= 0 ? docId.substring(col + 1) : docId; int sl = tail.lastIndexOf('/'); name = sl >= 0 ? tail.substring(sl + 1) : tail; } } catch (Exception ignored) {}
            if (name == null || name.length() == 0) name = queryDisplayName(treeUri);
            deliverBackupResult("__museWsResult", cb, WorkspaceKit.registerSafWorkspace(this, treeUri, name).toString());
            return;
        }
        if (requestCode == REQ_PICK_WS_ZIP) {
            final String cb = pendingPickWsZipCb; pendingPickWsZipCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"cancelled\":true}"); return; }
            final Uri zipUri = data.getData(); final String dispName = queryDisplayName(zipUri);
            new Thread(new Runnable() { @Override public void run() { deliverBackupResult("__museWsResult", cb, WorkspaceKit.importZipToWorkspace(MainActivity.this, zipUri, dispName).toString()); } }).start();
            return;
        }
        if (requestCode == REQ_EXPORT_WS_ZIP) {
            final String cb = pendingExportWsZipCb, wsId = pendingExportWsId, fName = pendingExportWsName;
            pendingExportWsZipCb = null; pendingExportWsId = null; pendingExportWsName = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null || wsId == null) { deliverBackupResult("__museWsResult", cb, "{\"ok\":false,\"error\":\"已取消导出\"}"); return; }
            final Uri outUri = data.getData();
            new Thread(new Runnable() {
                @Override public void run() {
                    JSONObject res = new JSONObject();
                    OutputStream os = null;
                    try {
                        os = getContentResolver().openOutputStream(outUri);
                        if (os == null) throw new Exception("无法打开导出文件流");
                        WorkspaceKit.exportWorkspaceToZipStream(MainActivity.this, wsId, os);
                        os.flush();
                        os.close(); os = null;
                        String dn = queryDisplayName(outUri);
                        res.put("ok", true); res.put("filename", dn.length() > 0 ? dn : fName); res.put("path", dn.length() > 0 ? dn : fName);
                    } catch (Exception e) {
                        if (os != null) { try { os.close(); } catch (Exception ignored) {} os = null; }
                        try { android.provider.DocumentsContract.deleteDocument(getContentResolver(), outUri); } catch (Exception ignored) {
                            try { getContentResolver().delete(outUri, null, null); } catch (Exception ignored2) {}
                        }
                        try { res.put("ok", false); res.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
                    }
                    finally { if (os != null) try { os.close(); } catch (Exception ignored) {} }
                    deliverBackupResult("__museWsResult", cb, res.toString());
                }
            }).start();
            return;
        }
        if (requestCode == REQ_INSTALL_UNKNOWN_APP) {
            String cb = pendingInstallCb;
            int seq = pendingInstallSeq;
            pendingInstallCb = null;
            pendingInstallSeq = -1;
            if (cb != null) {
                boolean granted = Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
                if (granted) {
                    launchVerifiedApkInstaller(cb, seq);
                } else {
                    ApkUpdateProvider.revokeUpdateGrant(this);
                    JSONObject err = new JSONObject();
                    try {
                        err.put("phase", "perm_denied");
                        err.put("error", "未开启「允许安装未知应用」权限 · 开启后点「立即安装」即可");
                    } catch (Exception ignored) {}
                    deliverUpdateProgress(cb, err);
                }
            }
            return;
        }
        if (requestCode == REQ_AUTH_CRED) {
            String cb = pendingBiometricCb;
            pendingBiometricCb = null;
            if (resultCode == RESULT_OK) {
                lastNativeBioAuthAt = System.currentTimeMillis();
            }
            if (NATIVE_POLICY_CB.equals(cb)) {
                resolveNativePolicyAuth(resultCode == RESULT_OK,
                        resultCode == RESULT_OK ? null : "身份验证未通过，未开启");
            } else if (cb != null) {
                deliverBackupResult("__museBiometricResult", cb,
                        resultCode == RESULT_OK ? "{\"ok\":true}" : "{\"ok\":false,\"cancelled\":true}");
            }
            return;
        }
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> cb = pendingFileChooserCb;
            pendingFileChooserCb = null;
            if (cb == null && "fileChooser".equals(recoveredPickerKind)) {
                /* 页面已重建, 原 ValueCallback 不存在: 暂存所选文件名,
                   JS 认领时如实提示重新选择, 不假装已附加 */
                try {
                    JSONObject stash = new JSONObject();
                    stash.put("kind", "fileChooser");
                    stash.put("at", System.currentTimeMillis());
                    JSONObject pl = new JSONObject();
                    pl.put("ok", resultCode == RESULT_OK && data != null && data.getData() != null);
                    pl.put("name", (data != null && data.getData() != null) ? queryDisplayName(data.getData()) : "");
                    stash.put("payload", pl);
                    MirrorNativeKit.storePutSync(this, PENDING_PICKER_RES_KEY, stash.toString());
                } catch (Exception ignored) {}
                recoveredPickerKind = null;
                return;
            }
            if (cb != null) {
                Uri[] resUris = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                        ClipData cd = data.getClipData();
                        java.util.ArrayList<Uri> ul = new java.util.ArrayList<Uri>();
                        for (int ci = 0; ci < cd.getItemCount(); ci++) {
                            Uri u = cd.getItemAt(ci) != null ? cd.getItemAt(ci).getUri() : null;
                            if (u != null) ul.add(u);
                        }
                        if (!ul.isEmpty()) resUris = ul.toArray(new Uri[ul.size()]);
                    } else if (data.getData() != null) {
                        resUris = new Uri[]{data.getData()};
                    }
                }
                try { cb.onReceiveValue(resUris); } catch (Exception ignored) {}
            }
            return;
        }
        if (requestCode == REQ_PICK_BACKUP) {
            final String cb = pendingPickBackupCb;
            pendingPickBackupCb = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) {
                deliverBackupResult("__museBackupPicked", cb, "{\"ok\":false,\"cancelled\":true}");
                return;
            }
            final Uri uri = data.getData();
            new Thread(new Runnable() {
                @Override
                public void run() {
                    JSONObject res = new JSONObject();
                    InputStream is = null;
                    try {
                        is = getContentResolver().openInputStream(uri);
                        if (is == null) throw new Exception("无法打开所选文件");
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        byte[] buf = new byte[8192];
                        int n;
                        int total = 0;
                        while ((n = is.read(buf)) != -1) {
                            total += n;
                            if (total > 17 * 1024 * 1024) {
                                throw new Exception("备份文件过大（超过 12MB 明文 / 17MB 加密上限）");
                            }
                            bos.write(buf, 0, n);
                        }
                        res.put("ok", true);
                        res.put("name", queryDisplayName(uri));
                        res.put("content", stageVaultFromBackupJson(new String(bos.toByteArray(), "UTF-8")));
                    } catch (Exception e) {
                        try {
                            res.put("ok", false);
                            res.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
                        } catch (Exception ignored) {}
                    } finally {
                        if (is != null) try { is.close(); } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museBackupPicked", cb, res.toString());
                }
            }).start();
            return;
        }
        if (requestCode == REQ_CREATE_BACKUP) {
            final String cb = pendingCreateBackupCb;
            final String content = pendingCreateBackupContent;
            final String fname = pendingCreateBackupName;
            final int vc = pendingCreateVaultCount;
            final int cc = pendingCreateCookieCount;
            final boolean fEnc = pendingCreateEncrypted;
            pendingCreateBackupCb = null;
            pendingCreateBackupContent = null;
            pendingCreateBackupName = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null || data.getData() == null || content == null) {
                deliverBackupResult("__museBackupSaved", cb, "{\"ok\":false,\"error\":\"已取消保存\"}");
                return;
            }
            final Uri uri = data.getData();
            new Thread(new Runnable() {
                @Override
                public void run() {
                    JSONObject res = new JSONObject();
                    OutputStream os = null;
                    try {
                        os = getContentResolver().openOutputStream(uri);
                        if (os == null) throw new Exception("无法写入目标文件");
                        os.write(content.getBytes("UTF-8"));
                        os.flush();
                        os.close(); os = null;
                        String dName = queryDisplayName(uri);
                        res.put("ok", true);
                        res.put("filename", dName.length() > 0 ? dName : fname);
                        res.put("path", dName.length() > 0 ? dName : fname);
                        res.put("uri", uri.toString());
                        res.put("encrypted", fEnc);
                        res.put("vaultCount", vc);
                        res.put("cookieCount", cc);
                    } catch (Exception e) {
                        if (os != null) { try { os.close(); } catch (Exception ignored) {} os = null; }
                        try { android.provider.DocumentsContract.deleteDocument(getContentResolver(), uri); } catch (Exception ignored) {}
                        try {
                            res.put("ok", false);
                            res.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e));
                        } catch (Exception ignored) {}
                    } finally {
                        if (os != null) try { os.close(); } catch (Exception ignored) {}
                    }
                    deliverBackupResult("__museBackupSaved", cb, res.toString());
                }
            }).start();
            return;
        }
        if (requestCode != REQ_WEB) return;
        String cb = pendingWebCb;
        String ctxUrl = pendingWebUrl, ctxMode = pendingWebMode, ctxAcct = pendingWebAcctKey;
        if (cb == null) {
            JSONObject ctx = loadPendingWebCtx();
            if (ctx == null) return;
            cb = ctx.optString("cb", "");
            ctxUrl = ctx.optString("url", "");
            ctxMode = ctx.optString("mode", "");
            ctxAcct = ctx.optString("acctKey", "");
            if (cb.length() == 0) { clearPendingWebStash(); return; }
        }
        pendingWebCb = null;
        pendingWebUrl = null;
        pendingWebMode = null;
        pendingWebAcctKey = null;
        JSONObject res = new JSONObject();
        try {
            res.put("ok", resultCode == RESULT_OK);
            if (data != null) {
                String t = data.getStringExtra(LoginActivity.RESULT_TOKEN);
                String r = data.getStringExtra(LoginActivity.RESULT_REFRESH);
                String u = data.getStringExtra(LoginActivity.RESULT_USER);
                if (t != null) res.put("token", t);
                if (r != null) res.put("refresh", r);
                if (u != null) res.put("user", u);
                /* v2.2.4: user id the probe read from the site's stored
                 * user object (drives the New-Api-User header page-side). */
                String uid = data.getStringExtra(LoginActivity.RESULT_USER_ID);
                if (uid != null && uid.length() > 0) res.put("userId", uid);
                /* v2.5.3: 「设为签到页」捕获的当前地址，页面侧存 ckPage */
                String cku = data.getStringExtra(LoginActivity.RESULT_CK_URL);
                if (cku != null && cku.length() > 0) res.put("ckUrl", cku);
                String ckSel = data.getStringExtra(LoginActivity.RESULT_CK_BTN_SEL);
                if (ckSel != null && ckSel.length() > 0) res.put("ckBtnSelector", ckSel);
                String ckTxt = data.getStringExtra(LoginActivity.RESULT_CK_BTN_TEXT);
                if (ckTxt != null && ckTxt.length() > 0) res.put("ckBtnText", ckTxt);
                String ckSteps = data.getStringExtra(LoginActivity.RESULT_CK_STEPS);
                if (ckSteps != null && ckSteps.length() > 0) {
                    try { res.put("ckSteps", new JSONArray(ckSteps)); }
                    catch (Exception ignored) {}
                }
                if (data.getBooleanExtra(LoginActivity.RESULT_CK_PICKED, false)) res.put("ckPicked", true);
                String ckAnc = data.getStringExtra(LoginActivity.RESULT_CK_ANCHOR);
                if (ckAnc != null && ckAnc.length() > 0) {
                    try { res.put("ckAnchor", new JSONObject(ckAnc)); }
                    catch (Exception ignored) {}
                }
                String ckRegion = data.getStringExtra(LoginActivity.RESULT_CK_REGION);
                if (ckRegion != null && ckRegion.length() > 0) {
                    try { res.put("ckBtnRegion", new JSONObject(ckRegion)); }
                    catch (Exception ignored) {}
                }
                if (data.getBooleanExtra(LoginActivity.RESULT_CK_REGION_CLEARED, false)) res.put("ckRegionCleared", true);
                if (data.hasExtra(LoginActivity.RESULT_PAGE_POINTS)) res.put("pagePoints", data.getDoubleExtra(LoginActivity.RESULT_PAGE_POINTS, -1.0));
                String ckFrame = data.getStringExtra(LoginActivity.RESULT_CK_FRAME_PATH);
                if (ckFrame != null && ckFrame.length() > 0) {
                    try { res.put("ckFramePath", new JSONArray(ckFrame)); }
                    catch (Exception ignored) {}
                }
                if (data.getBooleanExtra(LoginActivity.RESULT_CK_ALREADY_STRONG, false)) res.put("ckAlreadyStrong", true);
                String ckApi = data.getStringExtra(LoginActivity.RESULT_CK_API);
                if (ckApi != null && ckApi.length() > 0) {
                    try { res.put("ckApi", new JSONObject(ckApi)); }
                    catch (Exception ignored) {}
                }
                /* v2.2.3: the login window's in-page probe report (which
                 * transport worked + response bodies already read). */
                String pr = data.getStringExtra(LoginActivity.RESULT_PROBE);
                if (pr != null && pr.length() > 0) {
                    try {
                        JSONObject probeObj = new JSONObject(pr);
                        res.put("probe", probeObj);
                        // P1-6: probe bearer/hit 证据上提顶层 verified，
                        // JS 早期 sessionOk 判定吃得到后补 bearer；
                        // 只有 hasCookie 不上提（口径不放宽）。
                        if (ResidualFixLogic.probeVerified(probeObj)) {
                            res.put("verified", true);
                        }
                    } catch (Exception ignored) {}
                }
                String ckr = data.getStringExtra(LoginActivity.RESULT_CK_RESULT);
                if (ckr != null && ckr.length() > 0) {
                    try { res.put("ckResult", new JSONObject(ckr)); }
                    catch (Exception ignored) {}
                }
                String lsSnap = data.getStringExtra(LoginActivity.RESULT_LS_SNAP);
                if (lsSnap != null && lsSnap.length() > 0) {
                    try { res.put("lsSnap", new JSONObject(lsSnap)); }
                    catch (Exception ignored) {}
                }
                String keyPage = data.getStringExtra(LoginActivity.RESULT_KEY_PAGE);
                if (keyPage != null && keyPage.length() > 0) {
                    res.put("keyPage", keyPage);
                }
                String capKeys = data.getStringExtra(LoginActivity.RESULT_CAPTURED_KEYS);
                if (capKeys != null && capKeys.length() > 0) {
                    try { res.put("capturedKeys", new JSONArray(capKeys)); }
                    catch (Exception ignored) {}
                }
                if (data.getBooleanExtra(LoginActivity.RESULT_BANNED, false)) {
                    res.put("accountBanned", true);
                    String banRsn = data.getStringExtra(LoginActivity.RESULT_BAN_REASON);
                    if (banRsn != null && banRsn.length() > 0) res.put("banReason", banRsn);
                }
                String oauthProv = data.getStringExtra(LoginActivity.RESULT_OAUTH_PROVIDER);
                if (oauthProv != null && oauthProv.length() > 0) res.put("oauthProvider", oauthProv);
            }
        } catch (Exception ignored) {
        }
        /* 先加密同步暂存再投递: 页面未就绪/回调已随进程死亡丢失时,
           JS 启动或解锁后 peek 认领; 正常消费由 __museWebDone ack 清除。 */
        try {
            JSONObject stash = new JSONObject();
            stash.put("cb", cb);
            stash.put("url", ctxUrl == null ? "" : ctxUrl);
            stash.put("mode", ctxMode == null ? "" : ctxMode);
            stash.put("acctKey", ctxAcct == null ? "" : ctxAcct);
            stash.put("at", System.currentTimeMillis());
            stash.put("result", res);
            MirrorNativeKit.storePutSync(this, PENDING_WEB_RES_KEY, stash.toString());
            MirrorNativeKit.storeDelSync(this, PENDING_WEB_CTX_KEY);
        } catch (Exception ignoredStash) {}
        if (webView != null) {
            // 登录回跳先恢复画面再投递结果：同步落盘/快照链移到首帧后，
            // 不拉长黑屏；暂存已落盘，350ms 兜底防回调不来。
            final String deliverJs = "window.__museWebDone && window.__museWebDone("
                    + JSONObject.quote(cb) + ", " + safeJsonObjectPayload(res.toString()) + ")";
            final boolean[] delivered = new boolean[]{false};
            final Runnable deliver = new Runnable() {
                @Override public void run() {
                    if (delivered[0]) return;
                    delivered[0] = true;
                    if (webView != null) webView.evaluateJavascript(deliverJs, null);
                }
            };
            try {
                webView.postVisualStateCallback(0L, new WebView.VisualStateCallback() {
                    @Override public void onComplete(long requestId) { deliver.run(); }
                });
                uiHandler.postDelayed(deliver, 350L);
            } catch (Throwable tDeliver) {
                deliver.run();
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webLoginPromoted) { dismissPromotedWebLogin(); return; }
        if (previewOverlay != null) { closeIsolatedNativePreview(); return; }
        if (webView == null || !mainPageLoaded) {
            exitOnBack();
            return;
        }
        final boolean[] handled = new boolean[]{false};
        final Runnable watchdog = new Runnable() {
            @Override public void run() {
                if (!handled[0]) {
                    handled[0] = true;
                    exitOnBack();
                }
            }
        };
        uiHandler.postDelayed(watchdog, 500L);
        webView.evaluateJavascript(
                "(function(){try{return !!(window.handleNativeBack&&window.handleNativeBack());}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (handled[0]) return;
                        handled[0] = true;
                        uiHandler.removeCallbacks(watchdog);
                        if (!"true".equals(value)) exitOnBack();
                    }
                });
    }

    private void exitOnBack() {
        if (isFinishing() || isDestroyed()) return;
        super.onBackPressed();
    }

    private static void safeDestroyWebView(WebView wv) {
        if (wv == null) return;
        try { wv.stopLoading(); } catch (Exception ignored) {}
        try {
            if (wv.getParent() instanceof ViewGroup) {
                ((ViewGroup) wv.getParent()).removeView(wv);
            }
        } catch (Exception ignored) {}
        try { wv.destroy(); } catch (Exception ignored) {}
    }

    private void syncWebViewNetworkState() {
        final WebView wv = webView;
        if (wv == null) return;
        final boolean online = MirrorNativeKit.isDeviceNetworkAvailable(MainActivity.this);
        try { wv.setNetworkAvailable(online); } catch (Throwable ignored) {}
        try {
            wv.evaluateJavascript(
                "window.__jzOnNetworkChanged && window.__jzOnNetworkChanged(" + online + ")", null);
        } catch (Throwable ignoredJs) {}
    }

    private void registerWebViewNetworkSync() {
        if (Build.VERSION.SDK_INT < 24 || webNetCallback != null) return;
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                    getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            android.net.ConnectivityManager.NetworkCallback cb = new android.net.ConnectivityManager.NetworkCallback() {
                private final Runnable syncRun = new Runnable() {
                    @Override public void run() { syncWebViewNetworkState(); }
                };
                private void pushState(long delayMs) {
                    uiHandler.removeCallbacks(syncRun);
                    if (delayMs > 0) uiHandler.postDelayed(syncRun, delayMs);
                    else uiHandler.post(syncRun);
                }
                private volatile String lastNetSig = "";
                private String computeNetSig(android.net.Network network, android.net.NetworkCapabilities caps) {
                    String nid = network != null ? network.toString() : "none";
                    if (caps == null) return nid + "|null";
                    int mask = 0;
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)) mask |= 1;
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) mask |= 2;
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) mask |= 4;
                    if (caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) mask |= 8;
                    if (caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED)) mask |= 16;
                    if (caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)) mask |= 32;
                    return nid + "|" + mask;
                }
                @Override public void onAvailable(android.net.Network network) {
                    lastNetSig = "";
                    dnsFailHosts.clear();
                    resetRustHttpPoolAsync();
                    pushState(0);
                }
                @Override public void onLost(android.net.Network network) {
                    lastNetSig = "";
                    dnsFailHosts.clear();
                    resetRustHttpPoolAsync();
                    pushState(300);
                }
                @Override public void onCapabilitiesChanged(android.net.Network network, android.net.NetworkCapabilities caps) {
                    String sig = computeNetSig(network, caps);
                    if (sig.equals(lastNetSig)) return;
                    lastNetSig = sig;
                    dnsFailHosts.clear();
                    resetRustHttpPoolAsync();
                    pushState(300);
                }
            };
            cm.registerDefaultNetworkCallback(cb);
            webNetCallback = cb;
        } catch (Throwable ignored) {}
    }

    private volatile long lastRustPoolResetAt = 0L;

    private void resetRustHttpPoolAsync() {
        long now = System.currentTimeMillis();
        if (now - lastRustPoolResetAt < 1000L) return;
        lastRustPoolResetAt = now;
        MirrorNativeKit.enqueuePersist(new Runnable() {
            @Override public void run() {
                try {
                    if (RustCoreBridge.isAvailable()) {
                        RustCoreBridge.invoke("http_reset_pool", "{}");
                    }
                } catch (Throwable ignored) {}
            }
        });
    }

    private void unregisterWebViewNetworkSync() {
        if (Build.VERSION.SDK_INT < 24 || webNetCallback == null) return;
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                    getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) cm.unregisterNetworkCallback(webNetCallback);
        } catch (Throwable ignored) {}
        webNetCallback = null;
    }

    @Override
    protected void onDestroy() {
        stopFrameCapture(false);
        unregisterWebViewNetworkSync();
        MainActivity curMain = activeMainRef != null ? activeMainRef.get() : null;
        if (curMain == this) activeMainRef = null;
        pendingSensitivePolicyAction = null;
        pendingSensitivePolicyKind = null;
        if (activeBioCancel != null) {
            try { activeBioCancel.cancel(); } catch (Exception ignored) {}
            activeBioCancel = null;
        }
        if (pendingFileChooserCb != null) {
            try { pendingFileChooserCb.onReceiveValue(null); } catch (Exception ignored) {}
            pendingFileChooserCb = null;
        }
        pendingSpeechCb = null;
        pendingPickChatImagesCb = null;
        pendingPickChatFilesCb = null;
        pendingPickChatFilesWsId = null;
        pendingPickBackupCb = null;
        pendingCreateBackupCb = null;
        pendingCreateBackupContent = null;
        pendingPickWsDirCb = null;
        pendingPickWsZipCb = null;
        pendingExportWsZipCb = null;
        pendingPickWsArchiveCb = null;
        pendingBiometricCb = null;
        pendingWebCb = null;
        uiHandler.removeCallbacksAndMessages(null);
        webLoginPwCreds.clear();
        stagedVaultImports.clear();
        stagedVaultTimes.clear();
        webActQueue.clear();
        webLoginQueue.clear();
        webLsQueue.clear();
        webCopyQueue.clear();
        webFetchQueue.clear();
        closeIsolatedNativePreview();
        destroyIsolatedJsSandbox();
        destroyIsolatedPySandbox();
        destroyAllAuxWebViews();
        if (offscreenHost != null) {
            try { offscreenHost.removeAllViews(); } catch (Exception ignored) {}
        }
        WebView[] offscreens = new WebView[]{webLsView, webCopyView, webLoginView};
        for (WebView wv : offscreens) {
            safeDestroyWebView(wv);
        }
        for (int fi = 0; fi < WEB_FETCH_POOL_SIZE; fi++) {
            safeDestroyWebView(webFetchViews[fi]);
            webFetchViews[fi] = null;
            webFetchCurrents[fi] = null;
            webFetchCurrentUrls[fi] = null;
            webFetchNonces[fi] = null;
            webFetchOrigins[fi] = null;
            webFetchPendingReq[fi] = null;
            webFetchLoading[fi] = false;
        }
        for (int wi = 0; wi < WEB_ACT_POOL_SIZE; wi++) {
            safeDestroyWebView(webActViews[wi]);
            webActViews[wi] = null;
            webActCurrents[wi] = null;
            webActNonces[wi] = null;
            webActOrigins[wi] = null;
            webActHints[wi] = null;
            webActEvalTasks[wi] = null;
            webActInjected[wi] = false;
        }
        webLsView = null; webCopyView = null; webLoginView = null;
        cancelApkDownloadInternal();
        ContinuousTaskService.setActionListener(null);
        // R-30: stream/shell sinks capture this Activity's WebView, so
        // cancel them even on non-finishing recreation.
        WorkspaceKit.cancelAllStreams();
        if (isFinishing()) {
            if (ContinuousTaskService.isGatewayKeepAliveActive()) {
                // Keep Rust local gateway & foreground service alive even after Activity closes.
                ContinuousTaskService.setChatTaskActive(this, false, null, null, 0, false);
            } else {
                ContinuousTaskService.stopServiceSafe(this);
            }
        }
        pendingTtsText = null;
        if (chatTts != null) {
            try { chatTts.stop(); } catch (Exception ignored) {}
            try { chatTts.shutdown(); } catch (Exception ignored) {}
            chatTts = null;
            chatTtsReady = false;
        }
        cancelAllHttpInternal();
        if (museBridge != null) { museBridge.shutdownPool(); museBridge = null; }
        launchCover = null;
        offscreenHost = null;
        safeDestroyWebView(webView);
        webView = null;
        rootContainer = null;
        super.onDestroy();
    }
}
