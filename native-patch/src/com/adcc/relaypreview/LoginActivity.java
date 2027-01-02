package com.adcc.relaypreview;

import android.app.Activity;
import android.app.Dialog;
import android.view.Window;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.net.http.SslError;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.Toast;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.security.SecureRandom;

/**
 * v2.2 in-app web window for a station's own pages (login / check-in).
 *
 * The user logs in personally on the station's real page — Turnstile and
 * any OAuth (GitHub etc.) run in this app WebView on the user's device.
 * The session lives in the shared CookieManager (persistent, app-private)
 * plus the page's DOM storage, so it survives restarts.
 *
 * mode "login": when navigation leaves the /login page on the station's
 * own host, the token the site itself stored in its page storage
 * (auth_token / refresh_token / auth_user — the Sub2API frontend's keys,
 * found by reading its public JS bundles) is read out and returned to
 * MainActivity, which hands it to the page's credential store.
 * mode "browse": plain in-session browsing (check-in pages); the user
 * finishes with the top-right button.
 */
public class LoginActivity extends Activity {

    public static final String EXTRA_URL = "extra_url";
    public static final String EXTRA_MODE = "extra_mode";
    public static final String EXTRA_TITLE = "extra_title";
    public static final String EXTRA_DARK = "extra_dark";
    public static final String EXTRA_HINT = "extra_hint";
    public static final String EXTRA_ACCT_KEY = "extra_acct_key";
    private static volatile LoginActivity activeInstance = null;
    private Toast activeToast = null;
    private String acctKey = null;
    private volatile boolean visitedOAuthHost = false;

    static boolean isActive() { return activeInstance != null; }

    public static void closeActiveIfAny() {
        final LoginActivity inst = activeInstance;
        if (inst != null) {
            inst.runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (!inst.finished) inst.cancelAndFinish();
                }
            });
        }
    }

    private void showToast(String msg, int dur) {
        try {
            if (activeToast != null) { activeToast.cancel(); activeToast = null; }
            activeToast = Toast.makeText(LoginActivity.this, msg, dur);
            activeToast.show();
        } catch (Exception ignored) {}
    }

    private CookieManager activeCookieManager = null;
    private Object backInvokedCallback = null;

    private static final class Api33BackHelper {
        static Object register(final Activity act, final Runnable onBack) {
            if (Build.VERSION.SDK_INT < 33 || act == null || onBack == null) return null;
            try {
                android.window.OnBackInvokedCallback cb = new android.window.OnBackInvokedCallback() {
                    @Override public void onBackInvoked() {
                        onBack.run();
                    }
                };
                act.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
                return cb;
            } catch (Throwable ignored) {
                return null;
            }
        }

        static void unregister(Activity act, Object token) {
            if (Build.VERSION.SDK_INT < 33 || act == null || !(token instanceof android.window.OnBackInvokedCallback)) return;
            try {
                act.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(
                        (android.window.OnBackInvokedCallback) token);
            } catch (Throwable ignored) {}
        }
    }

    private CookieManager getActiveCookieManager() {
        return activeCookieManager != null ? activeCookieManager : CookieManager.getInstance();
    }

    private static CookieManager attachAccountWebViewProfile(WebView wv, String acctKey) {
        CookieManager fallback = CookieManager.getInstance();
        if (wv == null || acctKey == null || acctKey.trim().length() == 0) return fallback;
        try {
            Class<?> cls = Class.forName("com.adcc.relaypreview.WebViewProfileBridge");
            java.lang.reflect.Method m = cls.getMethod("attachProfileAndGetCookieManager", WebView.class, String.class);
            Object res = m.invoke(null, wv, acctKey);
            if (res instanceof CookieManager) return (CookieManager) res;
        } catch (Throwable ignoredFallback) {}
        return fallback;
    }

    private static boolean openWithCustomTabs(android.content.Context ctx, String url, boolean dark, boolean preferChrome) {
        try {
            Class<?> cls = Class.forName("com.adcc.relaypreview.CustomTabsLauncher");
            java.lang.reflect.Method m = cls.getMethod("open", android.content.Context.class, String.class, boolean.class, boolean.class);
            return Boolean.TRUE.equals(m.invoke(null, ctx, url, dark, preferChrome));
        } catch (Throwable ignoredFallback) {
            return false;
        }
    }

    private void saveAcctCookiesIfNeeded() {
        try {
            getActiveCookieManager().flush();
            if (activeCookieManager != null && activeCookieManager != CookieManager.getInstance()) {
                CookieManager.getInstance().flush();
            }
            if (acctKey != null && acctKey.length() > 0 && startOrigin != null && startOrigin.length() > 0) {
                MainActivity.saveOriginCookieSnapshot(LoginActivity.this, startOrigin, acctKey);
            }
            // J-24: no acctKey = no OAuth snapshot (never a shared slot).
            // 仅实际访问过 OAuth 域才回写 OAuth 快照，防止密码登录串存他账号的 live OAuth 会话。
            if (visitedOAuthHost && MirrorNativeKit.isValidAcctKey(acctKey)) {
                MainActivity.saveOAuthCookieSnapshot(LoginActivity.this, acctKey);
            }
        } catch (Exception ignored) {}
    }

    private void saveAcctCookiesAsync() {
        final String ak = acctKey;
        final String orig = startOrigin;
        final android.content.Context appCtx = getApplicationContext();
        final String oauthAk = MirrorNativeKit.isValidAcctKey(ak) ? ak : "";
        if (ak == null || ak.length() == 0 || orig == null || orig.length() == 0) {
            // J-24: identity-less flow saves nothing to any shared slot.
            try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
            return;
        }
        // R-10: capture generations at call time (station + OAuth); if the
        // account is switched before the worker runs, snapshots are
        // discarded instead of writing the new account's cookies into
        // this account's slot. OAuth gens were previously captured inside
        // the worker — a race window after a switch.
        final long expectedGen = MainActivity.originSessionGeneration(orig);
        final long[] oauthGens = MainActivity.captureOAuthGens();
        final long capturedAt = System.currentTimeMillis();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    MainActivity.saveOriginCookieSnapshotChecked(appCtx, orig, ak, expectedGen);
                } catch (Exception ignored) {}
                try {
                    if (visitedOAuthHost && oauthAk.length() > 0) {
                        MainActivity.saveOAuthCookieSnapshotChecked(appCtx, oauthAk, capturedAt, oauthGens);
                    }
                } catch (Exception ignored) {}
            }
        }).start();
    }
    /** OAuth-only snapshot (no station-origin snapshot): safe to call on
     *  authorize/login pages, on cancel and on backgrounding, where saving
     *  the station slot mid-flow could overwrite it with pre-login cookies.
     *  MainActivity gates on a live (or partial) OAuth session, so calling
     *  this with no session — e.g. right after an explicit OAuth clear —
     *  is a no-op and never resurrects a cleared login. */
    private boolean suppressOAuthSave = false;

    private void saveOAuthOnly() {
        if (suppressOAuthSave || !visitedOAuthHost) return;
        if (acctKey == null || acctKey.length() == 0) return;
        try {
            getActiveCookieManager().flush();
            MainActivity.saveOAuthCookieSnapshot(LoginActivity.this, acctKey);
        } catch (Exception ignored) {}
    }

    private void saveOAuthOnlyAsync() {
        if (suppressOAuthSave || !visitedOAuthHost) return;
        if (acctKey == null || acctKey.length() == 0) return;
        final android.content.Context appCtx = getApplicationContext();
        final String oauthAk = acctKey;
        // 调用时捕获 generation，worker 内捕获有切换竞态窗口。
        final long[] oauthGens = MainActivity.captureOAuthGens();
        final long capturedAt = System.currentTimeMillis();
        new Thread(new Runnable() {
            @Override public void run() {
                try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
                try {
                    MainActivity.saveOAuthCookieSnapshotChecked(appCtx, oauthAk, capturedAt, oauthGens);
                } catch (Exception ignored) {}
            }
        }).start();
    }
    public static final String RESULT_CK_RESULT = "web_ck_result";
    public static final String RESULT_TOKEN = "web_token";
    public static final String RESULT_REFRESH = "web_refresh";
    public static final String RESULT_USER = "web_user";
    /** v2.2.3: full probe report JSON (tokens + via + per-endpoint hits). */
    public static final String RESULT_PROBE = "web_probe";
    /** v2.2.4: the station's own user id, read by the probe from the user
     *  object the site's frontend stored in its page storage (AgentRouter's
     *  API requires it as the New-Api-User header — bundle-verified). */
    public static final String RESULT_USER_ID = "web_user_id";
    /** v2.5.3: 「设为签到页」捕获——browse 模式下用户点该钮，把
     *  WebView 当前地址随结果带回，页面侧存进 st.ckPage。 */
    public static final String RESULT_CK_URL = "web_ck_url";
    public static final String RESULT_CK_BTN_SEL = "web_ck_btn_sel";
    public static final String RESULT_CK_BTN_TEXT = "web_ck_btn_text";
    public static final String RESULT_CK_STEPS = "web_ck_steps";
    public static final String RESULT_CK_ANCHOR = "web_ck_anchor";
    public static final String RESULT_CK_PICKED = "web_ck_picked";
    public static final String RESULT_CK_API = "web_ck_api";
    public static final String RESULT_CK_REGION = "web_ck_region";
    public static final String RESULT_CK_REGION_CLEARED = "web_ck_region_cleared";
    public static final String RESULT_PAGE_POINTS = "web_page_points";
    public static final String RESULT_CK_FRAME_PATH = "web_ck_frame_path";
    public static final String RESULT_CK_ALREADY_STRONG = "web_ck_already_strong";
    public static final String RESULT_LS_SNAP = "web_ls_snap";
    public static final String RESULT_KEY_PAGE = "web_key_page";
    public static final String RESULT_CAPTURED_KEYS = "web_captured_keys";
    public static final String RESULT_BANNED = "web_banned";
    public static final String RESULT_BAN_REASON = "web_ban_reason";
    public static final String RESULT_OAUTH_PROVIDER = "web_oauth_provider";
    private boolean detectedBanned = false;
    private String detectedBanReason = "";
    private String detectedOAuthProvider = "";
    private final java.util.LinkedHashSet<String> capturedKeys = new java.util.LinkedHashSet<String>();
    private String savedKeyPageUrl = null;
    private long activityStartedAt = 0L;
    private FrameLayout contentArea = null;
    private LinearLayout popupOverlay = null;
    private WebView popupWebView = null;
    private TextView popupTitleView = null;
    private int uiBarBg = 0;
    private int uiBarTx = 0;
    private int uiHairColor = 0;
    private int uiAccentColor = 0;
    private boolean uiNight = false;
    private int pendingFinishRetries = 0;
    private boolean desktopUaMode = false;
    private boolean linuxDoPreLoginActive = false;
    private String initialLoginUrl = "";
    private String lastOAuthErrorUrl = "";
    private Button backOriginBtn = null;
    private LinearLayout oauthHelpBar = null;
    private TextView oauthHelpMsg = null;
    // 桌面 UA 单源在 MirrorNativeKit.DESKTOP_WEB_UA，按 origin 持久。
    private boolean pickingBtn = false;
    private final java.util.ArrayList<JSONObject> markedSteps = new java.util.ArrayList<JSONObject>();
    private String markedStartUrl = null;
    private String pickSubMode = "final";
    private String pickBarDock = "bottom";
    private String learnedCkUrl = null;
    private String learnedCkSel = null;
    private String learnedCkTxt = null;
    private String learnedCkSteps = null;
    private String learnedCkAnchor = null;
    private String learnedCkApi = null;
    private String learnedCkFramePath = null;
    private boolean learnedAlreadyStrong = false;
    private String pickedRegionJson = null;
    private boolean regionCleared = false;
    private Double observedPagePoints = null;

    private String buildPickInitJson() {
        try {
            JSONObject o = new JSONObject();
            JSONArray arr = new JSONArray();
            for (int i = 0; i < markedSteps.size(); i++) arr.put(markedSteps.get(i));
            o.put("steps", arr);
            o.put("subMode", pickSubMode);
            o.put("dock", pickBarDock);
            if (hintJson != null && hintJson.length() > 2) {
                JSONObject hj = new JSONObject(hintJson);
                if (hj.optJSONObject("region") != null) o.put("region", hj.optJSONObject("region"));
                String ckText = hj.optString("text", "").trim();
                if (ckText.length() > 0) o.put("ckText", ckText);
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"steps\":[],\"subMode\":\"final\",\"dock\":\"bottom\"}";
        }
    }

    private WebView webView;
    private String mode = "login";
    private String hintJson = null;
    private boolean autoCkDone = false;
    private String startHost = "";
    private String startOrigin = "";
    private boolean startWasLogin = false;
    private boolean finished = false;
    private final Handler handler = new Handler(Looper.getMainLooper());

    /* v2.2.3 probe state (see captureAndFinish) */
    private boolean probeStarted = false;
    private boolean probeReported = false;
    private boolean probeAfterNav = false;
    private boolean probeTimeoutScheduled = false;
    private String probeJson = null;
    private String sessionNonce = "";

    private static String genSessionNonce() {
        byte[] b = new byte[18];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }

    /** The in-window probe script reports through this sink. */
    public class ProbeSink {
        @JavascriptInterface
        public void report(final String nonce, final String json) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !probeStarted || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameOrigin(webView.getUrl())) return;
                    probeJson = json;
                    probeReported = true;
                    finishWithProbe();
                }
            });
        }

        @JavascriptInterface
        public void oauthError(final String nonce, final String errUrl, final String errHint) {
            if (nonce == null || !nonce.equals(sessionNonce)) return;
            handler.post(new Runnable() { @Override public void run() { if (!finished) showOAuthRecoveryBanner(errUrl, errHint); } });
        }

        @JavascriptInterface
        public void gatewayError(final String nonce, final String errUrl, final int statusCode) {
            if (nonce == null || !nonce.equals(sessionNonce)) return;
            handler.post(new Runnable() { @Override public void run() { if (!finished) showGatewayErrorBanner(errUrl, statusCode); } });
        }

        @JavascriptInterface
        public void accountBanned(final String nonce, final String reason) {
            if (nonce == null || !nonce.equals(sessionNonce)) return;
            handler.post(new Runnable() {
                @Override public void run() {
                    detectedBanned = true;
                    String r = reason == null ? "" : reason.trim();
                    if (r.length() > 140) r = r.substring(0, 140);
                    if (r.length() > 0) detectedBanReason = r;
                    MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "WARN", "account-banned", startOrigin, 403,
                            "登录页检测到账号封禁" + (detectedBanReason.length() > 0 ? ("：" + detectedBanReason) : ""), false);
                }
            });
        }

        @JavascriptInterface
        public void authCheck(final String nonce, final String checkedUrl, final boolean ok) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || probeStarted || !"login".equals(mode)) return;
                    if (nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null) return;
                    String now = webView.getUrl();
                    if (ok && checkedUrl != null && checkedUrl.equals(now) && sameOrigin(now) && !isLoginFlowPath(now)) {
                        pendingFinishRetries = 0;
                        captureAndFinish();
                    } else if (!ok && checkedUrl != null && checkedUrl.equals(now) && sameOrigin(now) && !isLoginFlowPath(now) && pendingFinishRetries < 2) {
                        pendingFinishRetries++;
                        handler.postDelayed(new Runnable() {
                            @Override public void run() {
                                if (finished || probeStarted || webView == null) return;
                                String cur2 = webView.getUrl();
                                if (checkedUrl.equals(cur2) && sameOrigin(cur2) && !isLoginFlowPath(cur2)) {
                                    try {
                                        webView.evaluateJavascript(
                                                QUICK_AUTH_CHECK_JS + "(" + JSONObject.quote(sessionNonce) + "," + JSONObject.quote(cur2) + ")", null);
                                    } catch (Exception e) {
                                        pendingFinishUrl = null;
                                    }
                                } else {
                                    pendingFinishUrl = null;
                                }
                            }
                        }, 2000);
                    } else {
                        pendingFinishUrl = null;
                    }
                }
            });
        }
    }

    public class PickSink {
        @JavascriptInterface
        public void setSubMode(final String nonce, final String subMode) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    if ("step".equals(subMode) || "final".equals(subMode)) {
                        pickSubMode = subMode;
                    }
                }
            });
        }

        @JavascriptInterface
        public void setDock(final String nonce, final String dock) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    if ("top".equals(dock) || "bottom".equals(dock)) {
                        pickBarDock = dock;
                    }
                }
            });
        }

        private JSONObject sanitizeAnchorObj(String rawJson) {
            if (rawJson == null || rawJson.trim().length() < 2) return null;
            try {
                JSONObject src = new JSONObject(rawJson);
                JSONObject out = new JSONObject();
                String kw = src.optString("kw", "").trim();
                if (kw.length() > 48) kw = kw.substring(0, 48);
                if (kw.length() > 0) out.put("kw", kw);
                String ctx = src.optString("ctx", "").trim();
                if (ctx.length() > 80) ctx = ctx.substring(0, 80);
                if (ctx.length() > 0) out.put("ctx", ctx);
                JSONObject pos = src.optJSONObject("pos");
                if (pos != null && pos.has("rx") && pos.has("ry")) {
                    JSONObject p = new JSONObject();
                    p.put("rx", Math.max(0.0, Math.min(1.0, pos.optDouble("rx", 0.5))));
                    p.put("ry", Math.max(0.0, Math.min(1.0, pos.optDouble("ry", 0.5))));
                    p.put("rw", Math.max(0.0, Math.min(1.0, pos.optDouble("rw", 0.1))));
                    p.put("rh", Math.max(0.0, Math.min(1.0, pos.optDouble("rh", 0.05))));
                    if (pos.has("py")) p.put("py", Math.max(0.0, Math.min(1.0, pos.optDouble("py", 0.5))));
                    p.put("fix", pos.optInt("fix", 0) == 1 ? 1 : 0);
                    out.put("pos", p);
                }
                return out.length() > 0 ? out : null;
            } catch (Exception ignored) {
                return null;
            }
        }

        private JSONObject sanitizeRegionObj(String rawJson) {
            if (rawJson == null || rawJson.trim().length() < 2) return null;
            try {
                return BgPageExecLogic.cleanRegion(new JSONObject(rawJson));
            } catch (Exception ignored) {
                return null;
            }
        }

        /** AUTOCK/PICK 圈选确认（空串=清除已存区域）；同页续跑由 JS 侧完成，
         *  这里只落存，随最终结果回传 web 保存到站点配置。 */
        @JavascriptInterface
        public void regionPicked(final String nonce, final String regionJson) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    JSONObject reg = sanitizeRegionObj(regionJson);
                    if (reg != null) {
                        pickedRegionJson = reg.toString();
                        regionCleared = false;
                        showToast("已保存圈选区域", Toast.LENGTH_SHORT);
                    } else {
                        pickedRegionJson = null;
                        regionCleared = true;
                    }
                }
            });
        }

        @JavascriptInterface
        public void reportPagePoints(final String nonce, final double pts) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    if (!Double.isNaN(pts) && !Double.isInfinite(pts) && pts >= 0.0 && pts < 1e9) {
                        observedPagePoints = pts;
                    }
                }
            });
        }

        /** PICK 页圈选确认：保存区域并连同已录多步菜单一并回传（与 pickedFull 同口径）。 */
        @JavascriptInterface
        public void pickedRegion(final String nonce, final String url, final String regionJson) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !pickingBtn || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    if (url != null && url.length() > 0 && !sameSiteHost(url)) return;
                    JSONObject reg = sanitizeRegionObj(regionJson);
                    if (reg == null && (regionJson == null || regionJson.trim().length() > 0)) return;
                    pickingBtn = false;
                    saveAcctCookiesAsync();
                    pickedRegionJson = reg != null ? reg.toString() : null;
                    regionCleared = reg == null;
                    String cleanSteps = "";
                    int stepCount = 0;
                    String effectiveUrl = url;
                    if (!markedSteps.isEmpty()) {
                        JSONArray outArr = new JSONArray();
                        for (int i = 0; i < markedSteps.size() && outArr.length() < 4; i++) {
                            outArr.put(markedSteps.get(i));
                        }
                        stepCount = outArr.length();
                        if (stepCount > 0) cleanSteps = outArr.toString();
                        if (markedStartUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(markedStartUrl)) {
                            effectiveUrl = markedStartUrl;
                        }
                    }
                    showToast(reg != null
                            ? ("已保存圈选区域" + (stepCount > 0 ? ("（含 " + stepCount + " 步菜单路径）") : ""))
                            : "已清除圈选区域", Toast.LENGTH_SHORT);
                    final Intent data = new Intent();
                    if (effectiveUrl != null) data.putExtra(RESULT_CK_URL, effectiveUrl);
                    if (cleanSteps.length() > 0) data.putExtra(RESULT_CK_STEPS, cleanSteps);
                    if (pickedRegionJson != null) data.putExtra(RESULT_CK_REGION, pickedRegionJson);
                    if (regionCleared) data.putExtra(RESULT_CK_REGION_CLEARED, true);
                    if (observedPagePoints != null) data.putExtra(RESULT_PAGE_POINTS, observedPagePoints.doubleValue());
                    data.putExtra(RESULT_CK_PICKED, true);
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (finished) return;
                            finished = true;
                            saveAcctCookiesIfNeeded();
                            setResult(RESULT_OK, data);
                            finish();
                        }
                    }, 380);
                }
            });
        }


        @JavascriptInterface
        public void addStepEx(final String nonce, final String url, final String sel, final String txt, final String anchorJson) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !pickingBtn || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !MirrorNativeKit.isHttpOrHttpsUrl(webView.getUrl())) return;
                    if (markedSteps.size() >= 4) {
                        pickSubMode = "final";
                        return;
                    }
                    String sSel = sel != null ? sel.trim() : "";
                    String sTxt = txt != null ? txt.trim() : "";
                    if (sSel.length() > 200) sSel = sSel.substring(0, 200);
                    if (sTxt.length() > 40) sTxt = sTxt.substring(0, 40);
                    JSONObject anc = sanitizeAnchorObj(anchorJson);
                    if (sSel.length() == 0 && sTxt.length() == 0 && anc == null) return;
                    if (markedSteps.isEmpty() && url != null && MirrorNativeKit.isHttpOrHttpsUrl(url)) {
                        markedStartUrl = url;
                    }
                    try {
                        JSONObject item = new JSONObject();
                        if (sSel.length() > 0) item.put("sel", sSel);
                        if (sTxt.length() > 0) item.put("text", sTxt);
                        if (anc != null) {
                            if (anc.has("kw")) item.put("kw", anc.optString("kw", ""));
                            if (anc.has("ctx")) item.put("ctx", anc.optString("ctx", ""));
                            if (anc.has("pos")) item.put("pos", anc.optJSONObject("pos"));
                        }
                        markedSteps.add(item);
                    } catch (Exception ignored) {}
                    if (markedSteps.size() >= 4) pickSubMode = "final";
                    String label = sTxt.length() > 0 ? ("「" + sTxt + "」") : (anc != null && anc.has("ctx") ? ("图标(" + anc.optString("ctx", "").substring(0, Math.min(8, anc.optString("ctx", "").length())) + ")") : sSel);
                    showToast("已标记第 " + markedSteps.size() + " 步：" + label, Toast.LENGTH_SHORT);
                }
            });
        }

        @JavascriptInterface
        public void undoStep(final String nonce) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (!markedSteps.isEmpty()) {
                        markedSteps.remove(markedSteps.size() - 1);
                        if (markedSteps.isEmpty()) markedStartUrl = null;
                        showToast("已撤销上一步标记", Toast.LENGTH_SHORT);
                    }
                }
            });
        }

        @JavascriptInterface
        public void clearSteps(final String nonce) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || nonce == null || !sessionNonce.equals(nonce)) return;
                    markedSteps.clear();
                    markedStartUrl = null;
                    showToast("已清空已标记步骤", Toast.LENGTH_SHORT);
                }
            });
        }



        @JavascriptInterface
        public void pickedFull(final String nonce, final String url, final String sel, final String txt, final String stepsJson, final String anchorJson) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !pickingBtn || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    if (url != null && url.length() > 0 && !sameSiteHost(url)) return;
                    pickingBtn = false;
                    saveAcctCookiesAsync();
                    String cleanSteps = "";
                    int stepCount = 0;
                    String effectiveUrl = url;
                    if (!markedSteps.isEmpty()) {
                        JSONArray outArr = new JSONArray();
                        for (int i = 0; i < markedSteps.size() && outArr.length() < 4; i++) {
                            outArr.put(markedSteps.get(i));
                        }
                        stepCount = outArr.length();
                        if (stepCount > 0) cleanSteps = outArr.toString();
                        if (markedStartUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(markedStartUrl)) {
                            effectiveUrl = markedStartUrl;
                        }
                    } else if (stepsJson != null && stepsJson.trim().length() > 0) {
                        try {
                            JSONArray rawArr = new JSONArray(stepsJson);
                            JSONArray outArr = new JSONArray();
                            for (int i = 0; i < rawArr.length() && outArr.length() < 4; i++) {
                                JSONObject it = rawArr.optJSONObject(i);
                                if (it == null) continue;
                                String sSel = it.optString("sel", "").trim();
                                String sTxt = it.optString("text", "").trim();
                                if (sSel.length() > 200) sSel = sSel.substring(0, 200);
                                if (sTxt.length() > 40) sTxt = sTxt.substring(0, 40);
                                JSONObject sAnc = sanitizeAnchorObj(it.toString());
                                if (sSel.length() == 0 && sTxt.length() == 0 && sAnc == null) continue;
                                JSONObject clean = new JSONObject();
                                if (sSel.length() > 0) clean.put("sel", sSel);
                                if (sTxt.length() > 0) clean.put("text", sTxt);
                                if (sAnc != null) {
                                    if (sAnc.has("kw")) clean.put("kw", sAnc.optString("kw", ""));
                                    if (sAnc.has("ctx")) clean.put("ctx", sAnc.optString("ctx", ""));
                                    if (sAnc.has("pos")) clean.put("pos", sAnc.optJSONObject("pos"));
                                }
                                outArr.put(clean);
                            }
                            stepCount = outArr.length();
                            if (stepCount > 0) cleanSteps = outArr.toString();
                        } catch (Exception ignored) {}
                    }
                    JSONObject cleanAncObj = sanitizeAnchorObj(anchorJson);
                    String cleanAnchor = cleanAncObj != null ? cleanAncObj.toString() : "";
                    String cleanTxt = txt != null ? txt.trim() : "";
                    String kwPreview = cleanAncObj != null ? cleanAncObj.optString("kw", "") : "";
                    String label = kwPreview.length() > 0 ? ("「" + kwPreview + "」")
                            : (cleanTxt.length() > 0 ? ("「" + cleanTxt + "」") : (sel != null && sel.length() > 0 ? sel : "签到按钮"));
                    String stepTag = stepCount > 0 ? ("（含 " + stepCount + " 步菜单路径）") : "";
                    showToast("已选中签到按钮：" + label + stepTag, Toast.LENGTH_SHORT);
                    final Intent data = new Intent();
                    if (effectiveUrl != null) data.putExtra(RESULT_CK_URL, effectiveUrl);
                    if (sel != null) data.putExtra(RESULT_CK_BTN_SEL, sel);
                    if (txt != null) data.putExtra(RESULT_CK_BTN_TEXT, txt);
                    if (cleanSteps.length() > 0) data.putExtra(RESULT_CK_STEPS, cleanSteps);
                    if (cleanAnchor.length() > 0) data.putExtra(RESULT_CK_ANCHOR, cleanAnchor);
                    if (observedPagePoints != null) data.putExtra(RESULT_PAGE_POINTS, observedPagePoints.doubleValue());
                    data.putExtra(RESULT_CK_PICKED, true);
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (finished) return;
                            finished = true;
                            saveAcctCookiesIfNeeded();
                            setResult(RESULT_OK, data);
                            finish();
                        }
                    }, 380);
                }
            });
        }

        private String sanitizeFramePathJson(String rawJson) {
            if (rawJson == null || rawJson.trim().length() < 2) return null;
            try {
                JSONArray rawArr = new JSONArray(rawJson);
                JSONArray outArr = new JSONArray();
                for (int i = 0; i < rawArr.length() && outArr.length() < 4; i++) {
                    JSONObject it = rawArr.optJSONObject(i);
                    if (it == null) continue;
                    String fSel = it.optString("sel", "").trim();
                    String fSrc = it.optString("src", "").trim();
                    if (fSel.length() > 200) continue;
                    String lowSrc = fSrc.toLowerCase(java.util.Locale.US);
                    if (lowSrc.startsWith("javascript:") || lowSrc.startsWith("data:")
                            || lowSrc.startsWith("blob:") || lowSrc.startsWith("file:")) continue;
                    if (fSrc.length() > 320) fSrc = fSrc.substring(0, 320);
                    if (fSel.length() == 0 && fSrc.length() == 0) continue;
                    JSONObject clean = new JSONObject();
                    if (fSel.length() > 0) clean.put("sel", fSel);
                    if (fSrc.length() > 0) clean.put("src", fSrc);
                    outArr.put(clean);
                }
                return outArr.length() > 0 ? outArr.toString() : null;
            } catch (Exception ignored) {
                return null;
            }
        }

        /** 打开页面即见强已签文案（官网/App 已手动签）：只回传强证据，
         *  弱信号（disabled/说明文字）JS 侧不调用本方法。 */
        @JavascriptInterface
        public void alreadyStrongSeen(final String nonce, final String url) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || pickingBtn || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || !sameSiteHost(url)) return;
                    learnedAlreadyStrong = true;
                    if (learnedCkUrl == null) learnedCkUrl = url;
                }
            });
        }

        @JavascriptInterface
        public void learnedCheckin(final String nonce, final String url, final String sel, final String txt,
                                   final String stepsJson, final String anchorJson, final String apiJson,
                                   final String framePathJson, final boolean alreadyStrong) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || pickingBtn || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(url) || !sameSiteHost(url)) return;
                    learnedCkUrl = url;
                    learnedCkSel = (sel != null && sel.trim().length() > 0) ? sel.trim().substring(0, Math.min(200, sel.trim().length())) : null;
                    learnedCkTxt = (txt != null && txt.trim().length() > 0) ? txt.trim().substring(0, Math.min(40, txt.trim().length())) : null;
                    JSONObject anc = sanitizeAnchorObj(anchorJson);
                    learnedCkAnchor = anc != null ? anc.toString() : null;
                    learnedCkSteps = null;
                    if (stepsJson != null && stepsJson.trim().length() > 2) {
                        try {
                            JSONArray rawArr = new JSONArray(stepsJson);
                            JSONArray outArr = new JSONArray();
                            for (int i = 0; i < rawArr.length() && outArr.length() < 4; i++) {
                                JSONObject it = rawArr.optJSONObject(i);
                                if (it == null) continue;
                                String sSel = it.optString("sel", "").trim();
                                String sTxt = it.optString("text", "").trim();
                                JSONObject sAnc = sanitizeAnchorObj(it.toString());
                                if (sSel.length() == 0 && sTxt.length() == 0 && sAnc == null) continue;
                                JSONObject clean = new JSONObject();
                                if (sSel.length() > 0) clean.put("sel", sSel.substring(0, Math.min(200, sSel.length())));
                                if (sTxt.length() > 0) clean.put("text", sTxt.substring(0, Math.min(40, sTxt.length())));
                                if (sAnc != null) {
                                    if (sAnc.has("kw")) clean.put("kw", sAnc.optString("kw", ""));
                                    if (sAnc.has("ctx")) clean.put("ctx", sAnc.optString("ctx", ""));
                                    if (sAnc.has("pos")) clean.put("pos", sAnc.optJSONObject("pos"));
                                }
                                outArr.put(clean);
                            }
                            if (outArr.length() > 0) learnedCkSteps = outArr.toString();
                        } catch (Exception ignored) {}
                    }
                    learnedCkFramePath = sanitizeFramePathJson(framePathJson);
                    if (alreadyStrong) learnedAlreadyStrong = true;
                    learnedCkApi = null;
                    if (apiJson != null && apiJson.trim().length() > 2) {
                        try {
                            JSONObject ao = new JSONObject(apiJson);
                            String au = ao.optString("url", "").trim();
                            if (MirrorNativeKit.isHttpOrHttpsUrl(au) && sameSiteHost(au)) {
                                JSONObject cleanApi = new JSONObject();
                                cleanApi.put("url", au);
                                cleanApi.put("method", ao.optString("method", "POST").toUpperCase(java.util.Locale.US));
                                cleanApi.put("body", ao.optString("body", "").substring(0, Math.min(500, ao.optString("body", "").length())));
                                cleanApi.put("ct", ao.optString("ct", ""));
                                learnedCkApi = cleanApi.toString();
                            }
                        } catch (Exception ignored) {}
                    }
                    showToast("✓ 已自动学会本站签到，下次自动签", Toast.LENGTH_SHORT);
                }
            });
        }

        @JavascriptInterface
        public void openFrame(final String nonce, final String frameUrl) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !pickingBtn || webView == null || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(frameUrl) || !sameSiteHost(frameUrl)) return;
                    showToast("检测到内嵌签到页，正在进入供选按钮…", Toast.LENGTH_SHORT);
                    try { webView.loadUrl(frameUrl); } catch (Exception ignored) {}
                }
            });
        }
    }

    private static String extractKeyCandidate(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.length() < 12 || s.length() > 260) return null;
        if (s.contains("***") || s.contains("•••")) return null;
        java.util.regex.Matcher m1 = java.util.regex.Pattern.compile("(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}").matcher(s);
        if (m1.find()) return m1.group(0);
        java.util.regex.Matcher m2 = java.util.regex.Pattern.compile("(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}").matcher(s);
        if (m2.find()) return m2.group(0);
        if (s.length() >= 32 && s.length() <= 200 && s.matches("[A-Za-z0-9_\\-]+")
                && s.matches(".*[A-Za-z].*") && s.matches(".*[0-9].*")) {
            return s;
        }
        return null;
    }

    private void addCapturedKeyInternal(String raw) {
        String k = extractKeyCandidate(raw);
        if (k != null && capturedKeys.size() < 20) {
            capturedKeys.add(k);
        }
    }

    private void harvestClipboardKeyIfFresh() {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null
                    && cm.getPrimaryClip().getItemCount() > 0) {
                boolean fresh = true;
                if (Build.VERSION.SDK_INT >= 26 && cm.getPrimaryClipDescription() != null) {
                    long ts = cm.getPrimaryClipDescription().getTimestamp();
                    if (ts > 0L && ts < activityStartedAt - 1000L) fresh = false;
                }
                if (fresh) {
                    ClipData.Item it = cm.getPrimaryClip().getItemAt(0);
                    CharSequence t = it != null ? it.getText() : null;
                    if (t != null) addCapturedKeyInternal(t.toString());
                }
            }
        } catch (Exception ignored) {}
    }

    public class KeysSink {
        @JavascriptInterface
        public void reportKey(final String nonce, final String rawKey) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !"keys".equals(mode) || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    String k = extractKeyCandidate(rawKey);
                    if (k == null) return;
                    boolean isNew = capturedKeys.add(k);
                    if (isNew) {
                        String tail = k.length() > 4 ? k.substring(k.length() - 4) : k;
                        showToast("✓ 已捕获密钥（…" + tail + "）· 点「完成」带回入库", Toast.LENGTH_SHORT);
                    }
                }
            });
        }

        @JavascriptInterface
        public void reportBatch(final String nonce, final String keysJson, final boolean explicit) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || !"keys".equals(mode) || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    int before = capturedKeys.size();
                    try {
                        if (keysJson != null && keysJson.length() > 2) {
                            JSONArray arr = new JSONArray(keysJson);
                            for (int i = 0; i < arr.length(); i++) {
                                addCapturedKeyInternal(arr.optString(i, ""));
                            }
                        }
                    } catch (Exception ignored) {}
                    if (explicit) {
                        if (!capturedKeys.isEmpty()) {
                            String cur = webView != null ? webView.getUrl() : null;
                            if (savedKeyPageUrl == null && MirrorNativeKit.isHttpOrHttpsUrl(cur)) {
                                savedKeyPageUrl = cur;
                            }
                            showToast("✓ 已提取 " + capturedKeys.size() + " 把密钥，正在入库…", Toast.LENGTH_SHORT);
                            captureKeysStorageAndFinish(RESULT_OK);
                        } else {
                            showToast("本页暂未检测到明文密钥 · 请点击页面「显示/复制」后重试", Toast.LENGTH_LONG);
                        }
                    } else if (capturedKeys.size() > before) {
                        showToast("✓ 已自动捕获 " + capturedKeys.size() + " 把密钥", Toast.LENGTH_SHORT);
                    }
                }
            });
        }
    }

    private static final String KEYS_PASSIVE_JS =
            "(function(__NONCE__){if(window.__jzKeysPassiveOn)return;window.__jzKeysPassiveOn=1;"
            + "window.__jzNetKeys=window.__jzNetKeys||[];"
            + "function fullKey(s){if(!s)return null;var t=String(s).trim();if(t.length<12||t.length>260||/\\*{3,}|•{3,}/.test(t))return null;"
            + "var m=t.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=t.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "if(/^[A-Za-z0-9_\\-]{32,200}$/.test(t)&&/[A-Za-z]/.test(t)&&/[0-9]/.test(t))return t;return null;}"
            + "function emit(k){var fk=fullKey(k);if(!fk)return;if(window.__jzNetKeys.indexOf(fk)<0)window.__jzNetKeys.push(fk);"
            + "try{if(window.RelayKeysSink)RelayKeysSink.reportKey(__NONCE__,fk);}catch(e){}}"
            + "function scanObj(o,dep){if(!o||dep>5)return;if(typeof o==='string'){var fk=fullKey(o);if(fk&&/^(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_]/i.test(fk))emit(fk);return;}"
            + "if(Array.isArray(o)){for(var i=0;i<o.length&&i<100;i++)scanObj(o[i],dep+1);return;}"
            + "if(typeof o==='object'){var ks=Object.keys(o);for(var j=0;j<ks.length&&j<60;j++){var kk=ks[j],vv=o[kk];"
            + "if(typeof vv==='string'&&/(key|token|secret)/i.test(kk)&&!/(refresh|access_token|session|csrf|jwt|bearer|id_token)/i.test(kk)){emit(vv);}else if(typeof vv==='object'&&vv){scanObj(vv,dep+1);}}}}"
            + "function eatJson(txt){if(!txt||txt.length<12||txt.length>400000)return;try{var j=JSON.parse(txt);scanObj(j,0);}catch(e){}}"
            + "try{if(navigator.clipboard&&navigator.clipboard.writeText&&!navigator.clipboard.__jzKeyHook){var ow=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=function(t){try{emit(String(t||''));}catch(e){}return ow(t);};navigator.clipboard.__jzKeyHook=1;}}catch(e){}"
            + "try{if(!document.__jzExecKeyHook){var oe=document.execCommand.bind(document);document.execCommand=function(cmd){if(String(cmd).toLowerCase()==='copy'){try{var ae=document.activeElement;var sel=String(window.getSelection()||'');emit((ae&&ae.value)?String(ae.value):sel);}catch(e){}}return oe.apply(document,arguments);};document.__jzExecKeyHook=1;}}catch(e){}"
            + "try{document.addEventListener('copy',function(ev){try{var t='';if(ev.clipboardData&&ev.clipboardData.getData)t=ev.clipboardData.getData('text/plain')||'';if(!t){var ae=document.activeElement;t=(ae&&ae.value)?String(ae.value):String(window.getSelection()||'');}emit(t);}catch(e){}},true);}catch(e){}"
            + "try{var of=window.fetch;if(of&&!window.__jzFetchKeyHook){window.__jzFetchKeyHook=1;window.fetch=function(){return of.apply(this,arguments).then(function(r){try{var ct=(r.headers&&r.headers.get('content-type'))||'';if(r.status>=200&&r.status<300&&(ct.indexOf('json')>=0||!ct)){r.clone().text().then(eatJson).catch(function(){});}}catch(e){}return r;});};}}catch(e){}"
            + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;if(!XMLHttpRequest.prototype.__jzXhrKeyHook){XMLHttpRequest.prototype.__jzXhrKeyHook=1;XMLHttpRequest.prototype.open=function(m,u){this.__ku=u;return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{if(this.status>=200&&this.status<300)eatJson(this.responseText||'');}catch(e){}});return xs.apply(this,arguments);};}}catch(e){}"
            + "})";

    private static final String KEYS_EXTRACT_JS =
            "(function(__NONCE__){var out=[];"
            + "function add(s){if(!s)return;var str=String(s);if(/\\*{3,}|•{3,}/.test(str))return;"
            + "var ms=str.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/g)||[];"
            + "for(var i=0;i<ms.length;i++){if(out.indexOf(ms[i])<0)out.push(ms[i]);}"
            + "var ms2=str.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/g)||[];"
            + "for(var j=0;j<ms2.length;j++){if(out.indexOf(ms2[j])<0)out.push(ms2[j]);}"
            + "var trimmed=str.trim();if(trimmed.length>=40&&trimmed.length<=200&&/^[A-Za-z0-9_\\-]+$/.test(trimmed)&&/[A-Za-z]/.test(trimmed)&&/[0-9]/.test(trimmed)&&out.indexOf(trimmed)<0){out.push(trimmed);}}"
            + "if(Array.isArray(window.__jzNetKeys)){for(var n=0;n<window.__jzNetKeys.length;n++)add(window.__jzNetKeys[n]);}"
            + "var els=document.querySelectorAll('input,textarea,code,pre,[data-clipboard-text],[data-copy],[data-key],[data-token],tr,li,[class*=card i],[class*=row i],[class*=item i],[class*=token i],[class*=key i]');"
            + "for(var k=0;k<els.length&&out.length<20;k++){var el=els[k];"
            + "if(el.value)add(el.value);"
            + "['value','data-clipboard-text','data-copy','data-key','data-token','title'].forEach(function(a){var v=el.getAttribute&&el.getAttribute(a);if(v)add(v);});"
            + "if(el.tagName==='CODE'||el.tagName==='PRE'||(el.children&&el.children.length<=6)){var tx=(el.innerText||el.textContent||'');if(tx&&tx.length<=600)add(tx);}}"
            + "try{if(window.RelayKeysSink)RelayKeysSink.reportBatch(__NONCE__,JSON.stringify(out),true);}catch(e){}})";

    public class AutoCkSink {
        @JavascriptInterface
        public void done(final String nonce, final String payload) {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    if (finished || autoCkDone || nonce == null || !sessionNonce.equals(nonce)) return;
                    if (webView == null || !sameSiteHost(webView.getUrl())) return;
                    autoCkDone = true;
                    saveAcctCookiesIfNeeded();
                    final Intent data = new Intent();
                    if (payload != null && payload.length() > 0) {
                        data.putExtra(RESULT_CK_RESULT, payload);
                    }
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (finished) return;
                            finished = true;
                            saveAcctCookiesIfNeeded();
                            setResult(RESULT_OK, data);
                            finish();
                        }
                    }, 950);
                }
            });
        }
    }

    // ==AUTOCK-JS-BEGIN==
    private static String AUTOCK_JS_1 =
            "(function(__NONCE__,H){if(window.__JZ_AUTOCK_ON__)return;window.__JZ_AUTOCK_ON__=1;var D=document,dn=0;function ban(msg,ok){try{var b=D.getElementById('__jz_autock_ban');if(!b){b=D.createElement('div');b.id='__jz_autock_ban';b.style.cssText='position:fixed;left:12px;right:12px;top:10px;z-index:2147483647;padding:9px 14px;border-radius:12px;font-size:13px;font-weight:700;text-align:center;color:#fff;box-shadow:0 6px 20px rgba(0,0,0,.24);pointer-events:none;transition:background .2s ease;';(D.body||D.documentElement).appendChild(b);}b.style.background=ok?'#0e9f6e':'#0071e3';b.textContent=msg;}catch(e){}}function rp(o){if(dn)return;dn=1;o=o||{};try{if(H&&H.region)o.region=H.region;if(__regionCleared)o.regionCleared=1;}catch(eR){}try{if(o.pagePoints==null&&typeof scanPagePoints==='function'){var _pp=scanPagePoints();if(_pp!=null)o.pagePoints=_pp;}if(o.netPts==null&&typeof net!=='undefined'&&net&&net.pts!=null)o.netPts=net.pts;}catch(eP){}try{RelayAutoCkSink.done(__NONCE__,JSON.stringify(o));}catch(e){}}function vs(e,_d){if(!e||e.nodeType!==1)return 0;var p=e,w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var isFix=0;while(p&&p.nodeType===1){if(p.hidden||(p.getAttribute&&p.getAttribute('aria-hidden')==='true'))return 0;try{var s=w.getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return 0;if(s.position==='fixed')isFix=1;if(p===e&&s.pointerEvents==='none'&&!e.disabled&&!(e.getAttribute&&e.getAttribute('aria-disabled')==='true')&&e.tagName!=='BUTTON'&&e.tagName!=='INPUT')return 0;}catch(ex){}if(p.tagName==='BODY')break;p=p.parentElement;}if(w.innerWidth>40){var r=e.getClientRects?e.getClientRects():[1];if(!r||!r.length)return 0;var b=e.getBoundingClientRect();if(b.width<1||b.height<1)return 0;if(b.right<=0||b.left>=w.innerWidth)retur"
            + "n 0;if(isFix&&(b.bottom<=0||b.top>=w.innerHeight))return 0;}if(e.ownerDocument&&e.ownerDocument!==D&&!(_d>6)){try{var it=docFrameItem(e.ownerDocument);if(it&&it.frame&&!vs(it.frame,(_d||0)+1))return 0;}catch(ex2){}}return 1;}function isDis(e){if(!e)return 0;if(e.disabled||e.getAttribute('aria-disabled')==='true')return 1;var cl=String((typeof e.className==='string'?e.className:(e.getAttribute&&e.getAttribute('class')))||'');if(/(?:^|\\s)(?:is-disabled|disabled|ant-btn-disabled|n-button--disabled|semi-button-disabled|el-button--disabled|btn-disabled)(?:\\s|$)/i.test(cl))return 1;try{var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var csDis=w.getComputedStyle(e);if(csDis.pointerEvents==='none'&&(csDis.cursor==='not-allowed'||parseFloat(csDis.opacity)<0.6))return 1;}catch(ex){}return 0;}function safeClick(e){if(!e)return 0;try{e.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(ex1){try{e.scrollIntoView(true);}catch(ex2){}}var vw=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cx=0,cy=0;try{var b=e.getBoundingClientRect();cx=b.left+b.width/2;cy=b.top+b.height/2;}catch(ex3){}try{if(typeof vw.PointerEvent==='function'){e.dispatchEvent(new vw.PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1,isPrimary:true,pointerType:'touch'}));}e.dispatchEvent(new vw.MouseEvent('mousedown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1}));if(typeof vw.PointerEvent==='function'){e.dispatchEvent(new vw.PointerEvent('pointerup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0,isPrimary:true,pointerType:'touch'}));}e.dispatchEvent(new vw.MouseEvent('mouseup',{bubbles:true,cancelable:true,com"
            + "posed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0}));if(typeof e.click==='function'){e.click();}else{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0}));}return 1;}catch(ex4){try{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,view:vw}));return 1;}catch(ex5){return 0;}}}function tx(e){return String(e&&(e.innerText||e.textContent||e.value||e.getAttribute('aria-label')||e.getAttribute('title'))||'').replace(/\\s+/g,' ').trim();}function allDocsMeta(){var now=Date.now();try{if(typeof __metaCache!=='undefined'&&__metaCache&&now-__metaAt<200)return __metaCache;}catch(eC){}var docs=[],frames=[],cross=0,blind=0,notReady=0,depthHit=0,seen=[],q=[{doc:D,depth:0,ox:0,oy:0,frame:null}];while(q.length){var it=q.shift(),doc=it.doc;if(!doc||seen.indexOf(doc)>=0)continue;seen.push(doc);docs.push(doc);frames.push(it);try{if(!doc.body||(doc.readyState&&doc.readyState!=='complete'))notReady++;}catch(eR){notReady++;}var ifs=[];try{ifs=doc.querySelectorAll?doc.querySelectorAll('iframe'):[];}catch(eQ){ifs=[];}if(it.depth>=5){if(ifs.length)depthHit=1;continue;}for(var i=0;i<ifs.length;i++){var f=ifs[i],cd=null;try{cd=f.contentDocument;}catch(eX){cd=null;}if(!cd||!cd.body){var src='';try{src=String(f.src||(f.getAttribute&&f.getAttribute('src'))||'');}catch(eS){}if(src&&src!=='about:blank'){cross++;if(!/challenges\\.cloudflare|turnstile|hcaptcha|recaptcha|captcha/i.test(src))blind++;}continue;}if(seen.indexOf(cd)>=0)continue;var r={left:0,top:0};try{r=f.getBoundingClientRect();}catch(eB){}try{var _src2=String(f.src||(f.getAttribute&&f.getAttribute('src'))||'');if(_src2&&_src2!=='about:blank'&&r.width>=120&&r.height>=80&&cd.body&&!cd.body.children.length&&!String(cd.body.innerText||cd.body"
            + ".textContent||'').trim())notReady++;}catch(eE){}q.push({doc:cd,depth:it.depth+1,ox:it.ox+(r.left||0)+(f.clientLeft||0),oy:it.oy+(r.top||0)+(f.clientTop||0),frame:f});}}var meta={docs:docs,frames:frames,cross:cross,blind:blind,notReady:notReady,depthHit:depthHit};try{__metaCache=meta;__metaAt=now;}catch(eW){}return meta;}\nfunction allDocs(){return allDocsMeta().docs;}\nfunction docFrameItem(doc){var fr=allDocsMeta().frames;for(var i=0;i<fr.length;i++)if(fr[i].doc===doc)return fr[i];return null;}\nfunction topRect(e){if(!e)return{left:0,top:0,right:0,bottom:0,width:0,height:0};var r=e.getBoundingClientRect();var it=(e.ownerDocument&&e.ownerDocument!==D)?docFrameItem(e.ownerDocument):null;var ox=it?it.ox:0,oy=it?it.oy:0;return{left:r.left+ox,top:r.top+oy,right:r.right+ox,bottom:r.bottom+oy,width:r.width,height:r.height};}\n"
            + "function normRegion(raw){if(!raw||typeof raw!=='object')return null;var x=Number(raw.x),y=Number(raw.y),w=Number(raw.w),h=Number(raw.h);if(!isFinite(x)||!isFinite(y)||!isFinite(w)||!isFinite(h))return null;if(w<0.02||h<0.015||x<-0.01||y<-0.01||x>1||y>1||x+w>1.01||y+h>1.01)return null;function r3(n){return Math.round(Math.max(0,Math.min(1,n))*1000)/1000;}var out={x:r3(x),y:r3(y),w:r3(w),h:r3(h)};var sy=Number(raw.sy);if(isFinite(sy)&&sy>=0&&sy<100000)out.sy=Math.round(sy);var fsy=Number(raw.fsy);if(isFinite(fsy)&&fsy>=0&&fsy<100000)out.fsy=Math.round(fsy);var csy=Number(raw.csy);if(isFinite(csy)&&csy>=0&&csy<100000)out.csy=Math.round(csy);if(typeof raw.csel==='string'&&raw.csel.trim()&&raw.csel.length<=180)out.csel=raw.csel.trim();var fx=Number(raw.fx),fy=Number(raw.fy),fw=Number(raw.fw),fh=Number(raw.fh);if(isFinite(fx)&&isFinite(fy)&&isFinite(fw)&&isFinite(fh)&&fw>=0.02&&fh>=0.015&&fx>=-0.05&&fy>=-0.05&&fx<=1.05&&fy<=1.05){out.fx=r3(fx);out.fy=r3(fy);out.fw=r3(fw);out.fh=r3(fh);}if(typeof raw.bsel==='string'&&raw.bsel.trim()&&raw.bsel.length<=200)out.bsel=raw.bsel.trim();if(typeof raw.bkw==='string'&&raw.bkw.trim()&&raw.bkw.length<=40)out.bkw=raw.bkw.trim();return out;}\n"
            + "function inCkRegion(e,reg){reg=normRegion(reg);if(!e||!reg)return 0;if(reg.fx!=null&&reg.fy!=null&&reg.fw>=0.02&&reg.fh>=0.015&&e.ownerDocument&&e.ownerDocument!==D){var fw0=(e.ownerDocument.defaultView&&e.ownerDocument.defaultView.innerWidth)||0,fh0=(e.ownerDocument.defaultView&&e.ownerDocument.defaultView.innerHeight)||0;if(fw0>40&&fh0>40){var br=e.getBoundingClientRect(),fcx=(br.left+br.width/2)/fw0,fcy=(br.top+br.height/2)/fh0;if(fcx>=reg.fx-0.03&&fcx<=reg.fx+reg.fw+0.03&&fcy>=reg.fy-0.04&&fcy<=reg.fy+reg.fh+0.04)return 2;}}var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var r=topRect(e),cx=(r.left+r.width/2)/vw,cy=(r.top+r.height/2)/vh;if(cx<reg.x||cx>reg.x+reg.w||cy<reg.y||cy>reg.y+reg.h)return 0;var full=(r.left/vw>=reg.x-0.01&&(r.left+r.width)/vw<=reg.x+reg.w+0.01&&r.top/vh>=reg.y-0.01&&(r.top+r.height)/vh<=reg.y+reg.h+0.01)?2:1;return full;}\nfunction isRealControl(e){if(!e)return 0;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(e.tagName==='BUTTON'||r==='button')return 1;if(e.tagName==='INPUT'){var tp=String((e.getAttribute&&e.getAttribute('type'))||'').toLowerCase();return(tp==='button'||tp==='submit'||tp==='')?1:0;}if(e.tagName==='A'){var hr=String((e.getAttribute&&e.getAttribute('href'))||'');return(hr&&hr.indexOf('javascript:')!==0)?1:0;}return 0;}\n"
            + "function isBadAncestor(e){if(!e)return 0;var n=e;while(n&&n.nodeType===1){var r=String((n.getAttribute&&n.getAttribute('role'))||'').toLowerCase();if(r==='tabpanel')return 0;if(r==='tab'||r==='tablist'||r==='menu'||r==='menubar'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio'||r==='navigation'||r==='complementary')return 1;if(n.tagName==='NAV'||n.tagName==='ASIDE'||n.tagName==='HEADER')return 1;if(/^H[1-6]$/.test(n.tagName||'')&&!isRealControl(e)&&!structKind(e))return 1;var cl=String(typeof n.className==='string'?n.className:'');if(cl&&/(?:^|[-_\\s])(sidebar|sidenav|navbar|tab-item|menu-item|tabs-nav|tablist)(?:[-_\\s]|$)/i.test(cl)&&!/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl))return 1;if(n.tagName==='BODY')break;n=n.parentElement;}return 0;}\nfunction waitWord(){try{if(H&&H.text)return String(H.text);if(H&&H.anchor&&H.anchor.kw)return String(H.anchor.kw).split(/[\\/|]/)[0];}catch(e){}return'签到按钮';}\nfunction regionPrompt(){return'没找到『'+waitWord()+'』，请圈出点击区域';}\nfunction exactStable(){var meta=allDocsMeta();var elapsed=Date.now()-startAt;var sig=meta.docs.length+'/'+meta.cross+'/'+meta.notReady;try{sig+='/'+(((D.body&&D.body.innerText)||'').length>>6);}catch(eS){}var now=Date.now();try{if(__exactMissSig!==sig){__exactMissSig=sig;__exactMissAt=now;}}catch(eM){}if(meta.notReady)return 0;try{if(chDom()&&!cf())return 0;}catch(eC){}try{if(hasSkeleton())return 0;}catch(eK){}try{if(typeof __exactForce!=='undefined'&&__exactForce)return 1;}catch(eF){}if(elapsed>=6000)return 1;var missAt=0;try{missAt=__exactMissAt||0;}catch(eA){}return(elapsed>=1600&&missAt&&now-missAt>=800)?1:0;}\n"
            + "function resolveExactTarget(c){if(!c)return null;if(isRealControl(c)||structKind(c))return c;var n=c;for(var d=0;d<4&&n;d++){n=n.parentElement;if(!n||n.nodeType!==1)break;if(isRealControl(n)||structKind(n))return n;if(n.tagName==='BODY')break;}if(c.getAttribute&&(c.getAttribute('onclick')||(c.getAttribute('tabindex')!==null&&c.getAttribute('tabindex')!=='-1')))return c;if((c.tagName==='DIV'||c.tagName==='LI'||c.tagName==='SUMMARY')&&isOperable(c))return c;return null;}\nfunction findCustomExact(){if(!H||!H.text)return null;var want=String(H.text).replace(/\\s+/g,'').toLowerCase();if(!want)return null;var list;try{list=qaAll(INTER_SEL+',div,span,summary,li');}catch(e){return null;}var en=[],dis=[],seenT=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'').toLowerCase();if(!s||s!==want)continue;var target=resolveExactTarget(c);if(!target||seenT.indexOf(target)>=0)continue;if(isBadAncestor(target)||inTabTitle(target)||isTabLike(target))continue;if(isTried(target))continue;seenT.push(target);var tr=topRect(target);var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var inView=(tr.bottom>0&&tr.top<vh&&tr.right>0&&tr.left<vw)?0:1;var cand={e:target,t:tx(target)||t,nav:0,by:'exact-text',kind:structKind(target)||btnKind(target),inIf:target.ownerDocument!==D,_iv:inView,_ord:i};if(isDis(target)){cand.dis=1;dis.push(cand);}else en.push(cand);}function cmp(a,b){return(a._iv-b._iv)||(a._ord-b._ord);}en.sort(cmp);dis.sort(cmp);var pick=en[0]||dis[0]||null;if(pick){delete pick._iv;delete pick._ord;}return pick;}\n"
            + "function stripDynAmt(s){return String(s||'').replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥￥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|积分|额度|usd|cny|rmb|days?|pts?)?/gi,'').replace(/[\\s+·•:：\\-—_.,!?！？，。]+/g,'').toLowerCase();}function normCustomTxt(s){return String(s||'').replace(/[\\s，。、；：！？·•\\-—_()（）\\[\\]【】「」『』'\"“”‘’.,:;!?|\\/\\\\+*#$¥￥€£%🎁]/g,'').toLowerCase();}function customVariantKind(s,want){if(!s||!want||s===want)return '';if(/明细|记录|历史|详情|说明|规则|列表|累计|总计|查看/.test(s))return '';var core=want.replace(/^(立即|马上|点击|今日|每日|去|一键)/,'');if(AL.test(s)&&(s.indexOf(core)>=0||s.indexOf(want)>=0))return 'already';if(BD.test(s))return '';var ds=stripDynAmt(s),dw=stripDynAmt(want);if(ds&&dw&&ds.length>=2&&ds===dw&&(/\\d/.test(s)||/\\d/.test(want)))return 'variant';var extra='';if(s.indexOf(want)>=0)extra=s.replace(want,'');else if(want.indexOf(s)>=0)extra=want.replace(s,'');else return '';if(!extra)return '';if(/^(额度|奖励|福利|积分|金币|礼包|红包|刀|元|立即|马上|点击|今日|每日|去|现在|一键|usd|cny|[0-9]+)+$/i.test(extra))return 'variant';return '';}function findCustomVariant(){if(!H||!H.text)return null;var want=normCustomTxt(H.text);if(!want)return null;var list;try{list=qaAll(INTER_SEL+',div,span,summary,li');}catch(e){return null;}var en=[],dis=[],al=[],seenT=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c))continue;var texts=[tx(c)];try{var _al=c.getAttribute&&c.getAttribute('aria-label');if(_al)texts.push(_al);var _ti=c.getAttribute&&c.getAttribute('title');if(_ti)texts.push(_ti);}catch(eA){}var kind='',t='';for(var j=0;j<texts.length;j++){var s=normCustomTxt(texts[j]);if(!s||s.length>24)continue;var k=customVariantKind(s,want);if(k){kind=k;t=texts[j];break;}}if(!kind)continue;var target=resolveExactTarget(c);if(!target||seenT.indexOf(target)>=0)continue;if(isBadAncestor(target)||inTabTitle"
            + "(target)||isTabLike(target))continue;if(isTried(target))continue;if(kind==='already'&&!isRealControl(target)&&!structKind(target)&&!isDis(target))continue;seenT.push(target);var cand={e:target,t:tx(target)||t,nav:0,by:'custom-variant',kind:structKind(target)||btnKind(target),inIf:target.ownerDocument!==D,_ord:i};if(kind==='already'){cand.al=1;al.push(cand);}else if(isDis(target)){cand.dis=1;dis.push(cand);}else en.push(cand);}function cmp(a,b){return a._ord-b._ord;}en.sort(cmp);dis.sort(cmp);al.sort(cmp);var pick=en[0]||al[0]||dis[0]||null;if(pick)delete pick._ord;return pick;}\n"
            + "function regionBtnIn(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;if(reg.bsel){var dsB=allDocs();for(var bi=0;bi<dsB.length;bi++){try{var bnl=dsB[bi].querySelectorAll(reg.bsel);for(var bj=0;bj<bnl.length;bj++){var bq=bnl[bj];if(!bq||!vs(bq)||isTried(bq)||inTabTitle(bq)||isBadAncestor(bq))continue;var bqt=tx(bq),bqs=bqt.replace(/\\s+/g,'');if(DEL_BD.test(bqs)||AL.test(bqs))continue;if(reg.bkw){var _bs1=stripDynAmt(bqt),_bs2=stripDynAmt(reg.bkw);if(_bs1&&_bs2&&_bs1.length>=2&&_bs2.length>=2&&_bs1.indexOf(_bs2)<0&&_bs2.indexOf(_bs1)<0)continue;}return{e:bq,t:bqt||reg.bkw||'圈选按钮',nav:0,by:'region-custom',kind:structKind(bq)||btnKind(bq),inIf:bq.ownerDocument!==D,dis:isDis(bq)?1:0};}}catch(eBs){}}}var list;try{list=qaAll(INTER_SEL+',div,span');}catch(e){return null;}var cands=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isTried(c))continue;var role=String((c.getAttribute&&c.getAttribute('role'))||'').toLowerCase();if(role==='tab'||role==='menuitem'||role==='tablist')continue;if(/^H[1-6]$/.test(c.tagName||'')||inTabTitle(c)||isBadAncestor(c))continue;var real=isRealControl(c)||structKind(c);if(!real&&!((c.tagName==='DIV'||c.tagName==='LI')&&isOperable(c)))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36)continue;if(DEL_BD.test(s)||AL.test(s))continue;var inside=inCkRegion(c,reg);if(!inside)continue;var r=topRect(c);cands.push({e:c,t:t,nav:0,by:'region-custom',kind:structKind(c)||btnKind(c),inIf:c.ownerDocument!==D,dis:isDis(c)?1:0,_in:inside,_real:real?1:0,_area:r.width*r.height,_ord:i});}var pool=cands.filter(function(a){return!cands.some(function(b){return a!==b&&b.e.contains&&a.e.contains&&a.e.contains(b.e)&&b._real;});});if(!pool.length)return null;pool.sort(function(a,b){if(b._real!==a._real)return b._real-a._real;i"
            + "f(a._area>=b._area*2)return-1;if(b._area>=a._area*2)return 1;return(b._in-a._in)||(b._area-a._area)||(a._ord-b._ord);});var pick=pool[0];delete pick._in;delete pick._real;delete pick._area;delete pick._ord;if(!pick.dis)delete pick.dis;return pick;}\nfunction regionAlreadyIn(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;if(reg.bsel){var dsA=allDocs();for(var ai=0;ai<dsA.length;ai++){try{var anl=dsA[ai].querySelectorAll(reg.bsel);for(var aj=0;aj<anl.length;aj++){var aq=anl[aj];if(!aq||!vs(aq)||inTabTitle(aq)||isBadAncestor(aq))continue;var aqt=tx(aq),aqs=aqt.replace(/\\s+/g,'');if(aqs&&aqs.length<=42&&AL.test(aqs)&&(isRealControl(aq)||structKind(aq)||isDis(aq)))return{e:aq,t:aqt,alTxt:1,by:'region-already'};}}catch(eAs){}}}var list;try{list=qaAll(INTER_SEL+',div,span');}catch(e){return null;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||isBadAncestor(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>42||!AL.test(s))continue;if(!inCkRegion(c,reg))continue;if(isRealControl(c)||structKind(c)||isDis(c))return{e:c,t:t,alTxt:1,by:'region-already'};}return null;}\nfunction deepElFromPoint(px,py){var curDoc=D,cx=px,cy=py,hit=null;for(var dep=0;dep<6&&curDoc&&curDoc.elementFromPoint;dep++){hit=curDoc.elementFromPoint(cx,cy);if(!hit)return null;while(hit&&hit.shadowRoot&&hit.shadowRoot.elementFromPoint){var sh=hit.shadowRoot.elementFromPoint(cx,cy);if(!sh||sh===hit)break;hit=sh;}if(hit&&hit.tagName==='IFRAME'){try{var cd=hit.contentDocument;if(cd&&cd.elementFromPoint){var fr=hit.getBoundingClientRect();cx-=fr.left+(hit.clientLeft||0);cy-=fr.top+(hit.clientTop||0);curDoc=cd;continue;}}catch(eIf){}}break;}return hit;}\n"
            + "function regionPointCand(regRaw){var reg=normRegion(regRaw||(H&&H.region));if(!reg)return null;try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var hit=null;if(reg.fx!=null&&reg.fy!=null&&reg.fw>=0.02&&reg.fh>=0.015){var frs=allDocsMeta().frames;for(var fi=1;fi<frs.length;fi++){var fd=frs[fi].doc,fw1=(fd&&fd.defaultView&&fd.defaultView.innerWidth)||0,fh1=(fd&&fd.defaultView&&fd.defaultView.innerHeight)||0;if(fd&&fd.elementFromPoint&&fw1>40&&fh1>40){var fhHit=fd.elementFromPoint((reg.fx+reg.fw/2)*fw1,(reg.fy+reg.fh/2)*fh1);if(fhHit&&fhHit.nodeType===1&&fhHit!==fd.body&&fhHit!==fd.documentElement){hit=fhHit;break;}}}}if(!hit){var px=(reg.x+reg.w/2)*vw,py=(reg.y+reg.h/2)*vh;hit=deepElFromPoint(px,py);}if(!hit||hit.nodeType!==1||hit===D.body||hit===D.documentElement)return null;var ctl=(hit.closest)?hit.closest('button,a,[role=button],input[type=button],input[type=submit]'):null;var el=(ctl&&vs(ctl)&&inCkRegion(ctl,reg))?ctl:hit;if(!vs(el)||isTried(el)||inTabTitle(el)||isBadAncestor(el))return null;var t=tx(el),s=t.replace(/\\s+/g,'');if(DEL_BD.test(s))return null;if(!ctl&&!isRealControl(el)&&!structKind(el)&&!isOperable(el)&&s.length>28)return null;if(AL.test(s))return{e:el,t:t,alTxt:1,by:'region-point'};if(isDis(el))return{e:el,t:t||'圈选区域',dis:1,by:'region-point'};return{e:el,t:t||'圈选区域',nav:0,by:'region-point',kind:structKind(el)||btnKind(el),inIf:el.ownerDocument!==D};}catch(e){return null;}}\n"
            + "function scanPagePoints(){try{var ds=allDocs(),raw='';for(var di=0;di<ds.length;di++){try{raw+='\\n'+((ds[di].body&&ds[di].body.innerText)||'');}catch(eD){}}if(!raw||raw.length<4)return null;var lines=raw.split(/[\\r\\n]+/).map(function(x){return x.replace(/\\s+/g,' ').trim();}).filter(Boolean);var POS=/^(?:当前积分|可用积分|剩余积分|我的积分|积分余额|积分账户|current\\s*points?|available\\s*points?|points?\\s*balance)/i;var NEG=/累计|已用|已消耗|流水|变动|明细|规则|说明|总计|抽奖|兑换/i;for(var i=0;i<lines.length&&i<300;i++){var ln=lines[i];if(ln.length>64||NEG.test(ln))continue;if(!POS.test(ln))continue;var m1=ln.match(/(?:当前积分|可用积分|剩余积分|我的积分|积分余额|points?\\s*balance)[^\\d]{0,12}(\\d[\\d,]*(?:\\.\\d{1,4})?)/i);if(m1){var v1=parseFloat(m1[1].replace(/,/g,''));if(isFinite(v1)&&v1>=0&&v1<1e9)return v1;}for(var j=1;j<=3&&i+j<lines.length;j++){var nl=lines[i+j];if(/^\\d[\\d,]*(?:\\.\\d{1,4})?(?:\\s*积分)?$/.test(nl)){var v2=parseFloat(nl.replace(/[^0-9.]/g,''));if(isFinite(v2)&&v2>=0&&v2<1e9)return v2;}}}var m3=raw.match(/变动后余额\\s*[:：]?\\s*(\\d[\\d,]*(?:\\.\\d{1,4})?)/);if(m3){var v3=parseFloat(m3[1].replace(/,/g,''));if(isFinite(v3)&&v3>=0&&v3<1e9)return v3;}}catch(ePt){}return null;}function walkRoots(root,out){if(!root)return;out.push(root);try{var all=root.querySelectorAll('*');for(var i=0;i<all.length;i++)if(all[i].shadowRoot)walkRoots(all[i].shadowRoot,out);}catch(e){}}function qaAll(sel){var out=[],ds=allDocs(),roots=[];for(var d=0;d<ds.length;d++)walkRoots(ds[d],roots);for(var i=0;i<roots.length;i++){try{var nl=roots[i].querySelectorAll(sel);for(var j=0;j<nl.length;j++)out.push(nl[j]);}catch(e){}}return out;}function hasSkeleton(){var sk=qaAll('.ant-spin-spinning,.el-loading-mask,.n-spin-body,[aria-busy=true],[class*=skeleton i]');for(var i=0;i<sk.length;i++)if(vs(sk[i])){var b=sk[i].getBoundingClientRect();if(b.width>=60&&b.height>=40)r"
            + "eturn 1;}return 0;}var scrollStage=0;function tryScrollScan(){if(scrollStage>=3)return 0;var docH=(D.documentElement&&D.documentElement.scrollHeight)||0,vh=window.innerHeight||800;if(docH<=vh+120)return 0;scrollStage++;var y=scrollStage===1?Math.round(docH*0.42):(scrollStage===2?Math.round(docH*0.82):0);try{window.scrollTo(0,y);}catch(e){}return 1;}var CH_SEL=\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey],[id*='cf-chl-widget'],[id*='turnstile' i],[class*='turnstile' i]\";var CH_RE=/安全验证|请完成安全验证|安全校验|人机校验|Cloudflare\\s*人机|Turnstile\\s*token|请验证您是真人|请完成验证|人机验证|Verify you are human|Checking your browser/i;var CH_ERR=/turnstile|captcha|安全验证|人机验证|人机校验|请完成验证/i;var LOAD_RE=/^(加载中|载入中|loading|正在加载|请稍候)[\\.…]*$/i;var CL=/签到|领取|打卡|福利|补满|check[\\s-]?in|daily\\s?check|claim/i;var EXACT=/^(签到|领取|打卡|立即领取|立即签到|点击签到|每日签到|马上签到|领取额度|领取福利|补满额度|每日打卡|check[\\s-]?in|claim|claim\\s?now)$/i;var STRONG=/立即签到|点击签到|每日签到|马上签到|签到领|打卡签到|领取今日|领取奖励|立即领取|领取额度|每日打卡|check[\\s-]?in|claim\\s?now/i;var AL=/已签到|已领取|已打卡|签到完成|已连续签到|明日再来|明天再来|今日已签|今日已领|已完成签到|已补满|额度已满|今日已满|无可领|无需领取|暂不可领|已领完|already.*check|claimed/i;var OK=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|补满成功|已补满|补足成功|额度已发放|奖励已发放|发放成功|恭喜获得|check[\\s-]?in.*success|claimed.*success/i;var BD=/退出|注销|删除|重置|logout|delete|说明|规则|记录|历史|日志|排行|新窗口|打开|加入|邀请|教程|文档|保存|修改|更新|编辑|取消|关闭|返回|设置|评论|推广|发帖|转发|抽奖|兑换|购买|充值|支付|订阅/i;var DEL_BD=/退出|注销|删除|logout|delete/i;var SUB_P=/福利|活动|奖励|任务|积分|资产|钱包|余额|个人|账户|账号|中心|更多|菜单|功能|签到|其他|welfare|reward|bonus|activity|account|wallet|profile|more|menu/i;function strongAlTxt(t){var s=String(t||'').replace(/\\s+/g,' ').trim();if(!s||s.length>40)return false;if(s.length>24&&/[一-鿿]/.test(s))return false;if(/尚未|未签到|未领取|未打卡|还没有|没签到|昨日|昨天|明细|记录|历史|公告|说明|规则|详情|列表|累计/.test(s)"
            + ")return false;if(/not (already|checked|claimed|signed)|unclaimed|not yet|yesterday/i.test(s))return false;var m=s.match(/^(今日已签到|今日已领取|今日已领|已完成今日签到|今日签到完成)/);if(m){var r=s.slice(m[1].length);return r.length<=10&&(r===''||/^[\\s，。,.!！:：+＋]/.test(r));}var e=s.match(/^(already checked in today|already claimed today|checked in today|claimed today.s reward)/i);if(e){var r2=s.slice(e[1].length);return r2.length<=10&&(r2===''||/^[\\s,.!]/.test(r2));}return false;}function strongAl(t,dis){if(strongAlTxt(t))return true;var x=String(t||'').replace(/\\s+/g,'');return !!dis&&/^(已签到|已打卡|今日已签)$/.test(x);}function inBadCtx(e){try{var c=e,n=0;while(c&&c.nodeType===1&&n<6){var cl=String(typeof c.className==='string'?c.className:'')+' '+String(c.id||'');if(/announce|notice|history|record|news|article/i.test(cl))return 1;c=c.parentElement;n++;}}catch(x){}return 0;}function isStatusCtx(e){if(!e)return 0;if(isRealControl(e)||structKind(e)||isDis(e))return 1;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='status'||r==='alert')return 1;if(e.getAttribute&&e.getAttribute('aria-live'))return 1;var cl=String(typeof e.className==='string'?e.className:'')+' '+String(e.id||'');if(/status|state|result|checkin|sign|claim|reward|daily/i.test(cl))return 1;return 0;}function hasClickableCkBtn(){try{var ex=findCustomExact();if(ex&&!ex.dis)return 1;var vr=findCustomVariant();if(vr&&!vr.dis&&!vr.al)return 1;}catch(x){}var list;try{list=qaAll(INTER_SEL+',div,span');}catch(x){return 0;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||inTabTitle(c)||isTabLike(c)||inNav(c)||isBadAncestor(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||AL.test(s)||BD.test(s))continue;if(EXACT.test(s)||STRONG.test(s))return 1;if((isRealControl(c)||structKind(c)"
            + ")&&(CL.test(s)||userHit(s)))return 1;}return 0;}function strongAlreadyStruct(){if(hasClickableCkBtn())return false;var list;try{list=qaAll(INTER_SEL+',div,span,[role=status],[role=alert]');}catch(x){return false;}for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||inNav(c)||isBadAncestor(c)||inBadCtx(c))continue;var t=tx(c);if(!t||t.length>40)continue;if(!strongAl(t,isDis(c)))continue;if(!isStatusCtx(c))continue;return true;}return false;}function strongAlEl(e,t){return !!(e&&!inBadCtx(e)&&isStatusCtx(e)&&strongAl(t,isDis(e))&&!hasClickableCkBtn());}var INTER_SEL='button,a,[role=button],[role=menuitem],[role=tab],[role=menuitemcheckbox],[role=menuitemradio],input[type=button],input[type=submit],.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,[class*=menu-item i],[class*=nav-item i],[class*=tab-item i]';var PUB_SFX={'com.cn':1,'net.cn':1,'org.cn':1,'gov.cn':1,'edu.cn':1,'co.uk':1,'org.uk':1,'com.hk':1,'com.tw':1,'co.jp':1,'com.au':1,'pages.dev':1,'workers.dev':1,'vercel.app':1,'netlify.app':1,'github.io':1,'onrender.com':1,'zeabur.app':1,'hf.space':1,'fly.dev':1,'railway.app':1};function regDom(h){h=String(h||'').toLowerCase().replace(/^\\[|\\]$/g,'');if(!h)return '';if(/^(\\d+\\.){3}\\d+$/.test(h)||h.indexOf(':')>=0)return h;var ps=h.split('.');if(ps.length<=2)return h;var t2=ps.slice(-2).join('.');return PUB_SFX[t2]?ps.slice(-3).join('.'):t2;}function sameSiteHost(u){try{var pu=new URL(u,location.href);if(pu.protocol!=='https:'&&pu.protocol!=='http:')return 0;var o1=(location.origin||'').toLowerCase(),o2=(pu.origin||'').toLowerCase();return (o1&&o2&&o1===o2)?1:0;}catch(e){return 0;}}function findFrameUrl(){var bad=/challenges\\.cloudflare|turnsti"
            + "le|hcaptcha|recaptcha|captcha|google\\.com|youtube|about:|javascript:/i;var ifs=D.querySelectorAll('iframe[src]');for(var i=0;i<ifs.length;i++){var src=String(ifs[i].src||ifs[i].getAttribute('src')||'').trim();if(/^https?:\\/\\//i.test(src)&&!bad.test(src)&&src!==location.href&&sameSiteHost(src)){var accessible=0;try{var cd=ifs[i].contentDocument;if(cd&&cd.body&&tx(cd.body).length>20)accessible=1;}catch(e){}if(!accessible)return src;}}var ls=D.querySelectorAll('a[href]');for(var j=0;j<ls.length;j++){var a=ls[j],at=tx(a),hr=String(a.href||'').trim();if(/^https?:\\/\\//i.test(hr)&&!bad.test(hr)&&hr!==location.href&&sameSiteHost(hr)&&/新窗口打开|在新窗口打开|open\\s+in\\s+new/i.test(at))return hr;}return '';}function isLg(){if(/\\/(login|sign-?in|auth\\/)/i.test((location.pathname||'')+' '+(location.hash||'')))return 1;var pw=D.querySelector('input[type=password]');return !!(pw&&vs(pw));}var chT0=0,chDone=0,chMs=0,chScr=0;function cf(){var a=qaAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');for(var i=0;i<a.length;i++)if(String(a[i].value||'').trim().length>=10)return 1;return 0;}function hasCfField(){var a=qaAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');return a.length>0?1:0;}function chDom(){if(hasCfField()&&!cf())return 1;var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++)if(vs(c[i]))return 1;var dls=qaAll('[role=dialog],[class*=modal],[class*=dialog],[role=alert],[class*=toast],[class*=message]');for(var j=0;j<dls.length;j++){if(vs(dls[j])&&CH_RE.test(tx(dls[j])))return 1;}return 0;}function scrollCh(){if(chScr)return;var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++){if(vs(c[i])){chScr=1;try{c[i].scrollIntoView({block:'center',inline:'center'});}catch(e)"
            + "{}return;}}}function ch(){var d=chDom(),tok=cf();if(d&&!chT0)chT0=Date.now();if(tok){if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}if(d){scrollCh();return 1;}if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}function inNav(e){if(!e)return 0;var r=String(e.getAttribute&&e.getAttribute('role')||'').toLowerCase();if(r==='menuitem'||r==='tab'||r==='menuitemcheckbox'||r==='menuitemradio')return 1;var cl=String(e.className||'');if(/menu-item|submenu-title|nav-item|navigation-item|navigation-sub-title|tab-item/i.test(cl))return 1;return !!(e.closest&&e.closest('nav,aside,header,[role=menu],[role=menubar],[role=tablist],.ant-menu,.el-menu,.n-menu,.semi-navigation,[class*=sidebar i],[class*=sidenav i],[class*=menu i],[class*=navbar i]'));}function isActTab(e){if(!e)return 0;if(e.getAttribute&&((e.getAttribute('aria-selected')==='true')||(e.getAttribute('aria-current')==='page')||(e.getAttribute('data-state')==='active')))return 1;var t0=tx(e);if(t0&&(t0.charAt(0)==='✓'||t0.charAt(0)==='✔'))return 1;return 0;}function elKey(e){if(!e)return '';return (e.tagName||'')+'|'+(e.id||'')+'|'+tx(e).slice(0,24)+'|'+(e.getAttribute&&e.getAttribute('href')||'');}function normFuz(s){return String(s||'').toLowerCase().replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[\\s+\\-·•:：_]/g,'');}function splitKw(s){return String(s||'').split(/[\\/|｜,，、\\n]+/).map(function(x){return x.trim();}).filter(Boolean);}function elCtxText(e){if(!e||e.nodeType!==1)return '';var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var own=tx(e),cur=e.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur."
            + "getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var raw=tx(cur);if(own)raw=raw.split(own).join(' ').replace(/\\s+/g,' ').trim();if(raw&&raw.length>=2&&raw.length<=160)return raw.slice(0,90);cur=cur.parentElement;}return '';}function ctxOverlap(a,b){var na=normFuz(a),nb=normFuz(b);if(!na||!nb)return 0;if(na.indexOf(nb)>=0||nb.indexOf(na)>=0)return 30;var hits=0,tot=0;for(var i=0;i+2<=nb.length&&tot<16;i+=2){tot++;if(na.indexOf(nb.substr(i,2))>=0)hits++;}return tot?(hits/tot>=0.45?22:(hits/tot>=0.25?12:0)):0;}function posScore(e,pos){if(!e||!pos||typeof pos.rx!=='number'||typeof pos.ry!=='number')return {sc:0,dist:9};var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var docH=Math.max(vh,(D.documentElement&&D.documentElement.scrollHeight)||vh);var b=topRect(e);var ex=(b.left+b.width/2)/vw,ey=(b.top+b.height/2)/vh,epy=(b.top+b.height/2+(window.scrollY||0))/docH;var dy=pos.fix?Math.abs(ey-pos.ry):Math.min(Math.abs(ey-pos.ry),typeof pos.py==='number'?Math.abs(epy-pos.py):9);var dist=Math.sqrt(Math.pow(ex-pos.rx,2)+Math.pow(dy,2));var sc=dist<0.08?28:(dist<0.18?18:(dist<0.30?10:0));if(sc&&typeof pos.rw==='number'&&typeof pos.rh==='number'){if(Math.abs(b.width/vw-pos.rw)<0.12&&Math.abs(b.height/vh-pos.rh)<0.06)sc+=6;}return {sc:sc,dist:dist};}var WEAK_ACT=/^(立即签到|马上签到|点击签到|确认签到|开始签到|签到领取|领取奖励|立即领取|领取今日奖励|领取额度|领取福利|补满额度|claim\\s*now|check[-\\s]?in\\s*now)$/i;var WEAK_LBL=/^(每日签到|签到中心|签到页面|签到记录|签到日历|daily\\s*check[-\\s]?in)$/i;var triedEls=[];var __metaCache=null,__metaAt=0,__exactMissAt=0,__exactMissSig='',__exactForce=0,__regionCleared=0,__regionJustPicked=0;function markTried(e){if(e&&triedEls.indexOf(e)<0)triedEls.push(e);}function isTried(e){if(!e)return 0;for(var i=0;i<triedEls.length;i++){var t=triedEls[i];if(t===e)return 1;try{if(t.c"
            + "ontains&&t.contains(e)&&structKind(t)){var eReal=(e.tagName==='BUTTON'||e.tagName==='A'||e.tagName==='INPUT'||(e.getAttribute&&e.getAttribute('role')==='button'));var tReal=(t.tagName==='BUTTON'||t.tagName==='A'||t.tagName==='INPUT'||(t.getAttribute&&t.getAttribute('role')==='button'));if(eReal&&!tReal)continue;return 1;}}catch(ex){}}return 0;}function structKind(e){if(!e)return '';var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(e.tagName==='BUTTON'||e.tagName==='INPUT'||r==='button')return 'button';var cl=String(typeof e.className==='string'?e.className:'');if(/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl))return 'button';if(e.tagName==='A')return 'link';return '';}function inTabTitle(e){if(!e)return 0;var structBtn=structKind(e)==='button';var n=e;while(n&&n.nodeType===1){var cl=String(typeof n.className==='string'?n.className:'');var r=String((n.getAttribute&&n.getAttribute('role'))||'').toLowerCase();if(r==='tabpanel'||/(?:tabpanel|tab[-_]?(?:panel|pane|content)|tabs[-_]+content|tabpane)/i.test(cl))return 0;if(r==='tab'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio'||r==='tablist')return 1;if(n===e||!structBtn){if(n.getAttribute&&n.getAttribute('aria-selected')==='true')return 1;if(/^H[1-6]$/.test(n.tagName||''))return 1;if(cl&&!/(?:^|[-_\\s])(btn|button)(?:[-_\\s]|$)/i.test(cl)&&/(?:^|[-_\\s])(tab|tabs|tablist|segmented|title|heading)(?:[-_\\s]|$)/i.test(cl))return 1;}if(n.tagName==='BODY')break;n=n.parentElement;}return 0;}function isOperable(e){if(!e||inTabTitle(e))return 0;if(structKind(e))return 1;try{var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;return w.getComputedStyle(e).cursor==='pointer'?1:0;}catch(ex){return 0;}}function customTag(){var parts=[];try{if(H&&H.text)parts.push('自定义配置『'+H.text+'』('+(H.tex"
            + "tSrc||'ckBtnText')+(H.textFrom?'·'+H.textFrom:'')+')');if(H&&H.sel)parts.push('自定义选择器配置『'+String(H.sel).slice(0,32)+'』('+(H.selSrc||'ckBtnSelector')+(H.selFrom?'·'+H.selFrom:'')+')');if(H&&H.anchor&&H.anchor.kw)parts.push('模糊词配置『'+H.anchor.kw+'』('+(H.kwSrc||'ckBtnAnchor.kw')+(H.kwFrom?'·'+H.kwFrom:'')+')');if(H&&H.steps&&H.steps.length)parts.push('含'+H.steps.length+'步菜单');}catch(ex){}return parts.length?parts.join('·'):'无自定义候选词';}function srcTag(by){return {'exact-text':'手填全等','exact-kw':'模糊词全等','contains':'自定义包含','region':'区域候选','generic':'通用候选','btn':'通用候选','div':'通用候选','anchor':'锚点定位','kw':'锚点定位','pos':'位置锚点','sel':'自定义选择器','text':'手填词','nav':'菜单导航'}[by]||'通用候选';}function elDesc(e){if(!e)return '';var cl=String(typeof e.className==='string'?e.className:'').trim().split(/\\s+/).filter(Boolean).slice(0,3).join('.');return String(e.tagName||'').toLowerCase()+(e.id?'#'+String(e.id).slice(0,24):'')+(cl?'.'+cl.slice(0,40):'');}var disSeen=[];function disWait(e){if(!e)return 0;var now=Date.now();for(var i=0;i<disSeen.length;i++){if(disSeen[i].e===e){if(!isDis(e)){disSeen.splice(i,1);return 0;}return now-disSeen[i].t<1500?1:0;}}if(!isDis(e))return 0;disSeen.push({e:e,t:now});return 1;}function exactCustomBtn(){if(H&&H.text)return findCustomExact();var handNorm='';var kwNorms=[];try{if(H&&H.text)handNorm=String(H.text).replace(/\\s+/g,'').toLowerCase();if(H&&H.anchor&&H.anchor.kw)kwNorms=splitKw(H.anchor.kw).map(function(w){return String(w||'').replace(/\\s+/g,'').toLowerCase();}).filter(Boolean);}catch(ex){}if(!handNorm&&!kwNorms.length)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex2){return null;}var layers=[null,null,null,null];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||inTabTitle(c)||isTried(c))continue;if(c.tagName==='A'&&(inNav(c)||is"
            + "TabLike(c)))continue;if(isTabLike(c)&&structKind(c)!=='button')continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>40)continue;var sl=s.toLowerCase(),layer=0,by='',containsHand=0;if(handNorm&&sl===handNorm){layer=1;by='exact-text';}else if(kwNorms.indexOf(sl)>=0){layer=2;by='exact-kw';}else if(structKind(c)){if(handNorm&&sl.indexOf(handNorm)>=0){layer=3;by='contains';containsHand=1;}else{for(var wi=0;wi<kwNorms.length;wi++)if(sl.indexOf(kwNorms[wi])>=0){layer=3;by='contains';break;}}}if(!layer)continue;if(layer!==1&&(BD.test(s)||AL.test(s)))continue;var p=(structKind(c)?200:0)+candScore(c,s)+(containsHand?50:0);var slot=layers[layer]||(layers[layer]={en:null,enP:-1e9,dis:null,disP:-1e9});if(isDis(c)){if(p>slot.disP){slot.disP=p;slot.dis={e:c,t:t,kind:structKind(c)||btnKind(c),nav:0,by:by,dis:1};}}else if(p>slot.enP){slot.enP=p;slot.en={e:c,t:t,kind:structKind(c)||btnKind(c),nav:0,by:by};}}for(var li=1;li<=3;li++){var sl2=layers[li];if(sl2&&sl2.en)return sl2.en;if(sl2&&sl2.dis)return sl2.dis;}return null;}function regionBtnOf(ref){if(!ref)return null;var levels=[],node=ref;for(var d=0;d<7&&node;d++){levels.push(node);if(node.tagName==='BODY')break;node=node.parentElement;}function collect(root,structOnly){var list;try{list=root&&root.querySelectorAll?root.querySelectorAll(INTER_SEL+',div,span'):[];}catch(ex){list=[];}var out=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||c===ref||!vs(c)||inTabTitle(c)||isBadAncestor(c)||isTried(c))continue;if(structOnly&&!structKind(c))continue;if(!structKind(c)&&!isOperable(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36)continue;out.push({e:c,t:t,s:s,dis:isDis(c),bad:(BD.test(s)||AL.test(s))?1:0});}return out.filter(function(a){return !out.some(function(b){if(a===b||!a.e.contains||!b.e.contains)return "
            + "false;var aReal=(a.e.tagName==='BUTTON'||a.e.tagName==='A'||a.e.tagName==='INPUT'||(a.e.getAttribute&&a.e.getAttribute('role')==='button'));var bReal=(b.e.tagName==='BUTTON'||b.e.tagName==='A'||b.e.tagName==='INPUT'||(b.e.getAttribute&&b.e.getAttribute('role')==='button'));if(b.e.contains(a.e)&&bReal&&!aReal)return true;if(a.e.contains(b.e)&&structKind(b.e)&&!aReal)return true;return false;});});}var best=null,bestP=-1e9,bestD=1e18,firstOps=null;function scan(ops){for(var i=0;i<ops.length;i++){var a=ops[i];if(a.dis||a.bad)continue;if(a.e.tagName==='A'&&(inNav(a.e)||isTabLike(a.e)))continue;if(!structKind(a.e)&&hasBtnDesc(a.e))continue;var p=candScore(a.e,a.s);var rel=(p>=40||userHit(a.s)||WEAK_ACT.test(a.s)||WEAK_LBL.test(a.s)||STRONG.test(a.s)||EXACT.test(a.s)||CL.test(a.s));if(!rel)continue;var dist=elDist(ref,a.e);if(p>bestP||(p===bestP&&dist<bestD)){bestP=p;bestD=dist;best={e:a.e,t:a.t,kind:structKind(a.e)||btnKind(a.e),nav:0,by:'region'};}}}for(var li=0;li<levels.length;li++){var ops=collect(levels[li],0);if(firstOps===null&&ops.length)firstOps=ops;scan(ops);}if(best)return best;if(firstOps&&firstOps.length===1){var only=firstOps[0];if(!only.dis&&!only.bad&&!(only.e.tagName==='A'&&(inNav(only.e)||isTabLike(only.e)))&&!(!structKind(only.e)&&hasBtnDesc(only.e)))return {e:only.e,t:only.t,kind:structKind(only.e)||btnKind(only.e),nav:0,by:'region'};}return null;}function isTabLike(e){if(!e)return 0;var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='tab'||r==='menuitem'||r==='menuitemcheckbox'||r==='menuitemradio')return 1;if(e.getAttribute&&(e.getAttribute('aria-selected')==='true'||e.getAttribute('aria-current')==='page'))return 1;var cl=String(typeof e.className==='string'?e.className:'');if(e.tagName==='BUTTON'||e.tagName==='INPUT')retur"
            + "n /(?:^|[-_\\s])(tab|tabs|segmented)(?:[-_\\s]|$)/i.test(cl)&&!/button|btn/i.test(cl)?1:0;if(/^H[1-6]$/.test(e.tagName||''))return 1;if(/(?:^|[-_\\s])(tab|tabs|menu|nav|segmented)(?:[-_\\s]|$)/i.test(cl)&&!/button|btn/i.test(cl))return 1;try{if(inNav(e))return 1;}catch(ex){}return 0;}function btnKind(e){if(!e)return 'none';var r=String((e.getAttribute&&e.getAttribute('role'))||'').toLowerCase();if(r==='tab'||r==='menuitem')return 'tab';if(/^H[1-6]$/.test(e.tagName||''))return 'title';if(e.tagName==='BUTTON'||e.tagName==='INPUT'||r==='button')return 'button';if(e.tagName==='A')return 'link';return String(e.tagName||'div').toLowerCase();}function userKws(){var out=[];try{if(typeof H!=='undefined'&&H){if(H.text)out=out.concat(splitKw(H.text));if(H.anchor&&H.anchor.kw)out=out.concat(splitKw(H.anchor.kw));if(H.steps)for(var i=0;i<H.steps.length;i++){var st=H.steps[i];if(st&&st.text)out=out.concat(splitKw(st.text));if(st&&st.kw)out=out.concat(splitKw(st.kw));}}}catch(ex){}var seen={},res=[];for(var j=0;j<out.length;j++){var k=String(out[j]||'').replace(/\\s+/g,'').toLowerCase();if(k&&!seen[k]){seen[k]=1;res.push(k);}}return res;}function userHit(s){s=String(s||'').replace(/\\s+/g,'').toLowerCase();if(!s)return 0;var ks=userKws(),best=0;for(var i=0;i<ks.length;i++){var k=ks[i];if(s===k)return 2;if(s.indexOf(k)>=0||(s.length>=2&&k.indexOf(s)>=0))best=1;}return best;}function candScore(e,s){s=String(s||'').replace(/\\s+/g,'');if(!e||!s)return -999;if(isTried(e))return -999;if(inTabTitle(e))return -999;var uh=userHit(s);var weak=WEAK_ACT.test(s)?8:(/^(签到|领取|打卡|每日打卡)$/.test(s)?6:(WEAK_LBL.test(s)?4:(STRONG.test(s)?5:(EXACT.test(s)?5:(CL.test(s)?3:0)))));if(!uh&&!weak)return -999;var k=btnKind(e);var p=(uh===2?200:(uh===1?160:0))+weak;if(k==='button')p+=50;else if(k==='link')p+=36;else if"
            + "(k==='tab'||k==='title')p-=60;else p+=10;if(isTabLike(e)&&k!=='tab'&&k!=='title')p-=20;return p;}function isStructInter(c){if(structKind(c))return 1;if(c.tagName==='BUTTON'||c.tagName==='A'||c.tagName==='INPUT'||(c.getAttribute&&c.getAttribute('role')==='button'))return 1;var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}return cur==='pointer'?1:0;}function hasBtnDesc(c){try{var nl=c.querySelectorAll?c.querySelectorAll('button,input,[role=button]'):[];for(var i=0;i<nl.length;i++){var d=nl[i];if(d!==c&&!isTabLike(d)&&(d.tagName==='BUTTON'||d.tagName==='INPUT'||(d.getAttribute&&d.getAttribute('role')==='button')))return 1;}}catch(ex){}return 0;}function findStructBtn(root,exclude){var list;try{list=root&&root.querySelectorAll?root.querySelectorAll(INTER_SEL+',div,span'):qaAll(INTER_SEL+',div,span');}catch(ex){return null;}var best=null,bestP=39;for(var i=0;i<list.length;i++){var c=list[i];if(!c||c===exclude||!vs(c)||isDis(c)||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;if(!isStructInter(c))continue;if(c.tagName!=='BUTTON'&&c.tagName!=='INPUT'&&c.tagName!=='A'&&hasBtnDesc(c))continue;var p=candScore(c,s);if(p>bestP){bestP=p;best=c;}}return best?{e:best,t:tx(best),nav:0,kind:btnKind(best),by:'generic'}:null;}function elDist(a,b){try{var ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();var dx=(ra.left+ra.width/2)-(rb.left+rb.width/2),dy=(ra.top+ra.height/2)-(rb.top+rb.height/2);return Math.sqrt(dx*dx+dy*dy);}catch(ex){return 1e9;}}function findStructBtns(){var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex){return [];}var out=[];for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||isTried(c)"
            + "||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),ss=t.replace(/\\s+/g,'');if(!ss||ss.length>36||BD.test(ss)||AL.test(ss))continue;if(!isStructInter(c))continue;if(!structKind(c)&&hasBtnDesc(c))continue;var p=candScore(c,ss);if(p>=40)out.push({e:c,t:t,nav:0,kind:btnKind(c),p:p,by:'generic'});}return out;}function findNextCand(ref){var _ex=exactCustomBtn();if(_ex)return _ex.dis?null:_ex;if(H&&H.text)return null;var list;try{list=qaAll(INTER_SEL+',div,span');}catch(ex){return null;}var best=null,bestP=0,bestD=1e18;for(var i=0;i<list.length;i++){var c=list[i];if(!c||!vs(c)||isDis(c)||isTried(c)||isTabLike(c)||inTabTitle(c))continue;var t=tx(c),ss=t.replace(/\\s+/g,'');if(!ss||ss.length>36||BD.test(ss)||AL.test(ss))continue;if(!isStructInter(c))continue;if(!structKind(c)&&hasBtnDesc(c))continue;var p=candScore(c,ss);if(p<40)continue;var d=ref?elDist(ref,c):0;if(p>bestP||(p===bestP&&d<bestD)){bestP=p;bestD=d;best={e:c,t:t,nav:0,kind:structKind(c)||btnKind(c),by:'generic'};}}if(!best&&ref){var reg=regionBtnOf(ref);if(reg)return reg;}return best;}function preferStructBtn(cand){if(!cand||!cand.e)return cand;var s=String(cand.t||tx(cand.e)||'').replace(/\\s+/g,'');var k=btnKind(cand.e);if(!isTabLike(cand.e)&&(k==='button'||k==='link')){cand.kind=k;return cand;}var _exactTxt=!!(H&&H.text&&s.toLowerCase()===String(H.text).replace(/\\s+/g,'').toLowerCase());if(!inTabTitle(cand.e)&&!isTabLike(cand.e)&&k!=='tab'&&k!=='title'&&!hasBtnDesc(cand.e)&&(_exactTxt||(userHit(s)===2&&!WEAK_LBL.test(s)&&!WEAK_ACT.test(s))||(userHit(s)&&isOperable(cand.e)))){cand.kind=structKind(cand.e)||k;return cand;}var _reg=regionBtnOf(cand.e);if(_reg&&_reg.e!==cand.e)return _reg;var node=cand.e;for(var d=0;d<5&&node;d++){node=node.parentElement;if(!node)break;var inner=findStructBtn(node,cand.e);if(inner&&inn"
            + "er.e!==cand.e){var inNode=findStructBtns().filter(function(a){try{return node.contains&&node.contains(a.e);}catch(ex){return false;}});if(inNode.length<=1)return inner;break;}}var acts=findStructBtns();if(acts.length===1)return acts[0];if(acts.length>1){acts.sort(function(a,b){return elDist(cand.e,a.e)-elDist(cand.e,b.e);});var d0=elDist(cand.e,acts[0].e),d1=elDist(cand.e,acts[1].e);if(d0<700&&d1>d0+40)return acts[0];}cand.kind=btnKind(cand.e);return cand;}function ckRetryDecision(o){o=o||{};if(!o.clicked)return 'wait';if((o.rawHits||0)>0||(o.netHits||0)>(o.preHits||0))return 'hold-ambiguous';if(o.stateChanged)return 'hold-ambiguous';if((o.attempts||0)>=3)return 'hold-ambiguous';if((o.elapsedMs||0)>=6000)return 'retry-next';return 'wait';}function innerBtnOf(e){if(!e||!e.querySelectorAll)return null;var best=null,bestP=-1,bestL=999;var nl=e.querySelectorAll(INTER_SEL+',div,span,summary,li');for(var i=0;i<nl.length;i++){var c=nl[i];if(c===e||!vs(c)||isDis(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;var inter=!!structKind(c);if(!inter){var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}if(cur!=='pointer')continue;}var p=candScore(c,s);if(p<50&&!(btnKind(c)==='link'&&p>=40))continue;if(p>bestP||(p===bestP&&s.length<bestL)){bestP=p;bestL=s.length;best=c;}}return best;}";
    private static String AUTOCK_JS_2 =
            "function innerDisOf(e){if(!e||!e.querySelectorAll)return null;var best=null,bestP=-1,bestL=999;var nl=e.querySelectorAll(INTER_SEL+',div,span,summary,li');for(var i=0;i<nl.length;i++){var c=nl[i];if(c===e||!vs(c)||!isDis(c)||inTabTitle(c))continue;var t=tx(c),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s)||AL.test(s))continue;var inter=!!structKind(c);if(!inter){var cur='';try{var w=(c.ownerDocument&&c.ownerDocument.defaultView)||window;cur=w.getComputedStyle(c).cursor||'';}catch(ex){}if(cur!=='pointer')continue;}var p=candScore(c,s);if(p<50&&!(btnKind(c)==='link'&&p>=40))continue;if(p>bestP||(p===bestP&&s.length<bestL)){bestP=p;bestL=s.length;best=c;}}return best;}function isCardLike(e){var s=tx(e).replace(/\\s+/g,'');if(EXACT.test(s))return 0;return (s.length>16||(e.children&&e.children.length>0&&STRONG.test(s)))?1:0;}function ckClickGate(o){o=o||{};if(o.btnDisabled)return 'wait';if(o.challenge&&!o.token)return 'wait';if(o.delayMs>0&&o.elapsedMs<o.delayMs)return 'wait';if(o.needVisible&&!o.token&&!o.chDone&&!o.challenge&&o.elapsedMs<5000)return 'wait';return 'click';}function findByAnchor(anc,fallbackTxt,isStep){if(!anc&&!fallbackTxt)return null;var kws=splitKw((anc&&anc.kw)||'');if(!kws.length&&fallbackTxt)kws=splitKw(fallbackTxt);var wantCtx=(anc&&anc.ctx)||'';var wantPos=(anc&&anc.pos)||null;if(!kws.length&&!wantCtx&&!wantPos)return null;var cands=qaAll(INTER_SEL+',summary,li,div,span');var best=null,bestSc=0,bestBy='anchor',bestAl=null;for(var i=0;i<cands.length;i++){var e=cands[i];if(!vs(e))continue;if(!isStep&&(inTabTitle(e)||isBadAncestor(e)))continue;var tag=e.tagName;if(tag==='DIV'||tag==='SPAN'||tag==='LI'){if(e.children.length>4)continue;var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cur='';try{cur=w.getComputedStyle(e).cursor||'';}c"
            + "atch(ex){}if(cur!=='pointer'&&!e.querySelector('svg,i,img'))continue;}var t=tx(e);if(t.length>48)continue;if(DEL_BD.test(t.replace(/\\s+/g,'')))continue;var sc=0,hitKw=0,hitCtx=0;if(kws.length&&t){var nt=normFuz(t),tl=t.toLowerCase();for(var ki=0;ki<kws.length;ki++){var k=kws[ki],kl=k.toLowerCase(),nk=normFuz(k);if(tl===kl){sc=Math.max(sc,55);hitKw=1;}else if(tl.indexOf(kl)>=0){sc=Math.max(sc,44);hitKw=1;}else if(nk.length>=2&&nt.indexOf(nk)>=0){sc=Math.max(sc,36);hitKw=1;}}}if(wantCtx){var cs=ctxOverlap(elCtxText(e),wantCtx);if(cs){sc+=cs;hitCtx=1;}}var ps=wantPos?posScore(e,wantPos):{sc:0,dist:9};sc+=ps.sc;if(!isStep&&hitKw){var _bk=btnKind(e);if(_bk==='button')sc+=30;else if(_bk==='tab'||_bk==='title')sc-=40;if(isTabLike(e)&&_bk!=='tab'&&_bk!=='title')sc-=20;}var ok=(hitKw&&sc>=36)||(hitCtx&&ps.sc>=18&&sc>=34)||(!kws.length&&ps.dist<=0.10&&ps.sc>=28);if(!ok)continue;if(!isStep&&(isDis(e)||AL.test(t.replace(/\\s+/g,'')))){if(!bestAl&&sc>=40)bestAl={e:e,t:t||'已签到'};continue;}if(sc>bestSc){bestSc=sc;best=e;bestBy=hitKw?(hitCtx||ps.sc>=18?'anchor':'kw'):(hitCtx?'anchor':'pos');}}if(best){var _inner=innerBtnOf(best);if(_inner)return {e:_inner,t:tx(_inner),by:bestBy};var _innerDis=innerDisOf(best);if(_innerDis&&!isStep)return {a:{e:_innerDis,t:tx(_innerDis)||'已签到'}};if(!isStep){var _regB=regionBtnOf(best);if(_regB)return {e:_regB.e,t:_regB.t,by:'region'};}if(!isStep&&isCardLike(best))return {cardOnly:{e:best,t:tx(best)}};return {e:best,t:tx(best)||(kws[0]||'anchor'),by:bestBy};}if(bestAl)return {a:bestAl};if(wantPos&&!kws.length){try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var hit=deepElFromPoint(wantPos.rx*vw,wantPos.ry*vh);if(hit&&hit.closest)hit=hit.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,li,input[type=bu"
            + "tton],input[type=submit]')||hit;if(hit&&vs(hit)&&!DEL_BD.test(tx(hit).replace(/\\s+/g,''))){var hcur='';try{hcur=((hit.ownerDocument&&hit.ownerDocument.defaultView)||window).getComputedStyle(hit).cursor||'';}catch(ex2){}var hr0=hit.getAttribute&&hit.getAttribute('role');if(hit.tagName==='BUTTON'||hit.tagName==='A'||hr0==='button'||hr0==='menuitem'||hr0==='tab'||hcur==='pointer'||(isStep&&hit.querySelector&&hit.querySelector('svg,i,img'))){if(!isStep&&(isDis(hit)||AL.test(tx(hit).replace(/\\s+/g,''))))return {a:{e:hit,t:tx(hit)||'已签到'}};return {e:hit,t:tx(hit)||'pos-btn',by:'pos'};}}}catch(ex3){}}return null;}function findStepEl(st){if(!st)return null;var ds=allDocs();if(st.sel){for(var i=0;i<ds.length;i++){try{var q=ds[i].querySelector(st.sel);if(q&&vs(q)){var qt=tx(q);var uniq=ds[i].querySelectorAll(st.sel).length===1;if(uniq||!st.text||!qt||qt.indexOf(st.text)>=0||st.text.indexOf(qt)>=0)return q;}}catch(e){}}}var mAnc=findByAnchor(st,st.text||'',1);if(mAnc&&mAnc.e)return mAnc.e;if(st.text){var best=null,bestL=999;var c1=qaAll(INTER_SEL+',summary,li');for(var j=0;j<c1.length;j++){var he=c1[j];if(!vs(he))continue;var ht=tx(he);if(!ht||ht.length>42)continue;if(ht===st.text||ht.indexOf(st.text)>=0){if(ht.length<bestL){bestL=ht.length;best=he;}}}if(best)return best;var c2=qaAll('div,span');for(var k=0;k<c2.length;k++){var de=c2[k];if(!vs(de)||de.children.length>3)continue;var dt=tx(de);if(dt&&dt.length<=32&&(dt===st.text||dt.indexOf(st.text)>=0)&&dt.length<bestL){bestL=dt.length;best=de;}}if(best)return best;}if(st.text){var stNorm=String(st.text).replace(/\\s+/g,'').toLowerCase();var c3=qaAll(INTER_SEL+',summary,li,div,span');for(var n3=0;n3<c3.length;n3++){var e3=c3[n3];if(!vs(e3)||(e3.children&&e3.children.length>4))continue;var t3=tx(e3).replace(/\\s+/g,'').toLowerCase();i"
            + "f(t3&&t3.length<=36&&(t3===stNorm||t3.indexOf(stNorm)>=0))return e3;}}if(st.pos&&typeof st.pos.rx==='number'&&typeof st.pos.ry==='number'){try{var vwS=Math.max(1,window.innerWidth||390),vhS=Math.max(1,window.innerHeight||800);var hS=deepElFromPoint(st.pos.rx*vwS,st.pos.ry*vhS);if(hS&&hS.closest)hS=hS.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,li')||hS;if(hS&&vs(hS)&&hS!==D.body&&hS!==D.documentElement)return hS;}catch(ePs){}}if(st.sel){for(var m=0;m<ds.length;m++){try{var q2=ds[m].querySelector(st.sel);if(q2&&vs(q2))return q2;}catch(e){}}}return null;}var navd=0,clickedNavs={},expandedSubs={},subExpCnt=0,clickedDrawers={},drawerOpened=0;function ensureRegionScroll(reg){if(!reg)return;if(reg.sy>0&&!(window.__jzRegScr&&Math.abs((window.scrollY||0)-reg.sy)<=16)){try{window.scrollTo(0,reg.sy);if(Math.abs((window.scrollY||0)-reg.sy)<=16)window.__jzRegScr=1;}catch(eRs){}}if(reg.fsy>0){var dsF=allDocs();for(var fi=1;fi<dsF.length;fi++){try{var fw=dsF[fi].defaultView;if(fw&&Math.abs((fw.scrollY||0)-reg.fsy)>16)fw.scrollTo(0,reg.fsy);}catch(eFs){}}}if(reg.csy>0){var dsC=allDocs(),didC=0;if(reg.csel){for(var ci=0;ci<dsC.length;ci++){try{var ce=dsC[ci].querySelector(reg.csel);if(ce&&ce.scrollHeight>ce.clientHeight+8){if(Math.abs((ce.scrollTop||0)-reg.csy)>16)ce.scrollTop=reg.csy;didC=1;break;}}catch(eCs){}}}if(!didC){for(var cj=0;cj<dsC.length&&!didC;cj++){try{var els=dsC[cj].querySelectorAll('main,section,div');for(var ck=0;ck<els.length;ck++){var el=els[ck];if(el.scrollHeight>el.clientHeight+40&&el.clientHeight>=200){var ovY=((dsC[cj].defaultView||window).getComputedStyle(el).overflowY||'');if(ovY==='auto'||ovY==='scroll'){if(Math.abs((el.scrollTop||0)-reg.csy)>16)el.scrollTop=reg.csy;didC=1;break;}}}}catch(eCs2){}}}}}function scRaw(){var ds=allDocs(),wai"
            + "tEn=0,cardOnly0=null;if(H&&H.text){var _exF=findCustomExact();if(_exF&&_exF.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_exF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_exF.e,t:_exF.t}};}if(_exF)return{c:_exF,a:null};if(!exactStable())return{c:null,a:null,loading:1,waitExact:1};if(H.sel){for(var _di=0;_di<ds.length;_di++){try{var _nl=ds[_di].querySelectorAll(H.sel);for(var _qi=0;_qi<_nl.length;_qi++){var _q=_nl[_qi];if(!_q||!vs(_q)||isBadAncestor(_q)||inTabTitle(_q)||isTried(_q))continue;var _qt=tx(_q),_qn=_qt.replace(/\\s+/g,'').toLowerCase(),_hn=String(H.text).replace(/\\s+/g,'').toLowerCase(),_qs=stripDynAmt(_qt),_hs=stripDynAmt(H.text);if(_qn&&_qn.indexOf(_hn)<0&&_hn.indexOf(_qn)<0&&!(_qs&&_hs&&_qs.length>=2&&(_qs===_hs||_qs.indexOf(_hs)>=0||_hs.indexOf(_qs)>=0)))continue;if(AL.test(_qt))return{c:null,a:{e:_q,t:_qt,alTxt:1}};if(isDis(_q)){if(chDom()||disWait(_q))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_q,t:_qt||H.text}};}return{c:{e:_q,t:_qt||H.text,nav:0,by:'sel',kind:structKind(_q)||btnKind(_q),inIf:_di>0},a:null};}}catch(eSel){}}}if(H.region){if(typeof ensureRegionScroll==='function')ensureRegionScroll(H.region);var _rgF=regionBtnIn(H.region);if(_rgF&&_rgF.dis){if(chDom()||disWait(_rgF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgF.e,t:_rgF.t}};}if(_rgF)return{c:_rgF,a:null};var _rgAlF=typeof regionAlreadyIn==='function'?regionAlreadyIn(H.region):null;if(_rgAlF)return{c:null,a:_rgAlF};var _rgPtF=typeof regionPointCand==='function'?regionPointCand(H.region):null;if(_rgPtF&&_rgPtF.alTxt)return{c:null,a:_rgPtF};if(_rgPtF&&_rgPtF.dis){if(chDom()||disWait(_rgPtF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgPtF.e,t:_rgPtF.t}};}if(_rgPtF)return{c:"
            + "_rgPtF,a:null};}var _vrF=findCustomVariant();if(_vrF&&_vrF.al)return{c:null,a:{e:_vrF.e,t:_vrF.t,alTxt:1}};if(_vrF&&_vrF.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_vrF.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_vrF.e,t:_vrF.t}};}if(_vrF)return{c:_vrF,a:null};return{c:null,a:null,needRegion:1,blind:allDocsMeta().blind};}if(H&&H.region){if(typeof ensureRegionScroll==='function')ensureRegionScroll(H.region);var _rgOnly=regionBtnIn(H.region);if(_rgOnly&&_rgOnly.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_rgOnly.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgOnly.e,t:_rgOnly.t}};}if(_rgOnly)return{c:_rgOnly,a:null};var _rgAl=typeof regionAlreadyIn==='function'?regionAlreadyIn(H.region):null;if(_rgAl)return{c:null,a:_rgAl};var _rgPt=typeof regionPointCand==='function'?regionPointCand(H.region):null;if(_rgPt&&_rgPt.alTxt)return{c:null,a:_rgPt};if(_rgPt&&_rgPt.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_rgPt.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_rgPt.e,t:_rgPt.t}};}if(_rgPt)return{c:_rgPt,a:null};}if(H&&H.sel){for(var di=0;di<ds.length;di++){try{var nl=ds[di].querySelectorAll(H.sel);var q=nl.length?nl[0]:null;if(q&&vs(q)&&!inTabTitle(q)&&!(H.text&&tx(q)&&tx(q).replace(/\\s+/g,'').indexOf(String(H.text).replace(/\\s+/g,''))<0&&!structKind(q)&&!isOperable(q))){var qt=tx(q)||'';if(LOAD_RE.test(qt))return{c:null,a:null,loading:1};var qd=isDis(q);var normQt=qt.replace(/\\d+/g,'#'),normHt=String(H.text||'').replace(/\\d+/g,'#');var txtOk=(nl.length===1)||!H.text||!qt||qt.indexOf(H.text)>=0||normQt.indexOf(normHt)>=0||AL.test(qt);if(txtOk&&H.text&&qt){var _qN=qt.replace(/\\s+/g,'').toLowerCase(),_hN=String(H.text).replace(/"
            + "\\s+/g,'').toLowerCase();if(_qN&&_hN&&_qN.indexOf(_hN)<0&&_hN.indexOf(_qN)<0){var _exS=exactCustomBtn();if(_exS&&_exS.by==='exact-text'&&_exS.e!==q&&!(q.contains&&q.contains(_exS.e))&&!(_exS.e.contains&&_exS.e.contains(q)))txtOk=0;}}if(txtOk){if(AL.test(qt))return{c:null,a:{e:q,t:qt||H.text||'已签到',alTxt:1}};if(qd){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(q))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:q,t:qt||H.text||'已签到'}};}if(!DEL_BD.test(qt.replace(/\\s+/g,''))){var _iq=innerBtnOf(q);var _iqd=_iq?null:innerDisOf(q);if(_iqd&&isCardLike(q)){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_iqd))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_iqd,t:tx(_iqd)||qt||H.text||'已签到'}};}return{c:{e:_iq||q,t:(_iq?tx(_iq):qt)||H.text||'custom',nav:0,by:'sel'},a:null};}}}}catch(e){}}}var _exB=exactCustomBtn();if(_exB&&_exB.dis){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(_exB.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:_exB.e,t:_exB.t}};}if(_exB)return{c:_exB,a:null};if(H&&H.anchor){var ma=findByAnchor(H.anchor,H.text||'',0);if(ma&&ma.cardOnly)cardOnly0=ma.cardOnly;if(ma&&ma.e)return{c:{e:ma.e,t:ma.t,nav:0,by:ma.by||'anchor'},a:null};if(ma&&ma.a){if(AL.test(String(ma.a.t||'').replace(/\\s+/g,'')))return{c:null,a:Object.assign({alTxt:1},ma.a)};if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(ma.a.e))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:ma.a};}}if(H&&H.text){var bH=null,bL=999,bP=-9999;var c1=qaAll(INTER_SEL);for(var j=0;j<c1.length;j++){var he=c1[j];if(!vs(he)||isTabLike(he)||inTabTitle(he)||btnKind(he)==='title')continue;var ht=tx(he);if(ht&&ht.length<=40&&ht.indexOf(H.text)>=0){var hd=isDis(he);if(AL.test(ht))ret"
            + "urn{c:null,a:{e:he,t:ht,alTxt:1}};if(hd){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))||disWait(he))return{c:null,a:null,loading:1,waitEnable:1};return{c:null,a:{e:he,t:ht}};}var _hp=candScore(he,ht);if(_hp>bP||(_hp===bP&&ht.length<bL)){bP=_hp;bL=ht.length;bH={e:he,t:ht,nav:0,by:'text'};}}}if(bH)return{c:bH,a:null};var c2=qaAll('div,span');for(var j2=0;j2<c2.length;j2++){var he2=c2[j2];if(!vs(he2)||he2.children.length>2||inTabTitle(he2)||isTried(he2))continue;var ht2=tx(he2);if(ht2&&ht2.length<=30&&ht2.indexOf(H.text)>=0&&!AL.test(ht2)&&!isDis(he2)&&!innerDisOf(he2)&&ht2.length<bL){bL=ht2.length;bH={e:he2,t:ht2,nav:0,by:'text'};}}if(bH)return{c:bH,a:null};}var es=qaAll(INTER_SEL),best=null,bestP=-1,a=null;for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s))continue;var d=isDis(e);if(AL.test(s)){if(!a||inNav(a.e))a={e:e,t:t,alTxt:1};continue;}if(d&&(EXACT.test(s)||userHit(s))){if(chDom()||(Date.now()-startAt<Math.max(preDelayMs,6000))){waitEn=1;continue;}if(!a)a={e:e,t:t+'(已不可点)'};continue;}if(!d&&(CL.test(s)||userHit(s))){var hr=String(e.getAttribute&&e.getAttribute('href')||'');var isLink=(e.tagName==='A'&&hr&&hr!=='#'&&hr.indexOf('javascript:')!==0);var nav=(inNav(e)||isLink||isActTab(e)||btnKind(e)==='tab')?1:0;if(nav&&(clickedNavs[elKey(e)]||isActTab(e)))continue;var p=nav?20:candScore(e,s);if(p>bestP){bestP=p;best={e:e,t:t,nav:nav,by:nav?'nav':'generic'};}}}if(a&&a.alTxt&&!inNav(a.e)&&best&&best.nav){best=null;}if(!best&&!a&&waitEn)return{c:null,a:null,loading:1,waitEnable:1};if(!best&&!a){var dvs=qaAll('div,span');for(var k=0;k<dvs.length;k++){var de=dvs[k];if(!vs(de)||de.children.length>2||inNav(de)||inTabTitle(de)||isBadAncestor(de)||isTried(de))continue;var dt=tx(de),w=dt.rep"
            + "lace(/\\s+/g,'');if(!w||w.length>16||BD.test(w))continue;var dw=(de.ownerDocument&&de.ownerDocument.defaultView)||window;var cur='';try{cur=dw.getComputedStyle(de).cursor||'';}catch(ex){}if(cur!=='pointer'&&!EXACT.test(w))continue;if(AL.test(w)||isDis(de)){if(AL.test(w)){a={e:de,t:dt,alTxt:1};break;}if(EXACT.test(w)&&!chDom()&&(Date.now()-startAt>=Math.max(preDelayMs,6000))){a={e:de,t:dt};break;}continue;}var _dDis=innerDisOf(de);if(_dDis){a={e:_dDis,t:tx(_dDis)||dt};break;}if(CL.test(w)||userHit(w)){best={e:de,t:dt,nav:0,by:'generic'};break;}}}if(!best&&!a&&cardOnly0)return{c:null,a:null,cardOnly:cardOnly0};return{c:best,a:a};}function sc(){var r=scRaw();if(r&&r.cardOnly&&!r.c){var _exC=exactCustomBtn();var altC=(_exC&&!_exC.dis)?_exC:(regionBtnOf(r.cardOnly.e)||findNextCand(r.cardOnly.e));if(altC)return{c:altC,a:r.a};}if(r&&r.c&&!r.c.nav){if(isTried(r.c.e)){var alt=findNextCand(r.c.e);if(alt)return{c:alt,a:r.a};return{c:null,a:r.a,triedOnly:1};}if(r.c.by!=='exact-text'&&r.c.by!=='region-custom'&&r.c.by!=='region-point'&&r.c.by!=='custom-variant')r.c=preferStructBtn(r.c);if(r.c&&isTried(r.c.e)){var alt2=findNextCand(r.c.e);if(alt2)r.c=alt2;else return{c:null,a:r.a,triedOnly:1};}}return r;}function tryExpandMenu(){if(subExpCnt<2){var subs=qaAll('[aria-expanded=false],[data-state=closed],.ant-menu-submenu-title,.el-sub-menu__title,.semi-navigation-sub-title,.n-submenu>.n-menu-item-content');for(var i=0;i<subs.length;i++){var se=subs[i];if(!vs(se))continue;var st=tx(se),ss=st.replace(/\\s+/g,'');if(!ss||ss.length>24||BD.test(ss)||!SUB_P.test(ss))continue;var sk=elKey(se);if(expandedSubs[sk])continue;expandedSubs[sk]=1;subExpCnt++;safeClick(se);return {kind:'sub',t:st};}}if(drawerOpened<2){var drs=qaAll('button[aria-label*=menu i],[role=button][aria-label*=menu i],button[ari"
            + "a-label*=菜单],[role=button][aria-label*=菜单],button[aria-label*=导航],[class*=hamburger i],[class*=menu-toggle i],[class*=menu-btn i],[class*=sidebar-toggle i],[class*=nav-toggle i],.semi-navigation-collapse-btn');for(var j=0;j<drs.length;j++){var de=drs[j];if(!vs(de)||isDis(de))continue;var dt=tx(de);if(dt&&BD.test(dt))continue;var dk='d:'+elKey(de)+':'+j;if(clickedDrawers[dk])continue;clickedDrawers[dk]=1;drawerOpened++;safeClick(de);return {kind:'drawer',t:dt||'菜单'};}var hBtns=qaAll('header button,header [role=button],header a,nav button,nav [role=button],[class*=header i] button,[class*=header i] [role=button],[class*=topbar i] button,[class*=navbar i] button,[class*=navbar i] [role=button]');for(var k=0;k<hBtns.length;k++){var hb=hBtns[k];if(!vs(hb)||isDis(hb))continue;var ht=tx(hb);if(ht&&!/^[☰≡]+$/.test(ht))continue;if(!ht&&!hb.querySelector('svg,i,img'))continue;var hMeta=(String(hb.getAttribute&&hb.getAttribute('aria-label')||'')+' '+String(hb.getAttribute&&hb.getAttribute('title')||'')+' '+String(typeof hb.className==='string'?hb.className:'')).toLowerCase();if(/avatar|user|profile|account|notif|bell|lang|theme|dark|light|close|back|logout|退出/.test(hMeta))continue;var r=hb.getBoundingClientRect();var ww=((hb.ownerDocument&&hb.ownerDocument.defaultView)||window).innerWidth||390;if(r.width>=18&&r.width<=68&&r.height>=18&&r.height<=68&&r.top<100&&r.left<140&&navd===0){var hk='h:'+Math.round(r.left)+':'+Math.round(r.top);if(clickedDrawers[hk])continue;clickedDrawers[hk]=1;drawerOpened++;safeClick(hb);return {kind:'drawer',t:'侧边菜单'};}}}return null;}function pt(){var n=qaAll('[class*=toast],[class*=message],[class*=alert],[role=alert],[class*=notify],[class*=snack]'),o=[];for(var i=0;i<n.length;i++)if(vs(n[i])){var t=tx(n[i]);if(t)o.push(t);}return o.join(' · ');}functi"
            + "on mok(){var m=qaAll('[role=dialog] button,[class*=modal] button,[class*=dialog] button,[class*=popup] button');for(var i=0;i<m.length;i++){var b=m[i];if(!vs(b)||isDis(b))continue;if(/^(确认|确定|提交|继续|签到|立即签到|领取|验证|确认签到|confirm|submit|ok|verify)$/i.test(tx(b).replace(/\\s+/g,''))){safeClick(b);return 1;}}return 0;}function snapAlKeys(){var m={},es=qaAll(INTER_SEL+',div,span');for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e);if(t&&t.length<=36&&AL.test(t.replace(/\\s+/g,'')))m[elKey(e)]=1;}return m;}var clicked=0,clickAt=0,clicking=0,clickedEl=null,preAlKeys=null;var net={ok:0,al:0,exp:0,err:'',chErr:0,hits:0,raw:0,msg:'',amt:null,quota:null,pts:null,amtExplicit:0};var clickAttempts=0,lastClickTxt='',lastClickKind='',lastClickBy='',lastClickDesc='',clickHref='',clickTok=0;var IGN=/cdn-cgi\\/|sentry|analytics|collect|telemetry|heartbeat|ping|gtag|clarity/i;var BADREQ=/\\/(logout|login|sign-?in|refresh|auth\\/|oauth|pay|order|delete|password|token|key|log|event|track|stat|profile|setting|upload|chat|completions|responses)/i;var CKURL=/check[_-]?in|sign[_-]?in|attendance|welfare|claim|reward|bonus|daily|clock|grant|qiandao|\\/sign(?:$|\\/|\\?|_in_reward)/i;function pathQ(w,u){try{var pu=new URL(String(u||''),(w&&w.location&&w.location.href)||location.href);return (pu.pathname+pu.search).toLowerCase();}catch(e){return String(u||'').toLowerCase();}}function noteRaw(w,u,m){if(!clicked)return;var pq=pathQ(w,u),ml=String(m||'GET').toUpperCase();if(IGN.test(pq)||/turnstile|captcha|challenges\\.cloudflare/i.test(pq))return;if(BADREQ.test(pq)&&!CKURL.test(pq))return;if(ml!=='GET'||CKURL.test(pq))net.raw=(net.raw||0)+1;}function eatNet(w,u,m,st,body){if(!clicked)return;var pq=pathQ(w,u),ml=String(m||'GET').toUpperCase();if(IGN.test(pq)||(BADREQ.test(pq)&&!CKURL.test(pq)))"
            + "return;if(ml==='GET'&&!CKURL.test(pq))return;net.hits++;var j=null;try{j=JSON.parse(body||'');}catch(e){}var msg=(j&&(j.message||j.msg||(j.error&&j.error.message)))||'';var bStr=String(msg||body||'').slice(0,300);if(st===401){if(j||!/<html|<!doctype|cloudflare|just a moment/i.test(bStr)){net.exp=1;net.msg=msg||('HTTP 401 ('+pq+')');}return;}if(st===403){if((/unauthenticated|not logged in|login required|invalid token|token expired|session expired|jwt expired|auth_expired|auth_invalid|未登录|登录失效|登录已失效|登录过期|令牌无效|令牌已过期|会话失效|请先登录|请重新登录/i.test(bStr)||(bStr.toLowerCase().indexOf('unauthorized')>=0&&bStr.toLowerCase().indexOf('client')<0))){net.exp=1;net.msg=msg||('HTTP 403 ('+pq+')');}else if(CH_ERR.test(bStr)){net.chErr=1;}else if(j||msg){net.err=msg||('HTTP 403 ('+pq+')');}return;}var nc0=function(o){return !!(o&&(o.checked_in===false||o.checked_in_today===false||o.claimed_today===false||o.signed_today===false||o.today_signed===false||o.has_checked_in===false||o.claimed===false));};var explNc=nc0(j)||nc0(j&&j.data)||nc0(j&&j.data&&j.data.stats);if(!explNc&&/already|claimed|已签|已领|已补满|重复签到|明天再来|明日再来/i.test(bStr)){net.al=1;net.msg=msg;return;}if(st===409){net.err=msg||'HTTP 409 冲突，待核验';return;}if(CH_ERR.test(bStr)){net.chErr=1;return;}if(st>=200&&st<300){if(j&&(j.success===false||(typeof j.code==='number'&&j.code!==0))){net.err=msg||('错误码 '+j.code);return;}var d=(j&&j.data&&typeof j.data==='object')?j.data:(j||{});var hasAmt=false;var qk=['quota_awarded','quota'];for(var qi=0;qi<qk.length;qi++)if(d[qk[qi]]!=null&&isFinite(Number(d[qk[qi]]))){net.quota=Number(d[qk[qi]]);if(qk[qi]==='quota_awarded')net.amtExplicit=1;hasAmt=true;break;}if(net.quota==null){var pk=['points_awarded','reward_points','awarded_points','points_added','earned_points'];for(var pi=0;pi<pk.length;pi++)if(d[pk["
            + "pi]]!=null&&isFinite(Number(d[pk[pi]]))){net.pts=Number(d[pk[pi]]);hasAmt=true;break;}var ak=['amount','reward','bonus','granted','added','claimed_amount','credit'];if(net.pts==null)for(var ai=0;ai<ak.length;ai++)if(d[ak[ai]]!=null&&isFinite(Number(d[ak[ai]]))){if(/积分|point/i.test(bStr)||/points?/i.test(pq)){net.pts=Number(d[ak[ai]]);}else{net.amt=Number(d[ak[ai]]);if(ak[ai]!=='credit')net.amtExplicit=1;}hasAmt=true;break;}}if(net.pts==null){var pmT=bStr.match(/[+＋]?\\s*(\\d+(?:\\.\\d+)?)\\s*积分/);if(pmT){net.pts=parseFloat(pmT[1]);hasAmt=true;}}if(ml==='GET'&&!hasAmt&&!OK.test(bStr))return;if(CKURL.test(pq)||hasAmt||OK.test(bStr)){net.ok=1;net.msg=msg;}return;}if(st>=400){net.err=msg||('HTTP '+st);}}function armWin(w){if(!w||w.__JZ_ACNET__)return;w.__JZ_ACNET__=1;try{if(w.document&&!w.document.__JZ_FORM__){w.document.__JZ_FORM__=1;w.document.addEventListener('submit',function(ev){try{var f=ev.target;noteRaw(w,(f&&f.action)||location.href,'POST');}catch(e){}},true);}}catch(e){}try{if(w.navigator&&w.navigator.sendBeacon&&!w.navigator.__JZ_BEACON__){var ob=w.navigator.sendBeacon.bind(w.navigator);w.navigator.__JZ_BEACON__=1;w.navigator.sendBeacon=function(u,d){noteRaw(w,u,'POST');return ob(u,d);};}}catch(e){}try{var of=w.fetch;if(of)w.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'',m=(o&&o.method)||(i&&i.method)||'GET';noteRaw(w,u,m);return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){eatNet(w,u,m,r.status,t);});}catch(e){}return r;});};}catch(e){}try{var xo=w.XMLHttpRequest.prototype.open,xs=w.XMLHttpRequest.prototype.send;w.XMLHttpRequest.prototype.open=function(m,u){this.__am=m;this.__au=u;return xo.apply(this,arguments);};w.XMLHttpRequest.prototype.send=function(){noteRaw(w,this.__au,this.__am);this.addEventListener('load'"
            + ",function(){try{eatNet(w,this.__au,this.__am,this.status,this.responseText||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}}function armAll(){var ds=allDocs();for(var i=0;i<ds.length;i++){try{armWin(ds[i].defaultView);}catch(e){}}}armAll();var steps=(H&&Array.isArray(H.steps))?H.steps.slice(0,4):[];var stKey='__jz_autock_st_'+__NONCE__,stepIdx=0,stepWait=0,stepTicks=0;function readStepIdx(){var v=0;try{v=parseInt(sessionStorage.getItem(stKey)||'0',10)||0;}catch(e){}if(!v){try{var wn=String(window.name||'');if(wn.indexOf('__JZACST_:'+__NONCE__+':')===0)v=parseInt(wn.split(':')[2]||'0',10)||0;}catch(e){}}return v;}function saveStepIdx(v){try{sessionStorage.setItem(stKey,String(v));}catch(e){}try{window.name='__JZACST_:'+__NONCE__+':'+v;}catch(e){}}stepIdx=readStepIdx();ban('等待点击『'+waitWord()+'』',0);var startAt=Date.now(),lastHref=location.href,preDelayMs=(H&&Number(H.delayMs)>0)?Math.min(30000,Number(H.delayMs)):0,needVis=!!(H&&(H.needVisible||H.resume));var sc0=0,cfW=0,pc=0,preHits=0,ticks=0,sawDisBtn=0,chRetry=0;var __regionOpen=0,__regionRect=null;\nfunction hideRegionOverlay(){__regionOpen=0;try{var o=D.getElementById('__jz_region_overlay');if(o)o.remove();var b=D.getElementById('__jz_pick_bar');if(b)b.remove();var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();if(D.body)D.body.style.overflow='';}catch(e){}}\nfunction showRegionOverlay(){if(__regionOpen||dn)return;__regionOpen=1;__regionRect=null;try{\nvar ov=D.createElement('div');ov.id='__jz_region_overlay';ov.style.cssText='position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483645;background:rgba(15,23,42,.18);touch-action:none;overscroll-behavior:none;';(D.body||D.documentElement).appendChild(ov);\nif(D.body)D.body.style.overflow='hidden';\n"
            + "var bar=D.createElement('div');bar.id='__jz_pick_bar';bar.style.cssText='box-sizing:border-box;position:fixed;left:8px;right:8px;bottom:10px;z-index:2147483647;background:rgba(15,23,42,.96);color:#f8fafc;border-radius:14px;padding:10px;box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;';(D.body||D.documentElement).appendChild(bar);\nvar title=D.createElement('div');title.textContent=regionPrompt();title.style.cssText='font-size:14px;font-weight:700;text-align:center;margin:0 0 8px 0;';bar.appendChild(title);\nvar row=D.createElement('div');row.style.cssText='display:flex;gap:6px;align-items:center;';bar.appendChild(row);\nfunction mkRBtn(txt,bg,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='flex:1 1 0;height:40px;border-radius:9px;border:1px solid rgba(255,255,255,.22);background:'+bg+';color:#fff;font-size:13px;font-weight:700;';b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();fn();},false);row.appendChild(b);return b;}\n"
            + "var confirmBtn=mkRBtn('确认','#059669',function(){if(!__regionRect)return;var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var rawR={x:__regionRect.left/vw,y:__regionRect.top/vh,w:__regionRect.width/vw,h:__regionRect.height/vh,sy:Math.max(0,Math.round(window.scrollY||0))};try{ov.style.display='none';var _bx0=D.getElementById('__jz_pick_box');if(_bx0)_bx0.style.display='none';var _cx=__regionRect.left+__regionRect.width/2,_cy=__regionRect.top+__regionRect.height/2;var _ch=deepElFromPoint(_cx,_cy);if(_ch&&_ch.ownerDocument){var _cd=_ch.ownerDocument,_cw=_cd.defaultView||window;if(_cd!==D){var _fi=docFrameItem(_cd),_ox=_fi?_fi.ox:0,_oy=_fi?_fi.oy:0,_fw=Math.max(1,_cw.innerWidth||vw),_fh=Math.max(1,_cw.innerHeight||vh);rawR.fx=(__regionRect.left-_ox)/_fw;rawR.fy=(__regionRect.top-_oy)/_fh;rawR.fw=__regionRect.width/_fw;rawR.fh=__regionRect.height/_fh;rawR.fsy=Math.max(0,Math.round(_cw.scrollY||0));}var _sc=_ch;while(_sc&&_sc.nodeType===1&&_sc!==_cd.body&&_sc!==_cd.documentElement){if(_sc.scrollTop>0&&_sc.scrollHeight>_sc.clientHeight+8){rawR.csy=Math.round(_sc.scrollTop);if(window.__jzBuildSel)rawR.csel=window.__jzBuildSel(_sc).slice(0,180);break;}_sc=_sc.parentElement;}var _btn=(_ch.closest)?_ch.closest('button,a,[role=button],input[type=button],input[type=submit]'):null;if(_btn&&window.__jzBuildSel){rawR.bsel=window.__jzBuildSel(_btn).slice(0,200);var _bt=stripDynAmt(tx(_btn));if(_bt&&_bt.length>=2)rawR.bkw=_bt.slice(0,32);}}ov.style.display='';if(_bx0)_bx0.style.display='';}catch(eCap){ov.style.display='';}var reg=normRegion(rawR);if(!reg){title.textContent='区域太小，请重新圈选';return;}H=H||{};H.region=reg;__regionCleared=0;__exactForce=1;__regionJustPicked=1;try{RelayPickSink.regionPicked(__NONCE__,JSON.stringify(reg));}catch(e){}hideRegionOverlay("
            + ");ban('等待点击『'+waitWord()+'』',0);setTimeout(loop,300);});\nconfirmBtn.style.opacity='.45';\nmkRBtn('重圈','rgba(100,116,139,.85)',function(){__regionRect=null;var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();confirmBtn.style.opacity='.45';title.textContent=regionPrompt();});\nmkRBtn('清除','rgba(220,38,38,.85)',function(){if(H)delete H.region;__regionCleared=1;__regionRect=null;var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();confirmBtn.style.opacity='.45';try{RelayPickSink.regionPicked(__NONCE__,'');}catch(e){}title.textContent='已清除区域，请重新圈选';});\nmkRBtn('取消','rgba(71,85,105,.9)',function(){hideRegionOverlay();rp({ok:false,needRegion:true,cancelled:true,clicked:false,chPassed:!!chDone,chMs:chMs,text:regionPrompt(),customTag:customTag()});});\nvar sx=0,sy=0,dragging=0;\nfunction drawBox(x,y){var left=Math.min(sx,x),top=Math.min(sy,y),w=Math.abs(x-sx),h=Math.abs(y-sy);__regionRect={left:left,top:top,width:w,height:h};var bx=D.getElementById('__jz_pick_box');if(!bx){bx=D.createElement('div');bx.id='__jz_pick_box';(D.body||D.documentElement).appendChild(bx);}bx.style.cssText='position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;left:'+left+'px;top:'+top+'px;width:'+w+'px;height:'+h+'px;border:3px solid #10b981;border-radius:10px;background:rgba(16,185,129,.16);box-shadow:0 0 0 4px rgba(16,185,129,.35);';confirmBtn.style.opacity=(w>=24&&h>=24)?'1':'.45';if(w<24||h<24)__regionRect=null;}\nfunction ptOf(ev){var t=(ev.touches&&ev.touches[0])||(ev.changedTouches&&ev.changedTouches[0])||ev;return{x:t.clientX,y:t.clientY};}\nfunction onDown(ev){ev.preventDefault();ev.stopPropagation();var p=ptOf(ev);sx=p.x;sy=p.y;dragging=1;drawBox(p.x,p.y);}\n"
            + "function onMove(ev){if(!dragging)return;ev.preventDefault();ev.stopPropagation();var p=ptOf(ev);drawBox(p.x,p.y);}\nfunction onUp(ev){if(!dragging)return;ev.preventDefault();ev.stopPropagation();dragging=0;var p=ptOf(ev);drawBox(p.x,p.y);if(__regionRect)title.textContent='已圈选，点确认保存';}\nov.addEventListener('touchstart',onDown,{passive:false});ov.addEventListener('touchmove',onMove,{passive:false});ov.addEventListener('touchend',onUp,{passive:false});\nov.addEventListener('mousedown',onDown,false);ov.addEventListener('mousemove',onMove,false);ov.addEventListener('mouseup',onUp,false);\n}catch(e){__regionOpen=0;rp({ok:false,needRegion:true,clicked:false,text:regionPrompt(),customTag:customTag()});}}\n"
            + "function loop(){if(dn)return;armAll();if(location.href!==lastHref){lastHref=location.href;startAt=Date.now();chScr=0;__exactForce=0;__regionJustPicked=0;__exactMissAt=0;__exactMissSig='';window.__jzRegScr=0;}var t=pt(),h=clicked?OK.test(t):false,chPend=ch()||(CH_ERR.test(t)&&!cf()),tok=cf();if(net.exp){ban('签到失败：登录已失效，请重新登录',0);rp({needLogin:true,clicked:!!clicked,chPassed:!!chDone,chMs:chMs});return;}if(!clicked&&!clicking&&hasSkeleton()&&ticks<8){ticks++;setTimeout(loop,650);return;}if(!clicked&&!clicking&&stepIdx<steps.length&&stepTicks<28&&!chPend){stepTicks++;var curSt=steps[stepIdx],stEl=findStepEl(curSt);if(stEl){stepWait=0;stepIdx++;saveStepIdx(stepIdx);ban('正在打开菜单…',0);safeClick(stEl);setTimeout(loop,900);return;}stepWait++;var sChk=sc();if(stepWait>=4&&((stepIdx+1<steps.length&&findStepEl(steps[stepIdx+1]))||(sChk.c&&!sChk.c.nav)||sChk.a)){stepIdx++;stepWait=0;saveStepIdx(stepIdx);setTimeout(loop,260);return;}if(stepWait<8){setTimeout(loop,600);return;}stepIdx++;stepWait=0;saveStepIdx(stepIdx);}ticks++;var s=sc();if(s.waitEnable)sawDisBtn=1;if(!clicked&&!clicking&&s.needRegion&&!chPend){if(__regionJustPicked){ban('签到失败：区域内未找到『'+waitWord()+'』',0);rp({ok:false,needRegion:true,manual:true,cancelled:false,clicked:false,chPassed:!!chDone,chMs:chMs,text:'区域内没找到『'+waitWord()+'』，请手动签到',customTag:customTag()});return;}showRegionOverlay();return;}if(!clicked&&!clicking&&s.waitExact){if(ticks<52){ban(chPend?'等待安全验证通过…':'等待点击『'+waitWord()+'』',0);setTimeout(loop,800);return;}if(chPend){ban('签到失败：验证未通过，请手动完成',0);rp({ok:false,verify:true,challenge:true,clicked:false,chPassed:!!chDone,chMs:chMs,netHits:net.hits,text:'安全验证等待超时· '+customTag(),customTag:customTag()});return;}ban('签到失败：未找到『'+waitWord()+'』',0);rp({ok:false,needRegion:true,manual:true,clicked:false,chPassed:!!chDon"
            + "e,chMs:chMs,text:'没找到『'+waitWord()+'』，请手动签到',customTag:customTag()});return;}if(!clicked&&!clicking&&s.cardOnly){ban('签到失败：未找到签到按钮',0);if(ticks<20){setTimeout(loop,800);return;}rp({ok:false,cardOnly:true,customTag:customTag(),clicked:false,chPassed:!!chDone,chMs:chMs,netHits:net.hits,text:(s.cardOnly.t||'命中卡片·未定位按钮')+'· '+customTag()});return;}if(!clicked&&!clicking&&s.triedOnly){ban('签到失败：已点击未响应，请手动确认',0);rp({ok:false,clicked:true,noReq:true,customTag:customTag(),netHits:0,rawHits:0,attempts:clickAttempts,clickedText:lastClickTxt,clickedKind:lastClickKind,clickedBy:lastClickBy,clickedDesc:lastClickDesc,customTag:customTag(),chPassed:!!chDone,chMs:chMs,text:'已点击「'+lastClickTxt+'」('+lastClickKind+'·'+srcTag(lastClickBy)+'·'+lastClickDesc+')后未观测到签到请求·已试'+clickAttempts+'个候选仍无响应，请手动点击签到按钮· '+customTag()+'（候选词以你的自定义为准，内置词仅弱参考）'});return;}if(chPend&&!hasCfField()&&!clicked&&s.c&&!s.c.nav&&(sawDisBtn||(Date.now()-startAt>=Math.max(preDelayMs,5500)))){chPend=0;if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}}var btnDis=!!(clicked&&clickedEl&&(!clickedEl.isConnected||isDis(clickedEl)));var newAl=!!(s.a&&(!preAlKeys||!preAlKeys[elKey(s.a.e)]||btnDis));if(clicked&&(net.ok||(h&&(Date.now()-clickAt>=650)))){var okTitle='签到成功';ban(okTitle,1);rp({ok:true,clicked:true,netOk:!!net.ok,successHint:!!h,btnDis:btnDis,netAmt:net.amt,netQuota:net.quota,netPts:net.pts,netAmtExplicit:!!net.amtExplicit,netHits:net.hits,chPassed:!!chDone,chMs:chMs,text:net.msg||t});return;}if(net.al||(clicked&&newAl&&!chPend&&Date.now()-clickAt>=700)||(!clicked&&s.a&&s.a.alTxt&&!s.c&&ticks>=3)){ban('今日已签到',1);rp({ok:true,already:true,netAlready:!!net.al,strongAlready:(!clicked&&!!(s.a&&s.a.alTxt)&&strongAlEl(s.a.e,s.a.t)),strongStruct:(!clicked&&!!(s.a&&s.a.alTxt)&&strongAlEl(s.a.e,s.a.t)),clicked:!!clicked,netH"
            + "its:net.hits,chPassed:!!chDone,chMs:chMs,text:net.msg||t||(s.a&&s.a.t)||''});return;}if(!clicked&&s.a&&!s.a.alTxt&&!s.c&&!chPend&&ticks>=8){ban('签到失败：按钮不可点，请手动确认',0);rp({ok:false,alreadyHint:true,clicked:false,chPassed:!!chDone,chMs:chMs,text:'disabled-btn'});return;}if(clicked&&(net.chErr||CH_ERR.test(t))&&chRetry<2&&Date.now()-clickAt>=3000){clicked=0;clicking=0;chRetry++;startAt=Date.now();ban('等待安全验证通过…',0);setTimeout(loop,3500);return;}if(clicked&&net.err&&!chPend&&!net.chErr){ban('签到失败：'+String(net.err).slice(0,120),0);if(ticks<45){setTimeout(loop,1200);return;}}if(clicked&&!chPend&&!net.err&&!net.chErr&&ckRetryDecision({clicked:true,rawHits:net.raw||0,netHits:net.hits,preHits:preHits,elapsedMs:Date.now()-clickAt,stateChanged:!!(h||newAl||btnDis||net.ok||net.al||location.href!==clickHref||(tok&&!clickTok)),attempts:clickAttempts})==='retry-next'){if(!pc&&mok()){pc=1;setTimeout(loop,1000);return;}markTried(clickedEl);ban('已点击，等待确认…',0);clicked=0;clicking=0;pc=0;cfW=0;sc0=0;setTimeout(loop,300);return;}if(chPend){if(!sc0){sc0=1;preHits=net.hits;}ban('等待安全验证通过…',0);if(ticks<50)setTimeout(loop,1000);else{ban('签到失败：验证未通过，请手动完成',0);rp({ok:false,verify:true,challenge:true,clicked:!!clicked,chPassed:!!chDone,chMs:chMs,netHits:net.hits,text:'安全验证等待超时· '+customTag(),customTag:customTag()});}return;}if(clicked&&(sc0||tok||net.chErr)){ban('等待点击『'+waitWord()+'』',0);cfW++;if(cfW>=2&&!pc&&net.hits<=preHits&&mok()){pc=1;}if(ticks<54){setTimeout(loop,1000);return;}}if(clicked&&!pc&&Date.now()-clickAt>=1400&&net.hits<=preHits&&mok()){pc=1;setTimeout(loop,1000);return;}if(!clicked&&!clicking&&s.waitEnable){ban('等待点击『'+waitWord()+'』',0);if(ticks<52){setTimeout(loop,800);return;}ban('签到失败：验证未通过，请手动完成',0);rp({ok:false,verify:true,challenge:true,clicked:false,chPassed:!!chDone,chMs:chMs"
            + ",netHits:net.hits,text:'安全验证等待超时（按钮未启用）'});return;}if(!clicked&&!clicking&&s.c){if(s.c.nav&&navd<3){navd++;clickedNavs[elKey(s.c.e)]=1;startAt=Date.now();ban('正在打开签到页…',0);safeClick(s.c.e);setTimeout(loop,1250);return;}if(ckClickGate({needVisible:needVis,challenge:chPend,token:tok,chDone:chDone,btnDisabled:isDis(s.c.e),delayMs:preDelayMs,elapsedMs:Date.now()-startAt})!=='click'){ban('等待点击『'+waitWord()+'』',0);if(ticks<52+Math.ceil(preDelayMs/700)){setTimeout(loop,700);return;}ban('签到失败：验证未通过，请手动完成',0);rp({ok:false,verify:true,challenge:true,clicked:false,chPassed:!!chDone,chMs:chMs,netHits:net.hits,text:'安全验证等待超时· '+customTag(),customTag:customTag()});return;}clicking=1;var targetEl=s.c.e,targetTxt=s.c.t,targetKind=s.c.kind||btnKind(targetEl),targetBy=s.c.by||'';lastClickTxt=targetTxt;lastClickKind=targetKind;lastClickBy=targetBy;lastClickDesc=elDesc(targetEl);preAlKeys=snapAlKeys();ban('等待点击『'+waitWord()+'』',0);try{targetEl.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(e){try{targetEl.scrollIntoView(true);}catch(e2){}}setTimeout(function(){if(dn)return;net={ok:0,al:0,exp:0,err:'',chErr:0,hits:0,raw:0,msg:'',amt:null,quota:null,pts:null,amtExplicit:0};clicked=1;clickAttempts++;clickHref=location.href;clickTok=cf();clickAt=Date.now();clickedEl=targetEl;preHits=0;ban('已点击，等待确认…',0);safeClick(targetEl);setTimeout(loop,950);},380);return;}var _btCk=((D.body&&D.body.innerText)||'');if(!clicked&&!clicking&&!s.c&&!s.a&&ticks>=3&&strongAlreadyStruct()){ban('今日已签到',1);rp({ok:false,alreadyHint:true,strongAlready:true,strongStruct:true,clicked:false,chPassed:!!chDone,chMs:chMs,text:'page-text'});return;}var _onCkCard=/每日签到|DAILY\\s+CHECK-?IN|签到前需完成|正在读取当前登录用户|今日已签到|立即签到/i.test(_btCk);if(!clicked&&!clicking&&!s.c&&!s.a&&!_onCkCard&&ticks>=2){var ex=tryExp"
            + "andMenu();if(ex){ban('正在打开菜单…',0);setTimeout(loop,850);return;}}if(!clicked&&!clicking&&!s.c&&!s.a&&ticks>=4&&tryScrollScan()){ban('正在查找签到按钮…',0);setTimeout(loop,700);return;}if(!clicked&&!clicking&&ticks>=2){var fu=findFrameUrl();var jk='__ac_j_'+__NONCE__;var jumped=0;try{jumped=sessionStorage.getItem(jk)==='1'?1:0;}catch(e){}if(fu&&!jumped){try{sessionStorage.setItem(jk,'1');}catch(e){}ban('正在打开签到页…',0);location.href=fu;return;}}if(!clicked&&isLg()&&ticks>=4){ban('签到失败：登录已失效，请重新登录',0);rp({needLogin:true,clicked:false,chPassed:!!chDone,chMs:chMs});return;}if(ticks<52){setTimeout(loop,950);return;}ban('签到失败：等待超时，请手动签到',0);rp({ok:false,verify:!clicked,clicked:!!clicked,chPassed:!!chDone,chMs:chMs,netHits:net.hits,clickedText:lastClickTxt,clickedKind:lastClickKind,clickedBy:lastClickBy,clickedDesc:lastClickDesc,customTag:customTag(),attempts:clickAttempts,noReq:!!(clicked&&!(net.raw||0)&&net.hits<=preHits),netErr:net.err||'',text:(clicked&&net.err)?('签到失败：'+String(net.err)):(clicked?('已点击「'+lastClickTxt+'」('+lastClickKind+'·'+srcTag(lastClickBy)+'·'+lastClickDesc+')等待响应超时'+((net.raw||0)?'·请求已发出待核验':'·未观测到签到请求')+'· '+customTag()):('等待超时·未定位签到按钮· '+customTag()))});}setTimeout(loop,600);})";
    // ==AUTOCK-JS-END==
    static String autockJs() { return AUTOCK_JS_1 + AUTOCK_JS_2; }

    private static final String STEP_REC_JS =
            "(function(__NONCE__,__CK_TEXT__){if(window.__jzStepRecOn)return;window.__jzStepRecOn=1;window.__jzCkText=String(__CK_TEXT__||'');"
            + "window.__jzStepRec=window.__jzStepRec||[];window.__jzStepUrl=location.href;window.__jzLastClick=null;var learnedOnce=0,alreadySeen=0;"
            + "function escAttr(v){return String(v||'').replace(/\\\\/g,'\\\\\\\\').replace(/\"/g,'\\\\\"');}"
            + "var DYN_ID=/^(el-id-|radix-|headlessui-|rc-|n-\\d|react-|ember|mui-|chakra-|downshift-|headless)|[0-9a-f]{8,}|\\d{4,}$/i;"
            + "function goodId(id){return !!(id&&/^[A-Za-z_][A-Za-z0-9_-]{0,60}$/.test(id)&&!DYN_ID.test(id));}"
            + "function buildSel(el){if(!el||el.nodeType!==1)return '';var doc=el.ownerDocument||document;"
            + "if(goodId(el.id)){try{if(doc.querySelectorAll('#'+el.id).length===1)return '#'+el.id;}catch(e){}}"
            + "var tid=el.getAttribute&&el.getAttribute('data-testid');"
            + "if(tid&&tid.length<=48&&!/[\\r\\n\"\\]]/.test(tid)){var s1='[data-testid=\"'+escAttr(tid)+'\"]';try{if(doc.querySelectorAll(s1).length===1)return s1;}catch(e){}}"
            + "var al=el.getAttribute&&el.getAttribute('aria-label');"
            + "if(al&&al.length>=1&&al.length<=36&&!/[\\r\\n\"\\]]/.test(al)){var s2=el.tagName.toLowerCase()+'[aria-label=\"'+escAttr(al)+'\"]';try{if(doc.querySelectorAll(s2).length===1)return s2;}catch(e){}}"
            + "if(el.tagName==='A'){var hr=el.getAttribute&&el.getAttribute('href');if(hr&&hr.length>1&&hr.length<=80&&hr!=='#'&&hr.indexOf('javascript:')!==0&&!/[\\r\\n\"\\]]/.test(hr)){var s3='a[href=\"'+escAttr(hr)+'\"]';try{if(doc.querySelectorAll(s3).length===1)return s3;}catch(e){}}}"
            + "var dcy=(el.getAttribute&&(el.getAttribute('data-cy')||el.getAttribute('data-action')||el.getAttribute('name')))||'';if(dcy&&dcy.length>=2&&dcy.length<=48&&!/[\\r\\n\"\\]]/.test(dcy)){var attrN=el.getAttribute('data-cy')?'data-cy':(el.getAttribute('data-action')?'data-action':'name');var s4=el.tagName.toLowerCase()+'['+attrN+'=\"'+escAttr(dcy)+'\"]';try{if(doc.querySelectorAll(s4).length===1)return s4;}catch(e){}}"
            + "if(typeof el.className==='string'&&el.className.trim()){var cls=el.className.trim().split(/\\s+/).filter(function(cn){return /^[a-zA-Z_][a-zA-Z0-9_-]{2,36}$/.test(cn)&&!/^(css-|sc-|jsx-|tw-|w-|h-|p[xytrbl]?-|m[xytrbl]?-|text-|bg-|border|flex|grid|gap-|items-|justify-|rounded|shadow|hover:|focus:|active:|dark:|sm:|md:|lg:|xl:|col-|row-|ant-btn$|el-button$|n-button$|btn$)/.test(cn)&&!/[0-9a-f]{6,}$/i.test(cn);}).slice(0,2);if(cls.length){var s5=el.tagName.toLowerCase()+'.'+cls.join('.');try{if(doc.querySelectorAll(s5).length===1)return s5;}catch(e){}}}"
            + "var p=[],c=el;for(var d=0;d<10&&c&&c.nodeType===1;d++){var tag=c.tagName.toLowerCase();if(d>0&&goodId(c.id)){try{if(doc.querySelectorAll('#'+c.id).length===1){p.unshift('#'+c.id);break;}}catch(e){}}"
            + "var ix=1,sib=c;while((sib=sib.previousElementSibling)){if(sib.tagName===c.tagName)ix++;}"
            + "p.unshift(tag+':nth-of-type('+ix+')');var cand=p.join('>');if(d>=2){try{if(doc.querySelectorAll(cand).length===1)return cand;}catch(e){}}"
            + "c=c.parentElement;if(!c||c.tagName==='BODY'||c.tagName==='HTML')break;}return p.join('>');}"
            + "window.__jzBuildSel=buildSel;"
            + "function syncUrl(){if(location.href!==window.__jzStepUrl){window.__jzStepRec=[];window.__jzStepUrl=location.href;}}"
            + "window.addEventListener('hashchange',syncUrl,true);window.addEventListener('popstate',syncUrl,true);"
            + "var REC_SEL='button,a,[role=button],[role=menuitem],[role=tab],[role=menuitemcheckbox],[role=menuitemradio],summary,.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.n-submenu,.semi-navigation-item,.semi-navigation-sub-title,[aria-expanded],[aria-haspopup],[class*=menu-item i],[class*=nav-item i],[class*=tab-item i]';"
            + "function findRecEl(w,raw){var el=(raw&&raw.nodeType===1)?raw:(raw&&raw.parentElement?raw.parentElement:null);if(!el)return null;"
            + "if(el.id==='__jz_pick_ban'||el.id==='__jz_pick_bar'||(el.closest&&(el.closest('#__jz_pick_ban')||el.closest('#__jz_pick_bar'))))return null;"
            + "var hit=(el.closest)?el.closest(REC_SEL):null;"
            + "if(hit&&hit.tagName==='INPUT'&&hit.type!=='button'&&hit.type!=='submit')return null;"
            + "if(!hit){var c=el.closest?el.closest('li,div,span'):el;if(c&&c.nodeType===1&&c.children.length<=4){var r=c.getBoundingClientRect();var area=r.width*r.height;var cur='';try{cur=w.getComputedStyle(c).cursor||'';}catch(e){}if(cur==='pointer'&&r.width>=16&&r.height>=16&&area<(w.innerWidth*w.innerHeight*0.35))hit=c;}}"
            + "if(!hit)return null;var br=hit.getBoundingClientRect();if(br.width<8||br.height<8||br.width*br.height>(w.innerWidth*w.innerHeight*0.45))return null;return hit;}"
            + "function round3(n){return Math.round(Math.max(0,Math.min(1,n||0))*1000)/1000;}"
            + "function deriveKw(t){t=String(t||'').replace(/\\s+/g,' ').trim();if(!t)return '';var stripped=t.replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[+\\-·•:：]/g,' ').replace(/\\s+/g,' ').trim();if(stripped.length>=2&&stripped.length<=20)return stripped;return t.slice(0,20);}"
            + "function frameOffsetOf(el){var ox=0,oy=0;try{var cur=(el&&el.ownerDocument&&el.ownerDocument.defaultView)||window;for(var d=0;d<6&&cur&&cur!==window;d++){var fe=cur.frameElement;if(!fe)break;var fr=fe.getBoundingClientRect();ox+=(fr.left||0)+(fe.clientLeft||0);oy+=(fr.top||0)+(fe.clientTop||0);cur=cur.parent;}}catch(e){}return{x:ox,y:oy};}function extractAnchor(el){var out={};if(!el||el.nodeType!==1)return out;var w=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var docH=Math.max(vh,(document.documentElement&&document.documentElement.scrollHeight)||vh);var b=el.getBoundingClientRect(),fo=frameOffsetOf(el),bl=b.left+fo.x,bt=b.top+fo.y;var fix=0,p=el;while(p&&p.nodeType===1){try{var ps=w.getComputedStyle(p).position;if(ps==='fixed'||ps==='sticky'){fix=1;break;}}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}out.pos={rx:round3((bl+b.width/2)/vw),ry:round3((bt+b.height/2)/vh),rw:round3(b.width/vw),rh:round3(b.height/vh),py:round3((bt+b.height/2+(window.scrollY||0))/docH),fix:fix};var own=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim();var kw=deriveKw(own);if(kw)out.kw=kw;var ctx='',cur=el.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var parts=[];var hds=cur.querySelectorAll('h1,h2,h3,h4,h5,h6,label,[class*=title i],[class*=head i],[class*=label i]');for(var hi=0;hi<hds.length&&parts.length<3;hi++){if(hds[hi]===el||el.contains(hds[hi]))continue;var ht=String(hds[hi].innerText||hds[hi].textContent||'').replace(/\\s+/g,' ').trim();if(ht&&ht!==own&&ht.length<=36&&parts.indexOf(ht)<0)parts.push(ht);}if(!parts.length){var rawC=String(cur.innerText||cur.textContent||'').replace(/\\s+/g,' ').trim();if(own)rawC=rawC.split(own).join(' ').replace(/\\s+/g,' ').trim();if(rawC&&rawC.length>=2&&rawC.length<=120)parts.push(rawC.slice(0,70));}if(parts.length){ctx=parts.join(' ').replace(/\\s+/g,' ').trim().slice(0,70);break;}cur=cur.parentElement;}if(ctx)out.ctx=ctx;return out;}"
            + "window.__jzExtractAnchor=extractAnchor;"
            + "function framePathOf(w){var out=[];try{var cur=w;while(cur&&cur!==window&&out.length<4){var fe=cur.frameElement;if(!fe)break;var src='';try{var fu=new URL(String(fe.src||fe.getAttribute('src')||''),cur.parent.location.href);src=fu.pathname+fu.search;}catch(eU){}out.unshift({sel:buildSel(fe),src:src});cur=cur.parent;}}catch(e){}return out;}"
            + "function strongAlTxt2(t){var s=String(t||'').replace(/\\s+/g,' ').trim();if(!s||s.length>40)return false;if(s.length>24&&/[\u4e00-\u9fff]/.test(s))return false;if(/尚未|未签到|未领取|未打卡|还没有|没签到|昨日|昨天|明细|记录|历史|公告|说明|规则|详情|列表|累计/.test(s))return false;if(/not (already|checked|claimed|signed)|unclaimed|not yet|yesterday/i.test(s))return false;var m=s.match(/^(今日已签到|今日已领取|今日已领|已完成今日签到|今日签到完成)/);if(m){var r=s.slice(m[1].length);return r.length<=10&&(r===''||/^[\\s，。,.!！:：+＋]/.test(r));}var e=s.match(/^(already checked in today|already claimed today|checked in today|claimed today.s reward)/i);if(e){var r2=s.slice(e[1].length);return r2.length<=10&&(r2===''||/^[\\s,.!]/.test(r2));}return false;}function ckVisible2(el){try{var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return false;var w=el.ownerDocument.defaultView;var cs=w.getComputedStyle(el);return cs.display!=='none'&&cs.visibility!=='hidden'&&cs.opacity!=='0';}catch(e){return false;}}function ckBadCtx2(el){try{var c=el,n=0;while(c&&c.nodeType===1&&n<6){var cl=String(typeof c.className==='string'?c.className:'')+' '+String(c.id||'');if(/announce|notice|history|record|news|article/i.test(cl))return true;c=c.parentElement;n++;}}catch(e){}return false;}function ckStatusCtx2(el){var r=String((el.getAttribute&&el.getAttribute('role'))||'').toLowerCase();if(el.tagName==='BUTTON'||el.tagName==='INPUT'||r==='button'||r==='status'||r==='alert'||el.disabled)return true;if(el.getAttribute&&el.getAttribute('aria-live'))return true;var cl=String(typeof el.className==='string'?el.className:'')+' '+String(el.id||'');return /status|state|result|checkin|sign|claim|reward|daily/i.test(cl);}function ckDocs2(){var out=[document];try{var ifs=document.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentDocument)out.push(ifs[i].contentDocument);}catch(e){}}}catch(e){}return out;}function hasClickableCk2(wantTxt){var want=String(wantTxt||'').replace(/\\s+/g,'');var docs=ckDocs2();for(var d=0;d<docs.length;d++){var els;try{els=docs[d].querySelectorAll('button,a,[role=button],input[type=button],input[type=submit],div,span');}catch(e){continue;}for(var i=0;i<els.length;i++){var el=els[i];if(!ckVisible2(el)||el.disabled)continue;var t=String(el.innerText||el.textContent||el.value||'').replace(/\\s+/g,' ').trim();var x=t.replace(/\\s+/g,'');if(!x||x.length>36)continue;if(/已签到|已领取|已打卡|退出|删除|说明|规则|记录|历史|公告/.test(x))continue;if(want&&x===want)return true;if(/^(签到|领取|打卡|立即签到|点击签到|每日签到|马上签到|立即领取|领取额度|领取奖励|每日打卡|check-?in|claim|claimnow)$/i.test(x))return true;var r=String((el.getAttribute&&el.getAttribute('role'))||'').toLowerCase();if((el.tagName==='BUTTON'||el.tagName==='INPUT'||r==='button')&&/签到|领取|打卡|check-?in|claim/i.test(x))return true;}}return false;}function strongAlreadyPage(wantTxt){try{if(hasClickableCk2(wantTxt))return false;var docs=ckDocs2();for(var d=0;d<docs.length;d++){var els;try{els=docs[d].querySelectorAll('button,a,[role=button],[role=status],[role=alert],div,span');}catch(e){continue;}for(var i=0;i<els.length;i++){var el=els[i];if(!ckVisible2(el)||ckBadCtx2(el))continue;var t=String(el.innerText||el.textContent||el.value||'').replace(/\\s+/g,' ').trim();if(!t||t.length>40)continue;var dis=!!el.disabled;var strong=strongAlTxt2(t)||(dis&&/^(已签到|已打卡|今日已签)$/.test(t.replace(/\\s+/g,'')));if(strong&&ckStatusCtx2(el))return true;}}return false;}catch(e){return false;}}function ckToks(pq){return String(pq||'').replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);}function ckToksHit(toks){var ST={status:1,state:1,history:1,record:1,records:1,list:1,detail:1,details:1,query:1,calendar:1,stats:1,info:1,today:1,eligibility:1,eligible:1,preview:1,claimable:1,unclaimed:1,availability:1,available:1,progress:1,summary:1,overview:1,checked:1};for(var i=0;i<toks.length;i++){if(ST[toks[i]])return true;if(toks[i]==='can'&&(toks[i+1]==='claim'||toks[i+1]==='check'))return true;}return false;}function ckRespStatusField(body){var b=String(body||'').slice(0,4000);var j=null;try{j=JSON.parse(b);}catch(e){}if(j&&typeof j==='object'){var F={canclaim:1,cancheckin:1,claimable:1,eligibility:1,eligible:1,checkedintoday:1,hascheckedin:1,ischeckedin:1,claimedtoday:1,hasclaimed:1,checkinstatus:1,signstatus:1,claimstatus:1};var budget=400;var scan=function(o,d){if(!o||typeof o!=='object'||d>6||budget--<=0)return false;var ks=Object.keys(o);for(var i=0;i<ks.length;i++){var nk=String(ks[i]).toLowerCase().replace(/[_\\-\\s]/g,'');var v=o[ks[i]];if(F[nk])return true;if((nk==='status'||nk==='state')&&typeof v==='string'){var nv=v.toLowerCase().replace(/[_\\-\\s]/g,'');if(nv==='unclaimed'||nv==='notcheckedin'||nv==='notclaimed'||nv==='unchecked'||nv==='claimable'||nv==='canclaim'||nv==='eligible'||nv==='available')return true;}if(v&&typeof v==='object'&&scan(v,d+1))return true;}return false;};return scan(j,0);}var nb=b.toLowerCase().replace(/[_\\-\\s]/g,'');return /canclaim|cancheckin|checkedintoday|hascheckedin|ischeckedin|claimedtoday|hasclaimed|checkinstatus|signstatus|\"claimable\":|\"eligibility\":/.test(nb);}function ckReqBodyStatus(rb){var body=String(rb||'').slice(0,2000);if(!body)return false;var AK={action:1,mode:1,op:1,operation:1,cmd:1,command:1,type:1,intent:1,act:1,task:1,do:1,method:1};var pairHit=function(k,v){if(ckToksHit(ckToks(k)))return true;var nk=String(k||'').toLowerCase().replace(/[_\\-\\s]/g,'');return !!AK[nk]&&(typeof v==='string'||typeof v==='number')&&ckToksHit(ckToks(String(v)));};var scan=function(o,d){if(!o||typeof o!=='object'||d>5)return false;var ks=Object.keys(o);for(var i=0;i<ks.length;i++){if(pairHit(ks[i],o[ks[i]]))return true;if(o[ks[i]]&&typeof o[ks[i]]==='object'&&scan(o[ks[i]],d+1))return true;}return false;};var t=body.trim();if(t.charAt(0)==='{'||t.charAt(0)==='['){try{return scan(JSON.parse(t),0);}catch(e){return ckToksHit(ckToks(body));}}if(body.indexOf('=')>=0){var ps=body.split('&');for(var i=0;i<ps.length;i++){var eq=ps[i].indexOf('=');var fk=eq>=0?ps[i].slice(0,eq):ps[i];var fv=eq>=0?ps[i].slice(eq+1):'';try{fk=decodeURIComponent(fk.replace(/\\+/g,' '));fv=decodeURIComponent(fv.replace(/\\+/g,' '));}catch(e2){}if(pairHit(fk,fv))return true;}return false;}return ckToksHit(ckToks(body));}function isCkStatusQuery(pq,body,rb){if(ckToksHit(ckToks(String(pq||''))))return true;if(ckReqBodyStatus(rb))return true;return ckRespStatusField(body);}function isCkClaimPath(pq){var toks=ckToks(String(pq||'').split('?')[0]);for(var i=0;i<toks.length;i++){if(toks[i]==='claim'||toks[i]==='grant')return true;if((toks[i]==='checkin'||(toks[i]==='check'&&toks[i+1]==='in'))&&(toks[i+1]==='do'||toks[i+1]==='submit'||toks[i+2]==='do'||toks[i+2]==='submit'))return true;if(toks[i]==='daily'&&toks[i+1]==='check')return true;}return false;}"
            + "function recClick(w,e){if(window.__ckPickOn)return;syncUrl();var el=findRecEl(w,e.target);if(!el)return;"
            + "var sel=buildSel(el);var txt=String(el.innerText||el.textContent||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim().slice(0,32);"
            + "var anc=extractAnchor(el);"
            + "if(!sel&&!txt&&!anc.pos)return;var now=Date.now(),arr=window.__jzStepRec;"
            + "var pre=[];for(var pi=0;pi<arr.length&&pre.length<4;pi++){var ps=arr[pi];if(ps&&ps.url===location.href&&now-(ps.ts||0)<=120000&&ps.sel!==sel)pre.push({sel:ps.sel||'',text:ps.text||'',ctx:ps.ctx||'',pos:ps.pos||null});}"
            + "window.__jzLastClick={sel:sel,text:txt,anc:anc,url:location.href,ts:now,preSteps:pre,framePath:framePathOf(w),preStrong:strongAlreadyPage(txt||window.__jzCkText)};"
            + "if(/签到|领取|打卡|check|claim/i.test(txt)&&!alreadySeen){var pollN=0;var pollT=setInterval(function(){pollN++;if(alreadySeen||pollN>16){clearInterval(pollT);return;}var lc2=window.__jzLastClick;if(lc2&&!lc2.preStrong&&strongAlreadyPage(lc2.text||window.__jzCkText)){clearInterval(pollT);alreadySeen=1;if(!learnedOnce){learnedOnce=1;try{RelayPickSink.learnedCheckin(__NONCE__,lc2.url,lc2.sel,lc2.text,lc2.preSteps&&lc2.preSteps.length?JSON.stringify(lc2.preSteps):'',JSON.stringify(lc2.anc||{}),'',lc2.framePath&&lc2.framePath.length?JSON.stringify(lc2.framePath):'',true);}catch(e){}}else{try{RelayPickSink.alreadyStrongSeen(__NONCE__,lc2.url);}catch(e){}}}},450);}"
            + "var last=arr.length?arr[arr.length-1]:null;"
            + "if(last&&last.sel===sel&&last.url===location.href){last.ts=now;if(txt&&!last.text)last.text=txt;if(anc.ctx)last.ctx=anc.ctx;if(anc.pos)last.pos=anc.pos;return;}"
            + "arr.push({sel:sel,text:txt,ctx:anc.ctx||'',pos:anc.pos||null,url:location.href,ts:now});if(arr.length>4)arr.shift();}"
            + "var L_BAD=/\\/(logout|login|sign-?in|refresh|auth\\/|oauth|pay|order|delete|password|token|key|log|event|track|stat|profile|setting|upload|chat|completions|responses)/i;"
            + "var L_CK=/check[_-]?in|welfare|claim|reward|bonus|daily|clock|grant|qiandao|\\/sign(?:$|\\/|\\?|_in_reward)/i;"
            + "var L_CAP=/turnstile|captcha|cf_token|g-recaptcha|h-captcha/i;"
            + "var L_OK=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|补满成功|already|claimed|已签到|已领取/i;"
            + "function onBrowseNet(w,u,m,st,body,rb,ct){if(learnedOnce||window.__ckPickOn||!__NONCE__)return;var lc=window.__jzLastClick;if(!lc||Date.now()-lc.ts>8000)return;var ml=String(m||'GET').toUpperCase();if(ml!=='GET'&&ml!=='POST')return;var au='',pq='',pqRaw='';try{var pu=new URL(String(u||''),(w&&w.location&&w.location.href)||location.href);au=pu.href;pq=(pu.pathname+pu.search).toLowerCase();pqRaw=pu.pathname+pu.search;}catch(e){return;}if(!/^https?:\\/\\//i.test(au))return;if(L_BAD.test(pq)&&!L_CK.test(pq))return;if(isCkStatusQuery(pqRaw,body,rb))return;var j=null;try{j=JSON.parse(body||'');}catch(e){}var msg=(j&&(j.message||j.msg||(j.error&&j.error.message)))||'';var bStr=String(msg||body||'').slice(0,300);var getClaimPath=isCkClaimPath(pqRaw);var isHit=(st===409&&/already|claimed|已签|已领/i.test(bStr)&&ml!=='GET')||(st>=200&&st<300&&!(j&&(j.success===false||(typeof j.code==='number'&&j.code!==0)))&&(ml==='GET'?(getClaimPath&&!lc.preStrong&&/签到成功|领取成功|打卡成功|already (checked|claimed)|今日已签到|今日已领取/i.test(bStr)&&!/yesterday|昨日|昨天|明细/.test(bStr)):(L_CK.test(pq)||L_OK.test(bStr))));if(!isHit)return;var alreadyStrong=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|check[\\s-]?in\\s*success|claimed\\s*success|already (checked|claimed)|今日已签到|今日已领取/i.test(bStr)&&!/yesterday|昨日|昨天|明细|记录|未到账|失败|未成功|撤销|扣除/i.test(bStr);learnedOnce=1;if(alreadyStrong)alreadySeen=1;else if(!lc.preStrong){var postN=0;var postT=setInterval(function(){postN++;if(alreadySeen||postN>12){clearInterval(postT);return;}if(strongAlreadyPage(lc.text||window.__jzCkText)){clearInterval(postT);alreadySeen=1;try{RelayPickSink.alreadyStrongSeen(__NONCE__,lc.url);}catch(e){}}},450);}var hasCap=!!document.querySelector(\"iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey]\");var bs=typeof rb==='string'?rb.slice(0,500):'';var apiStr=(!hasCap&&L_CK.test(pq)&&!L_CAP.test(pq)&&!L_CAP.test(bs)&&(ml!=='GET'||getClaimPath))?JSON.stringify({url:au,method:ml,body:bs,ct:ct||''}):'';try{RelayPickSink.learnedCheckin(__NONCE__,lc.url,lc.sel,lc.text,lc.preSteps&&lc.preSteps.length?JSON.stringify(lc.preSteps):'',JSON.stringify(lc.anc||{}),apiStr,lc.framePath&&lc.framePath.length?JSON.stringify(lc.framePath):'',alreadyStrong);}catch(e){}}"
            + "function attachRec(w){if(!w||w.__jzRecAtt)return;w.__jzRecAtt=1;try{w.addEventListener('click',function(e){recClick(w,e);},true);}catch(e){}try{var of=w.fetch;if(of)w.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'',m=(o&&o.method)||(i&&i.method)||'GET',rb=(o&&typeof o.body==='string')?o.body:'',ct='';try{if(o&&o.headers){if(typeof o.headers.get==='function')ct=o.headers.get('content-type')||'';else ct=o.headers['Content-Type']||o.headers['content-type']||'';}}catch(e){}return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){onBrowseNet(w,u,m,r.status,t,rb,ct);});}catch(e){}return r;});};}catch(e){}try{var xo=w.XMLHttpRequest.prototype.open,xs=w.XMLHttpRequest.prototype.send,xh=w.XMLHttpRequest.prototype.setRequestHeader;w.XMLHttpRequest.prototype.open=function(m,u){this.__lm=m;this.__lu=u;this.__lct='';return xo.apply(this,arguments);};w.XMLHttpRequest.prototype.setRequestHeader=function(k,v){if(String(k||'').toLowerCase()==='content-type')this.__lct=String(v||'');return xh.apply(this,arguments);};w.XMLHttpRequest.prototype.send=function(b){var rb=typeof b==='string'?b:'';this.addEventListener('load',function(){try{onBrowseNet(w,this.__lu,this.__lm,this.status,this.responseText||'',rb,this.__lct);}catch(e){}});return xs.apply(this,arguments);};}catch(e){}}"
            + "attachRec(window);"
            + "setTimeout(function(){try{if(!alreadySeen&&strongAlreadyPage(window.__jzCkText)){alreadySeen=1;RelayPickSink.alreadyStrongSeen(__NONCE__,location.href);}}catch(e){}},900);"
            + "try{var ifs=document.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow&&ifs[i].contentDocument)attachRec(ifs[i].contentWindow);}catch(e){}}}catch(e){}"
            + "})";

    private static final String PICK_ON_JS =
            "(function(__NONCE__,INIT){var D=document,NUMS=['①','②','③','④'];var steps=(INIT&&Array.isArray(INIT.steps))?INIT.steps.slice(0,4):[];var subMode=(INIT&&(INIT.subMode==='step'||INIT.subMode==='final'))?INIT.subMode:'final';var dockPos=(INIT&&INIT.dock==='top')?'top':'bottom';if(steps.length>=4)subMode='final';var lastPickTs=0,pendingFinal=null;"
            + "function rmBar(){try{var b=D.getElementById('__jz_pick_bar');if(b)b.remove();var b2=D.getElementById('__jz_pick_ban');if(b2)b2.remove();}catch(e){}}"
            + "function rmPickBox(){try{var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();}catch(e){}}"
            + "function frameOffsetOf(el){var ox=0,oy=0;try{var cur=(el&&el.ownerDocument&&el.ownerDocument.defaultView)||window;for(var dep=0;dep<6&&cur&&cur!==window;dep++){var fe=cur.frameElement;if(!fe)break;var fr=fe.getBoundingClientRect();ox+=(fr.left||0)+(fe.clientLeft||0);oy+=(fr.top||0)+(fe.clientTop||0);cur=cur.parent;}}catch(e){}return{x:ox,y:oy};}function showPickBox(el,color){try{rmPickBox();if(!el||el.nodeType!==1)return;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return;var fo=frameOffsetOf(el);var bx=D.createElement('div');bx.id='__jz_pick_box';bx.style.cssText='position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;left:'+(r.left+fo.x-3)+'px;top:'+(r.top+fo.y-3)+'px;width:'+(r.width+6)+'px;height:'+(r.height+6)+'px;border:3px solid '+(color||'#10b981')+';border-radius:10px;background:rgba(16,185,129,.16);box-shadow:0 0 0 4px rgba(16,185,129,.35);';(D.body||D.documentElement).appendChild(bx);}catch(e){}}"
            + "function syncPickBox(){try{if(pendingFinal&&pendingFinal.el)showPickBox(pendingFinal.el,'#10b981');}catch(e){}}"
            + "function clrPendingHighlight(){rmPickBox();try{if(pendingFinal&&pendingFinal.el){pendingFinal.el.style.outline='';pendingFinal.el.style.outlineOffset='';pendingFinal.el.style.boxShadow='';}}catch(e){}}"
            + "function escAttr(v){return String(v||'').replace(/\\\\/g,'\\\\\\\\').replace(/\"/g,'\\\\\"');}var DYN_ID=/^(el-id-|radix-|headlessui-|rc-|n-\\d|react-|ember|mui-|chakra-|downshift-|headless)|[0-9a-f]{8,}|\\d{4,}$/i;"
            + "function goodId(id){return !!(id&&/^[A-Za-z_][A-Za-z0-9_-]{0,60}$/.test(id)&&!DYN_ID.test(id));}"
            + "function buildSel(el){if(window.__jzBuildSel)return window.__jzBuildSel(el);if(!el||el.nodeType!==1)return '';var doc=el.ownerDocument||document;if(goodId(el.id)){try{if(doc.querySelectorAll('#'+el.id).length===1)return '#'+el.id;}catch(e){}}var tid=el.getAttribute&&el.getAttribute('data-testid');if(tid&&tid.length<=48&&!/[\\r\\n\"\\]]/.test(tid)){var s1='[data-testid=\"'+escAttr(tid)+'\"]';try{if(doc.querySelectorAll(s1).length===1)return s1;}catch(e){}}var al=el.getAttribute&&el.getAttribute('aria-label');if(al&&al.length>=1&&al.length<=36&&!/[\\r\\n\"\\]]/.test(al)){var s2=el.tagName.toLowerCase()+'[aria-label=\"'+escAttr(al)+'\"]';try{if(doc.querySelectorAll(s2).length===1)return s2;}catch(e){}}if(el.tagName==='A'){var hr=el.getAttribute&&el.getAttribute('href');if(hr&&hr.length>1&&hr.length<=80&&hr!=='#'&&hr.indexOf('javascript:')!==0&&!/[\\r\\n\"\\]]/.test(hr)){var s3='a[href=\"'+escAttr(hr)+'\"]';try{if(doc.querySelectorAll(s3).length===1)return s3;}catch(e){}}}var dcy=(el.getAttribute&&(el.getAttribute('data-cy')||el.getAttribute('data-action')||el.getAttribute('name')))||'';"
            + "if(dcy&&dcy.length>=2&&dcy.length<=48&&!/[\\r\\n\"\\]]/.test(dcy)){var attrN=el.getAttribute('data-cy')?'data-cy':(el.getAttribute('data-action')?'data-action':'name');var s4=el.tagName.toLowerCase()+'['+attrN+'=\"'+escAttr(dcy)+'\"]';try{if(doc.querySelectorAll(s4).length===1)return s4;}catch(e){}}if(typeof el.className==='string'&&el.className.trim()){var cls=el.className.trim().split(/\\s+/).filter(function(cn){return /^[a-zA-Z_][a-zA-Z0-9_-]{2,36}$/.test(cn)&&!/^(css-|sc-|jsx-|tw-|w-|h-|p[xytrbl]?-|m[xytrbl]?-|text-|bg-|border|flex|grid|gap-|items-|justify-|rounded|shadow|hover:|focus:|active:|dark:|sm:|md:|lg:|xl:|col-|row-|ant-btn$|el-button$|n-button$|btn$)/.test(cn)&&!/[0-9a-f]{6,}$/i.test(cn);}).slice(0,2);if(cls.length){var s5=el.tagName.toLowerCase()+'.'+cls.join('.');try{if(doc.querySelectorAll(s5).length===1)return s5;}catch(e){}}}var p=[],c=el;for(var d=0;d<10&&c&&c.nodeType===1;d++){var tag=c.tagName.toLowerCase();if(d>0&&goodId(c.id)){try{if(doc.querySelectorAll('#'+c.id).length===1){p.unshift('#'+c.id);break;}}catch(e){}}var ix=1,sib=c;while((sib=sib.previousElementSibling)){if(sib.tagName===c.tagName)ix++;}p.unshift(tag+':nth-of-type('+ix+')');var cand=p.join('>');"
            + "if(d>=2){try{if(doc.querySelectorAll(cand).length===1)return cand;}catch(e){}}c=c.parentElement;if(!c||c.tagName==='BODY'||c.tagName==='HTML')break;}return p.join('>');}"
            + "function round3(n){return Math.round(Math.max(0,Math.min(1,n||0))*1000)/1000;}"
            + "function deriveKw(t){t=String(t||'').replace(/\\s+/g,' ').trim();if(!t)return '';var stripped=t.replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[+\\-·•:：]/g,' ').replace(/\\s+/g,' ').trim();if(stripped.length>=2&&stripped.length<=20)return stripped;return t.slice(0,20);}"
            + "function extractAnchor(el){if(window.__jzExtractAnchor)return window.__jzExtractAnchor(el);var out={};if(!el||el.nodeType!==1)return out;var w=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var docH=Math.max(vh,(D.documentElement&&D.documentElement.scrollHeight)||vh);var b=el.getBoundingClientRect(),fo=frameOffsetOf(el),bl=b.left+fo.x,bt=b.top+fo.y;var fix=0,p=el;while(p&&p.nodeType===1){try{var ps=w.getComputedStyle(p).position;if(ps==='fixed'||ps==='sticky'){fix=1;break;}}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}out.pos={rx:round3((bl+b.width/2)/vw),ry:round3((bt+b.height/2)/vh),rw:round3(b.width/vw),rh:round3(b.height/vh),py:round3((bt+b.height/2+(window.scrollY||0))/docH),fix:fix};var own=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim();var kw=deriveKw(own);if(kw)out.kw=kw;var ctx='',cur=el.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var parts=[];"
            + "var hds=cur.querySelectorAll('h1,h2,h3,h4,h5,h6,label,[class*=title i],[class*=head i],[class*=label i]');for(var hi=0;hi<hds.length&&parts.length<3;hi++){if(hds[hi]===el||el.contains(hds[hi]))continue;var ht=String(hds[hi].innerText||hds[hi].textContent||'').replace(/\\s+/g,' ').trim();if(ht&&ht!==own&&ht.length<=36&&parts.indexOf(ht)<0)parts.push(ht);}if(!parts.length){var rawC=String(cur.innerText||cur.textContent||'').replace(/\\s+/g,' ').trim();if(own)rawC=rawC.split(own).join(' ').replace(/\\s+/g,' ').trim();if(rawC&&rawC.length>=2&&rawC.length<=120)parts.push(rawC.slice(0,70));}if(parts.length){ctx=parts.join(' ').replace(/\\s+/g,' ').trim().slice(0,70);break;}cur=cur.parentElement;}if(ctx)out.ctx=ctx;return out;}"
            + "function stepLabel(it){return (it&&(it.text||it.kw||it.ctx||it.sel))||'菜单项';}var __rgRect=null,__rgOpen=0;\n"
            + "function hideRegionPick(){__rgOpen=0;try{var o=D.getElementById('__jz_region_overlay');if(o)o.remove();var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();if(D.body)D.body.style.overflow='';}catch(e){}renderBar();}\n"
            + "function showRegionPick(){if(__rgOpen)return;__rgOpen=1;__rgRect=null;try{\nvar ov=D.createElement('div');ov.id='__jz_region_overlay';ov.style.cssText='position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483645;background:rgba(15,23,42,.18);touch-action:none;overscroll-behavior:none;';(D.body||D.documentElement).appendChild(ov);\nif(D.body)D.body.style.overflow='hidden';\nvar bar=D.getElementById('__jz_pick_bar');if(!bar){bar=D.createElement('div');bar.id='__jz_pick_bar';(D.body||D.documentElement).appendChild(bar);}\nbar.style.cssText='box-sizing:border-box;position:fixed;left:8px;right:8px;bottom:10px;z-index:2147483647;background:rgba(15,23,42,.96);color:#f8fafc;border-radius:14px;padding:10px;box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;';\nbar.innerHTML='';\nvar word=(INIT&&INIT.ckText)?String(INIT.ckText):'签到按钮';\nvar title=D.createElement('div');title.textContent='在页面上拖动手指，框选签到按钮所在区域';title.style.cssText='font-size:14px;font-weight:700;text-align:center;margin:0 0 8px 0;';bar.appendChild(title);\nvar row=D.createElement('div');row.style.cssText='display:flex;gap:6px;align-items:center;';bar.appendChild(row);\n"
            + "function mkRBtn(txt,bg,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='flex:1 1 0;height:40px;border-radius:9px;border:1px solid rgba(255,255,255,.22);background:'+bg+';color:#fff;font-size:13px;font-weight:700;';b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();fn();},false);row.appendChild(b);return b;}\nvar confirmBtn=mkRBtn('确认','#059669',function(){if(!__rgRect)return;var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);"
            + "function r3(n){return Math.round(Math.max(0,Math.min(1,n))*1000)/1000;}var reg={x:r3(__rgRect.left/vw),y:r3(__rgRect.top/vh),w:r3(__rgRect.width/vw),h:r3(__rgRect.height/vh),sy:Math.max(0,Math.round(window.scrollY||0))};if(reg.w<0.02||reg.h<0.015){title.textContent='区域太小，请重新圈选';return;}try{ov.style.display='none';var _bx0=D.getElementById('__jz_pick_box');if(_bx0)_bx0.style.display='none';var _cx=__rgRect.left+__rgRect.width/2,_cy=__rgRect.top+__rgRect.height/2;var _curD=D,_px=_cx,_py=_cy,_hit=null;for(var _dp=0;_dp<6&&_curD&&_curD.elementFromPoint;_dp++){_hit=_curD.elementFromPoint(_px,_py);if(!_hit)break;while(_hit&&_hit.shadowRoot&&_hit.shadowRoot.elementFromPoint){var _sh=_hit.shadowRoot.elementFromPoint(_px,_py);if(!_sh||_sh===_hit)break;_hit=_sh;}if(_hit&&_hit.tagName==='IFRAME'){try{var _cd=_hit.contentDocument;if(_cd&&_cd.elementFromPoint){var _fr=_hit.getBoundingClientRect();_px-=_fr.left+(_hit.clientLeft||0);_py-=_fr.top+(_hit.clientTop||0);_curD=_cd;continue;}}catch(eIf){}}break;}if(_hit&&_hit.ownerDocument){var _hd=_hit.ownerDocument,_hw=_hd.defaultView||window;if(_hd!==D){var _fo=frameOffsetOf(_hit),_fw=Math.max(1,_hw.innerWidth||vw),_fh=Math.max(1,_hw.innerHeight||vh);reg.fx=r3((__rgRect.left-_fo.x)/_fw);reg.fy=r3((__rgRect.top-_fo.y)/_fh);reg.fw=r3(__rgRect.width/_fw);reg.fh=r3(__rgRect.height/_fh);reg.fsy=Math.max(0,Math.round(_hw.scrollY||0));}var _sc=_hit;while(_sc&&_sc.nodeType===1&&_sc!==_hd.body&&_sc!==_hd.documentElement){if(_sc.scrollTop>0&&_sc.scrollHeight>_sc.clientHeight+8){reg.csy=Math.round(_sc.scrollTop);var _cs=buildSel(_sc);if(_cs&&_cs.length<=180)reg.csel=_cs;break;}_sc=_sc.parentElement;}}var _allDocs=[D];(function collectDocs(doc,dp){if(!doc||dp>4)return;try{var ifs=doc.querySelectorAll('iframe');for(var ii=0;ii<ifs.length;ii++){try{if(ifs[ii].contentDocument){_allDocs.push(ifs[ii].contentDocument);collectDocs(ifs[ii].contentDocument,dp+1);}}catch(e2){}}}catch(e1){}})(D,0);var _bestB=null,_bestA=1e12;for(var di=0;di<_allDocs.length;di++){var _cands=[];collectInteractive(_allDocs[di],_cands);for(var ci=0;ci<_cands.length;ci++){var _ce=_cands[ci];if(!isBoxVis(_ce))continue;var _cr=_ce.getBoundingClientRect(),_cfo=frameOffsetOf(_ce),_ccx=_cr.left+_cfo.x+_cr.width/2,_ccy=_cr.top+_cfo.y+_cr.height/2;if(_cr.width<8||_cr.height<8)continue;if(_ccx>=__rgRect.left-8&&_ccx<=__rgRect.left+__rgRect.width+8&&_ccy>=__rgRect.top-8&&_ccy<=__rgRect.top+__rgRect.height+8){var _ca=_cr.width*_cr.height;if(_ca<_bestA){_bestA=_ca;_bestB=_ce;}}}}if(!_bestB&&_hit&&_hit.closest){var _cl=_hit.closest('button,a,[role=button],input[type=button],input[type=submit]');if(_cl&&isBoxVis(_cl))_bestB=_cl;}if(_bestB){var _bs=buildSel(_bestB);if(_bs&&_bs.length<=200)reg.bsel=_bs;var _bt=String(_bestB.innerText||_bestB.textContent||_bestB.value||_bestB.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim();var _bk=deriveKw(_bt);if(_bk&&_bk.length>=2)reg.bkw=_bk.slice(0,32);}ov.style.display='';if(_bx0)_bx0.style.display='';}catch(eCap){ov.style.display='';}try{var _pt0=pickScanPts();if(_pt0!=null)RelayPickSink.reportPagePoints(__NONCE__,_pt0);}catch(eP0){}hideRegionPick();offAll(true);renderBar('✓ 已保存圈选区域'+(reg.bkw?('（锁定『'+reg.bkw+'』）'):''));try{RelayPickSink.pickedRegion(__NONCE__,location.href,JSON.stringify(reg));}catch(e){renderBar('回调异常：'+e);}});\nconfirmBtn.style.opacity='.45';\nmkRBtn('重圈','rgba(100,116,139,.85)',function(){__rgRect=null;var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();confirmBtn.style.opacity='.45';title.textContent='在页面上拖动手指，框选签到按钮所在区域';});\nmkRBtn('清除','rgba(220,38,38,.85)',function(){hideRegionPick();offAll(true);renderBar('✓ 已清除圈选区域');try{RelayPickSink.pickedRegion(__NONCE__,location.href,'');}catch(e){renderBar('回调异常：'+e);}});\nmkRBtn('取消','rgba(71,85,105,.9)',function(){hideRegionPick();});\nvar sx=0,sy=0,dragging=0;\n"
            + "function drawBox(x,y){var left=Math.min(sx,x),top=Math.min(sy,y),w=Math.abs(x-sx),h=Math.abs(y-sy);__rgRect={left:left,top:top,width:w,height:h};var bx=D.getElementById('__jz_pick_box');if(!bx){bx=D.createElement('div');bx.id='__jz_pick_box';(D.body||D.documentElement).appendChild(bx);}bx.style.cssText='position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;left:'+left+'px;top:'+top+'px;width:'+w+'px;height:'+h+'px;border:3px solid #10b981;border-radius:10px;background:rgba(16,185,129,.16);box-shadow:0 0 0 4px rgba(16,185,129,.35);';confirmBtn.style.opacity=(w>=24&&h>=24)?'1':'.45';if(w<24||h<24)__rgRect=null;}\n"
            + "function ptOf(ev){var t=(ev.touches&&ev.touches[0])||(ev.changedTouches&&ev.changedTouches[0])||ev;return{x:t.clientX,y:t.clientY};}\n"
            + "function onDown(ev){ev.preventDefault();ev.stopPropagation();var p=ptOf(ev);sx=p.x;sy=p.y;dragging=1;drawBox(p.x,p.y);}\n"
            + "function onMove(ev){if(!dragging)return;ev.preventDefault();ev.stopPropagation();var p=ptOf(ev);drawBox(p.x,p.y);}\n"
            + "function onUp(ev){if(!dragging)return;ev.preventDefault();ev.stopPropagation();dragging=0;var p=ptOf(ev);drawBox(p.x,p.y);if(__rgRect)title.textContent='已圈选，点确认保存';}\nov.addEventListener('touchstart',onDown,{passive:false});ov.addEventListener('touchmove',onMove,{passive:false});ov.addEventListener('touchend',onUp,{passive:false});\nov.addEventListener('mousedown',onDown,false);ov.addEventListener('mousemove',onMove,false);ov.addEventListener('mouseup',onUp,false);\n}catch(e){__rgOpen=0;renderBar();}}\n"
            + "function renderBar(doneMsg){try{var bar=D.getElementById('__jz_pick_bar');if(!bar){bar=D.createElement('div');bar.id='__jz_pick_bar';(D.body||D.documentElement).appendChild(bar);}var posCss=dockPos==='top'?'top:8px;bottom:auto;':'bottom:10px;top:auto;';bar.style.cssText='box-sizing:border-box;position:fixed;left:8px;right:8px;'+posCss+'z-index:2147483647;margin:0;width:auto;max-width:none;background:rgba(15,23,42,.96);color:#f8fafc;border-radius:14px;padding:8px 10px;box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;border:1px solid rgba(148,163,184,.3);backdrop-filter:blur(8px);text-align:left;line-height:1.35;';if(doneMsg){bar.style.background='#059669';bar.innerHTML='<div style=\"box-sizing:border-box;margin:0;padding:2px 0;font-size:13px;font-weight:700;text-align:center;color:#fff;\">'+doneMsg.replace(/</g,'&lt;')+'</div>';return;}bar.innerHTML='';var head=D.createElement('div');head.style.cssText='box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 6px 0;padding:0;';var info=D.createElement('div');info.style.cssText='box-sizing:border-box;flex:1 1 auto;min-width:0;margin:0;padding:0;"
            + "font-size:11.5px;line-height:1.35;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';var dkBtn=D.createElement('button');dkBtn.type='button';dkBtn.textContent=dockPos==='top'?'↓置底':'↑置顶';dkBtn.style.cssText='box-sizing:border-box;flex:0 0 auto;margin:0;width:auto;min-width:0;height:24px;padding:0 7px;border-radius:7px;font-size:11px;font-weight:700;color:#cbd5e1;background:rgba(148,163,184,.2);border:1px solid rgba(148,163,184,.3);white-space:nowrap;cursor:pointer;';dkBtn.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();dockPos=(dockPos==='top'?'bottom':'top');try{RelayPickSink.setDock(__NONCE__,dockPos);}catch(e){}renderBar();},false);if(pendingFinal){var pf=pendingFinal,pp=pf.anc&&pf.anc.pos;var posTag=pp?('位置('+Math.round(pp.rx*100)+'%,'+Math.round(pp.ry*100)+'%)'):'';var ctxTag=(pf.anc&&pf.anc.ctx)?(' · 邻近「'+pf.anc.ctx.slice(0,8)+'」'):'';info.textContent='已定位：'+(pf.txt?('「'+pf.txt.slice(0,10)+'」'):'图标钮')+(posTag?(' · '+posTag):'')+ctxTag;head.appendChild(info);head.appendChild(dkBtn);bar.appendChild(head);var kwIn=D.createElement('input');kwIn.id='__jz_kw_in';kwIn.type='text';kwIn.maxLength=48;"
            + "kwIn.value=(pf.anc&&pf.anc.kw)||pf.txt||'';kwIn.placeholder='微调关键词（多词用 / 分隔，留空则用位置+锚点）';kwIn.style.cssText='box-sizing:border-box;display:block;width:100%;height:32px;margin:0 0 6px 0;padding:0 10px;border-radius:8px;border:1px solid rgba(148,163,184,.45);background:rgba(30,41,59,.95);color:#f8fafc;font-size:12px;outline:none;';bar.appendChild(kwIn);var cfRow=D.createElement('div');cfRow.style.cssText='box-sizing:border-box;display:flex;gap:6px;align-items:center;margin:0;padding:0;';"
            + "function mkCfBtn(txt,bg,grow,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='box-sizing:border-box;flex:'+(grow?'1.3 1 0':'0.8 1 0')+';margin:0;width:auto;min-width:0;height:34px;padding:0 8px;border-radius:9px;font-size:12px;font-weight:700;color:#fff;white-space:nowrap;cursor:pointer;border:1px solid rgba(255,255,255,.22);background:'+bg+';';b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();fn();},false);return b;}cfRow.appendChild(mkCfBtn('重选','rgba(100,116,139,.7)',false,function(){clrPendingHighlight();pendingFinal=null;renderBar();}));cfRow.appendChild(mkCfBtn('✓ 确认保存'+(pf.outSteps.length?('（含'+pf.outSteps.length+'步）'):''),'#059669',true,function(){var kwVal=(kwIn.value||'').trim().slice(0,48);var ancOut=Object.assign({},pf.anc||{});if(kwVal)ancOut.kw=kwVal;else delete ancOut.kw;var saveTxt=(kwVal&&!/[\\/|]/.test(kwVal))?kwVal:pf.txt;pendingFinal=null;offAll(true);renderBar('✓ 已保存：'+(kwVal||saveTxt||pf.sel||'签到按钮')+(pf.outSteps.length?'（含 '+pf.outSteps.length+' 步）':''));try{var _ptF=pickScanPts();if(_ptF!=null)RelayPickSink.reportPagePoints(__NONCE__,_ptF);}catch(ePF){}try{RelayPickSink.pickedFull(__NONCE__,pf.hitUrl,pf.sel,saveTxt,pf.outSteps.length?JSON.stringify(pf.outSteps):'',JSON.stringify(ancOut));}catch(err){renderBar('回调异常：'+err);"
            + "}}));bar.appendChild(cfRow);return;}var trail='';for(var i=0;i<steps.length;i++){trail+=(i?' → ':'')+NUMS[i]+stepLabel(steps[i]).slice(0,8);}var nextN=steps.length+1;var topTxt=trail?('路径：'+trail+(subMode==='step'&&steps.length<4?(' · 点第'+nextN+'步菜单'):' · 点最终签到钮')):(subMode==='step'?'请点网页上「第 1 步」菜单/汉堡图标（自动展开）':'直接点签到钮；多级菜单先点「+第1步」');info.textContent=topTxt;head.appendChild(info);head.appendChild(dkBtn);bar.appendChild(head);var row=D.createElement('div');row.style.cssText='box-sizing:border-box;display:flex;gap:5px;align-items:center;flex-wrap:nowrap;margin:0;padding:0;';"
            + "function mkBtn(txt,bg,active,dis,grow,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.disabled=!!dis;b.style.cssText='box-sizing:border-box;flex:'+(grow?'1 1 0':'0 0 auto')+';margin:0;width:auto;min-width:0;height:34px;padding:0 '+(grow?'6':'8')+'px;border-radius:9px;font-size:12px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border:'+(active?'2px solid #fff':'1px solid rgba(255,255,255,.22)')+';background:'+bg+';opacity:'+(dis?'.45':'1')+';';b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();if(!dis)fn();},false);return b;}var stepBtnTxt=steps.length>=4?'已满4步':'+第'+nextN+'步';row.appendChild(mkBtn(stepBtnTxt,subMode==='step'?'#0071e3':'rgba(0,113,227,.45)',subMode==='step',steps.length>=4,true,function(){subMode='step';try{RelayPickSink.setSubMode(__NONCE__,'step');}catch(e){}renderBar();}));row.appendChild(mkBtn('✓选签到钮',subMode==='final'?'#059669':'rgba(5,150,105,.45)',subMode==='final',false,true,function(){subMode='final';try{RelayPickSink.setSubMode(__NONCE__,'final');}catch(e){}renderBar();}));"
            + "row.appendChild(mkBtn('圈选区域','rgba(124,58,237,.85)',false,false,true,function(){showRegionPick();}));if(steps.length>0){row.appendChild(mkBtn('撤销','rgba(100,116,139,.65)',false,false,false,function(){steps.pop();try{RelayPickSink.undoStep(__NONCE__);}catch(e){}renderBar();}));row.appendChild(mkBtn('清空','rgba(220,38,38,.7)',false,false,false,function(){steps=[];try{RelayPickSink.clearSteps(__NONCE__);}catch(e){}renderBar();}));}bar.appendChild(row);}catch(e){}}"
            + "function pickScanPts(){try{var raw=String((D.body&&D.body.innerText)||'');var ls=raw.split(/[\\r\\n]+/).map(function(x){return x.replace(/\\s+/g,' ').trim();}).filter(Boolean);var POS=/^(?:当前积分|可用积分|剩余积分|我的积分|积分余额|积分账户|current\\s*points?|available\\s*points?)/i;var NEG=/累计|已用|已消耗|流水|变动|明细|规则|说明|总计|抽奖|兑换/i;for(var i=0;i<ls.length&&i<260;i++){if(ls[i].length>64||NEG.test(ls[i])||!POS.test(ls[i]))continue;var m1=ls[i].match(/(?:当前积分|可用积分|剩余积分|我的积分|积分余额)[^\\d]{0,12}(\\d[\\d,]*(?:\\.\\d{1,4})?)/i);if(m1)return parseFloat(m1[1].replace(/,/g,''));for(var j=1;j<=3&&i+j<ls.length;j++){if(/^\\d[\\d,]*(?:\\.\\d{1,4})?(?:\\s*积分)?$/.test(ls[i+j]))return parseFloat(ls[i+j].replace(/[^0-9.]/g,''));}}}catch(e){}return null;}function inBar(t){var n=(t&&t.nodeType===1)?t:(t&&t.parentElement?t.parentElement:null);return !!(n&&(n.id==='__jz_pick_bar'||n.id==='__jz_region_overlay'||(n.closest&&(n.closest('#__jz_pick_bar')||n.closest('#__jz_region_overlay')))));}"
            + "function collectInteractive(root,out){if(!root)return;try{var nl=root.querySelectorAll('button,a,[role=button],[role=menuitem],[role=tab],summary,.ant-btn,.el-button,.n-button,.semi-button,.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,input[type=button],input[type=submit]');for(var i=0;i<nl.length;i++)out.push(nl[i]);var all=root.querySelectorAll('*');for(var j=0;j<all.length;j++)if(all[j].shadowRoot)collectInteractive(all[j].shadowRoot,out);}catch(e){}}"
            + "function isBoxVis(e){if(!e||e.nodeType!==1||inBar(e))return 0;var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var p=e;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return 0;try{var s=w.getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return 0;}catch(ex){}if(p.tagName==='BODY')break;p=p.parentElement;}return 1;}"
            + "function findHitBtn(d,x,y,raw){var btn=null,bestArea=1e12;try{var cands=[];collectInteractive(d,cands);for(var i=0;i<cands.length;i++){var c=cands[i];if(!isBoxVis(c))continue;var r=c.getBoundingClientRect();if(r.width>6&&r.height>6&&x>=r.left-8&&x<=r.right+8&&y>=r.top-8&&y<=r.bottom+8){var area=r.width*r.height;if(area<bestArea){bestArea=area;btn=c;}}}}catch(e){}if(btn)return btn;try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800),maxA=vw*vh*0.15;var pBest=null,pArea=1e12;var roots=[d];var allN=d.querySelectorAll('*');for(var ri=0;ri<allN.length;ri++)if(allN[ri].shadowRoot)roots.push(allN[ri].shadowRoot);for(var rj=0;rj<roots.length;rj++){var pels=roots[rj].querySelectorAll('div,span,li,p,label');for(var pi=0;pi<pels.length;pi++){var pe=pels[pi];if(!isBoxVis(pe)||pe.children.length>3)continue;var pr=pe.getBoundingClientRect();if(pr.width<16||pr.height<16||pr.width*pr.height>maxA)continue;if(x<pr.left-6||x>pr.right+6||y<pr.top-6||y>pr.bottom+6)continue;var pt=String(pe.innerText||pe.textContent||'').replace(/\\s+/g,' ').trim();if(!pt||pt.length>28)continue;var pcs=null;"
            + "try{pcs=((pe.ownerDocument&&pe.ownerDocument.defaultView)||window).getComputedStyle(pe);}catch(eCs){}var pcl=String((typeof pe.className==='string'?pe.className:'')||'');if((pcs&&(pcs.pointerEvents==='none'||pcs.cursor==='pointer'||pcs.cursor==='not-allowed'))||/btn|button|disabled|check|sign|claim|pill|badge/i.test(pcl)){var pa=pr.width*pr.height;if(pa<pArea){pArea=pa;pBest=pe;}}}}if(pBest)return pBest;}catch(eP){}var el=(raw&&raw.nodeType===1)?raw:(raw&&raw.parentElement?raw.parentElement:null);try{var fp=d.elementFromPoint(x,y);if(fp&&fp.nodeType===1&&!inBar(fp))el=fp;while(el&&el.shadowRoot&&el.shadowRoot.elementFromPoint){var sr=el.shadowRoot.elementFromPoint(x,y);if(!sr||sr===el)break;el=sr;}}catch(e){}btn=(el&&el.closest)?el.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,.ant-btn,.el-button,.n-button,.semi-button,.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,input[type=button],input[type=submit]'):null;if(!btn&&el&&el.closest)btn=el.closest('li,div,span')||el;return btn||el;}"
            + "function offAll(keepBar){window.__ckPickOn=false;rmPickBox();try{var __ro=D.getElementById('__jz_region_overlay');if(__ro)__ro.remove();if(D.body)D.body.style.overflow='';}catch(e){}if(!keepBar)rmBar();var ws=[window];(function collectWs(doc,dp){if(!doc||dp>4)return;try{var ifs=doc.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow){ws.push(ifs[i].contentWindow);if(ifs[i].contentDocument)collectWs(ifs[i].contentDocument,dp+1);}}catch(e){}}}catch(e){}})(D,0);for(var j=0;j<ws.length;j++){try{var w=ws[j];w.__ckPickOn=false;if(w.__ckTs)w.removeEventListener('touchstart',w.__ckTs,true);if(w.__ckTe)w.removeEventListener('touchend',w.__ckTe,true);if(w.__ckCk)w.removeEventListener('click',w.__ckCk,true);if(w.__ckScr){w.removeEventListener('scroll',w.__ckScr,true);w.removeEventListener('resize',w.__ckScr,false);w.__ckScr=null;}}catch(e){}}}window.__ckPickOff=offAll;"
            + "function triggerRealClick(el){window.__ckBypass=1;try{var vw=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var cx=0,cy=0;try{var b=el.getBoundingClientRect();cx=b.left+b.width/2;cy=b.top+b.height/2;}catch(e0){}if(typeof vw.PointerEvent==='function'){el.dispatchEvent(new vw.PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1,isPrimary:true,pointerType:'touch'}));}el.dispatchEvent(new vw.MouseEvent('mousedown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1}));if(typeof vw.PointerEvent==='function'){el.dispatchEvent(new vw.PointerEvent('pointerup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0,isPrimary:true,pointerType:'touch'}));}el.dispatchEvent(new vw.MouseEvent('mouseup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0}));if(typeof el.click==='function')el.click();else el.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0}));}catch(e){}setTimeout(function(){window.__ckBypass=0;},180);}"
            + "function pickElem(w,el){var now=Date.now();if(now-lastPickTs<320)return;lastPickTs=now;if(!el||el.nodeType!==1||inBar(el))return;if(el.tagName==='IFRAME'){var src=String(el.src||el.getAttribute('src')||'').trim();if(src.indexOf('http://')===0||src.indexOf('https://')===0){offAll(false);try{RelayPickSink.openFrame(__NONCE__,src);}catch(e){}return;}}var txt=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim().slice(0,40);var sel=buildSel(el);var anc=extractAnchor(el);var hitUrl=location.href;if(subMode==='step'&&steps.length<4){clrPendingHighlight();pendingFinal=null;steps.push({sel:sel,text:txt,ctx:anc.ctx||'',pos:anc.pos||null});if(steps.length>=4){subMode='final';try{RelayPickSink.setSubMode(__NONCE__,'final');}catch(e){}}try{el.style.outline='3px solid #6366f1';el.style.outlineOffset='2px';setTimeout(function(){try{el.style.outline='';el.style.outlineOffset='';}catch(e){}},900);}catch(e){}try{RelayPickSink.addStepEx(__NONCE__,hitUrl,sel,txt,JSON.stringify(anc));}catch(e){}renderBar();setTimeout(function(){triggerRealClick(el);},70);return;}var outSteps=steps.slice();"
            + "if(!outSteps.length&&Array.isArray(window.__jzStepRec)&&window.__jzStepRec.length){var nowT=Date.now();for(var ri=0;ri<window.__jzStepRec.length&&outSteps.length<4;ri++){var sr=window.__jzStepRec[ri];if(!sr||sr.url!==location.href)continue;if(nowT-(sr.ts||0)>120000)continue;if(sr.sel&&sr.sel===sel)continue;outSteps.push({sel:sr.sel||'',text:sr.text||'',ctx:sr.ctx||'',pos:sr.pos||null});}}clrPendingHighlight();try{el.style.outline='3px solid #10b981';el.style.outlineOffset='2px';el.style.boxShadow='0 0 0 5px rgba(16,185,129,.35)';}catch(e){}showPickBox(el,'#10b981');pendingFinal={hitUrl:hitUrl,sel:sel,txt:txt,anc:anc,outSteps:outSteps,el:el};renderBar();}"
            + "function attach(w){if(!w||!w.document)return;var d=w.document;try{if(w.__ckTs)w.removeEventListener('touchstart',w.__ckTs,true);if(w.__ckTe)w.removeEventListener('touchend',w.__ckTe,true);if(w.__ckCk)w.removeEventListener('click',w.__ckCk,true);}catch(e){}var sx=0,sy=0,st=0;w.__ckPickOn=true;w.__ckTs=function(e){if(!window.__ckPickOn||window.__ckBypass||__rgOpen||inBar(e.target)||!e.touches||e.touches.length!==1)return;sx=e.touches[0].clientX;sy=e.touches[0].clientY;st=Date.now();};w.__ckTe=function(e){if(!window.__ckPickOn||window.__ckBypass||__rgOpen||inBar(e.target)||!e.changedTouches||!e.changedTouches.length)return;var t=e.changedTouches[0];if(Math.abs(t.clientX-sx)>24||Math.abs(t.clientY-sy)>24||Date.now()-st>1200)return;e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();var hit=findHitBtn(d,t.clientX,t.clientY,e.target);pickElem(w,hit);};w.__ckCk=function(e){if(!window.__ckPickOn||window.__ckBypass||__rgOpen||inBar(e.target))return;e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();var hit=findHitBtn(d,e.clientX,e.clientY,e.target);pickElem(w,hit);};if(!w.__ckScr){w.__ckScr=function(){syncPickBox();};"
            + "w.addEventListener('scroll',w.__ckScr,true);w.addEventListener('resize',w.__ckScr,false);}w.addEventListener('touchstart',w.__ckTs,true);w.addEventListener('touchend',w.__ckTe,true);w.addEventListener('click',w.__ckCk,true);}window.__ckPickOn=true;window.__ckBypass=0;function attachTree(w,dp){if(!w||dp>4)return;attach(w);try{var ifs=w.document&&w.document.querySelectorAll?w.document.querySelectorAll('iframe'):[];for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow&&ifs[i].contentDocument)attachTree(ifs[i].contentWindow,dp+1);}catch(e){}}}catch(e){}}attachTree(window,0);renderBar();})";

    private static final String PICK_OFF_JS =
            "(function(){try{if(window.__ckPickOff)window.__ckPickOff(false);else{window.__ckPickOn=false;var b=document.getElementById('__jz_pick_bar');if(b)b.remove();var b2=document.getElementById('__jz_pick_ban');if(b2)b2.remove();var bx=document.getElementById('__jz_pick_box');if(bx)bx.remove();}}catch(e){}})()";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 33) {
            backInvokedCallback = Api33BackHelper.register(this, new Runnable() {
                @Override public void run() { handleBackNavigation(); }
            });
        }
        MainActivity.applyHighRefreshRate(this);
        MirrorNativeKit.installCrashHandler(this);
        try { String lm = MirrorNativeKit.getLockMode(this); if ("launch".equals(lm) || "sensitive".equals(lm)) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE); } catch (Exception ignored) {}

        Intent in = getIntent();
        final String url = in.getStringExtra(EXTRA_URL);
        mode = in.getStringExtra(EXTRA_MODE);
        if (mode == null) mode = "login";
        LoginActivity previous = activeInstance;
        activeInstance = this;
        if (previous != null && previous != this && !previous.finished
                && !previous.isFinishing() && !previous.isDestroyed()) {
            try { previous.cancelAndFinish(); } catch (Exception ignoredPrev) {}
        }
        sessionNonce = genSessionNonce();
        hintJson = in.getStringExtra(EXTRA_HINT);
        acctKey = in.getStringExtra(EXTRA_ACCT_KEY);
        String title = in.getStringExtra(EXTRA_TITLE);
        if (url == null || !MirrorNativeKit.isHttpOrHttpsUrl(url)) {
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "login-web", String.valueOf(url), 0, "拒绝打开非法协议地址", false);
            finish(); return;
        }
        startHost = MirrorNativeKit.hostOfUrl(url);
        startOrigin = MirrorNativeKit.originOfUrl(url);
        desktopUaMode = MirrorNativeKit.isDesktopUaForOrigin(this, startOrigin);
        startWasLogin = isLoginFlowPath(url);

        int extraDark = in.getIntExtra(EXTRA_DARK, -1);
        boolean night;
        if (extraDark >= 0) {
            night = extraDark == 1;
        } else {
            String prefTheme = MirrorNativeKit.getThemeMode(this);
            if ("dark".equals(prefTheme)) night = true;
            else if ("light".equals(prefTheme)) night = false;
            else night = (getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                    == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        }
        activityStartedAt = System.currentTimeMillis();
        int barBg = night ? 0xFF080A0F : 0xFFF5F5F7;
        int barTx = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
        int accent = night ? 0xFF0A84FF : 0xFF0071E3;
        int hairColor = night ? 0x24FFFFFF : 0x18000000;
        uiNight = night;
        uiBarBg = barBg;
        uiBarTx = barTx;
        uiHairColor = hairColor;
        uiAccentColor = accent;
        initialLoginUrl = url;
        getWindow().setBackgroundDrawable(new ColorDrawable(barBg));
        getWindow().setStatusBarColor(barBg);
        getWindow().setNavigationBarColor(barBg);
        if (Build.VERSION.SDK_INT >= 23) {
            View decor = getWindow().getDecorView();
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
        }

        /* --- top bar: close | title | done --- */
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(barBg);
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(barBg);
        float den = getResources().getDisplayMetrics().density;
        int pad = Math.round(12 * den);
        int pillH = Math.round(34 * den);
        int iconSz = Math.round(36 * den);
        int pillGap = Math.round(8 * den);
        bar.setPadding(pad, 0, pad, 0);

        Button closeBtn = new Button(this);
        closeBtn.setText("✕");
        closeBtn.setContentDescription("关闭");
        styleIconPillBtn(closeBtn, den, night);
        closeBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { cancelAndFinish(); }
        });

        TextView titleView = new TextView(this);
        titleView.setText(title == null ? "" : title);
        titleView.setTextSize(15);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setSingleLine(true);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        titleView.setTextColor(barTx);
        titleView.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.MATCH_PARENT, 1f);
        tp.rightMargin = Math.round(8 * den);
        titleView.setLayoutParams(tp);

        Button doneBtn = new Button(this);
        doneBtn.setText(("login".equals(mode) || "keys".equals(mode)) ? "完成" : "返回");
        stylePrimaryPillBtn(doneBtn, den, night);
        doneBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { captureAndFinish(); }
        });

        Button ckBtn = null;
        boolean isBrowse = "browse".equals(mode);
        if (isBrowse) {
            ckBtn = new Button(this);
            ckBtn.setText("设为签到页");
            styleSecondaryPillBtn(ckBtn, den, night, true);
            ckBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (finished) return;
                    final String cur = webView != null ? webView.getUrl() : null;
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(cur)) {
                        showToast("当前页面尚未加载完成", Toast.LENGTH_SHORT);
                        return;
                    }
                    if (!markedSteps.isEmpty()) {
                        finished = true;
                        saveAcctCookiesAsync();
                        Intent data = new Intent();
                        String effUrl = (markedStartUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(markedStartUrl)) ? markedStartUrl : cur;
                        data.putExtra(RESULT_CK_URL, effUrl);
                        JSONArray arr = new JSONArray();
                        for (int i = 0; i < markedSteps.size() && arr.length() < 4; i++) arr.put(markedSteps.get(i));
                        if (arr.length() > 0) data.putExtra(RESULT_CK_STEPS, arr.toString());
                        setResult(RESULT_OK, data);
                        finish();
                        return;
                    }
                    final boolean[] sent = new boolean[]{false};
                    final Runnable fb = new Runnable() {
                        @Override public void run() {
                            if (sent[0] || finished) return;
                            sent[0] = true;
                            finished = true;
                            saveAcctCookiesAsync();
                            Intent data = new Intent();
                            data.putExtra(RESULT_CK_URL, cur);
                            setResult(RESULT_OK, data);
                            finish();
                        }
                    };
                    handler.postDelayed(fb, 350);
                    String recJs = "(function(){try{var a=Array.isArray(window.__jzStepRec)?window.__jzStepRec:[];var now=Date.now(),out=[];for(var i=0;i<a.length&&out.length<4;i++){var it=a[i];if(it&&it.url===location.href&&now-(it.ts||0)<=120000&&(it.sel||it.text||it.pos))out.push({sel:it.sel||'',text:it.text||'',ctx:it.ctx||'',pos:it.pos||null});}return JSON.stringify(out);}catch(e){return '[]';}})()";
                    try {
                        webView.evaluateJavascript(recJs, new ValueCallback<String>() {
                            @Override public void onReceiveValue(String value) {
                                if (sent[0] || finished) return;
                                sent[0] = true;
                                handler.removeCallbacks(fb);
                                finished = true;
                                saveAcctCookiesAsync();
                                Intent data = new Intent();
                                data.putExtra(RESULT_CK_URL, cur);
                                try {
                                    if (value != null && value.length() > 2 && !"null".equals(value)) {
                                        String dec = value;
                                        if (dec.startsWith("\"") && dec.endsWith("\"")) {
                                            dec = new JSONObject("{\"v\":" + dec + "}").optString("v", "[]");
                                        }
                                        JSONArray arr = new JSONArray(dec);
                                        if (arr.length() > 0) data.putExtra(RESULT_CK_STEPS, arr.toString());
                                    }
                                } catch (Exception ignored) {}
                                setResult(RESULT_OK, data);
                                finish();
                            }
                        });
                    } catch (Exception e) {
                        fb.run();
                    }
                }
            });
        }

        boolean autoPickInit = false;
        if (isBrowse && hintJson != null && hintJson.length() > 2) {
            try {
                autoPickInit = new JSONObject(hintJson).optBoolean("autoPick", false);
            } catch (Exception ignored) {}
        }
        if (autoPickInit) {
            pickingBtn = true;
        }

        int barH = Math.round(52 * den);
        LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(iconSz, iconSz);
        closeLp.rightMargin = Math.round(10 * den);
        bar.addView(closeBtn, closeLp);
        bar.addView(titleView);
        HorizontalScrollView actScroll = new HorizontalScrollView(this);
        actScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout actBar = new LinearLayout(this);
        actBar.setOrientation(LinearLayout.HORIZONTAL);
        actBar.setGravity(Gravity.CENTER_VERTICAL);
        if (isBrowse) {
            final Button pickBtn = new Button(this);
            pickBtn.setText(pickingBtn ? "退出选" : "选按钮");
            styleSecondaryPillBtn(pickBtn, den, night, true);
            pickBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    pickingBtn = !pickingBtn;
                    pickBtn.setText(pickingBtn ? "退出选" : "选按钮");
                    if (webView == null) return;
                    if (pickingBtn) {
                        webView.evaluateJavascript(PICK_ON_JS + "(" + JSONObject.quote(sessionNonce) + "," + buildPickInitJson() + ")", null);
                    } else {
                        markedSteps.clear();
                        markedStartUrl = null;
                        pickSubMode = "final";
                        webView.evaluateJavascript(PICK_OFF_JS, null);
                    }
                }
            });
            LinearLayout.LayoutParams pickLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            pickLp.rightMargin = pillGap;
            actBar.addView(pickBtn, pickLp);
        }
        if (ckBtn != null) {
            LinearLayout.LayoutParams ckLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            ckLp.rightMargin = pillGap;
            actBar.addView(ckBtn, ckLp);
        }
        if ("keys".equals(mode)) {
            Button setKeyPageBtn = new Button(this);
            setKeyPageBtn.setText("设为密钥页");
            styleSecondaryPillBtn(setKeyPageBtn, den, night, true);
            setKeyPageBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (finished) return;
                    String cur = webView != null ? webView.getUrl() : null;
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(cur)) {
                        showToast("当前页面尚未加载完成", Toast.LENGTH_SHORT);
                        return;
                    }
                    savedKeyPageUrl = cur;
                    showToast("✓ 已记录为本站密钥页", Toast.LENGTH_SHORT);
                }
            });
            Button extractKeyBtn = new Button(this);
            extractKeyBtn.setText("提取密钥");
            styleSecondaryPillBtn(extractKeyBtn, den, night, true);
            extractKeyBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    if (finished || webView == null) return;
                    try {
                        webView.evaluateJavascript(KEYS_EXTRACT_JS + "(" + JSONObject.quote(sessionNonce) + ")", null);
                    } catch (Exception e) {
                        harvestClipboardKeyIfFresh();
                        if (!capturedKeys.isEmpty()) {
                            captureKeysStorageAndFinish(RESULT_OK);
                        } else {
                            showToast("提取失败，请手动点复制后重试", Toast.LENGTH_SHORT);
                        }
                    }
                }
            });
            LinearLayout.LayoutParams skLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            skLp.rightMargin = pillGap;
            actBar.addView(setKeyPageBtn, skLp);
            LinearLayout.LayoutParams ekLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            ekLp.rightMargin = pillGap;
            actBar.addView(extractKeyBtn, ekLp);
        }
        if ("login".equals(mode)) {
            backOriginBtn = new Button(this);
            backOriginBtn.setText("回原站");
            styleSecondaryPillBtn(backOriginBtn, den, night, true);
            backOriginBtn.setVisibility(View.GONE);
            backOriginBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { returnToStationLogin(false); } });
            LinearLayout.LayoutParams boLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            boLp.rightMargin = pillGap;
            actBar.addView(backOriginBtn, boLp);
            Button toolsBtn = new Button(this);
            toolsBtn.setText("工具");
            styleSecondaryPillBtn(toolsBtn, den, night, false);
            toolsBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { showLoginToolsMenu(); } });
            LinearLayout.LayoutParams tlLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH);
            tlLp.rightMargin = pillGap;
            actBar.addView(toolsBtn, tlLp);
        }
        actBar.addView(doneBtn, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, pillH));
        actScroll.addView(actBar, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, barH));
        bar.addView(actScroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, barH));
        root.addView(bar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, barH));
        View divider = new View(this); divider.setBackgroundColor(hairColor);
        root.addView(divider, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, (int) (den * 0.75f))));
        if ("login".equals(mode)) buildOAuthHelpBar(root, den, night);

        /* --- web view --- */
        webView = new WebView(this);
        activeCookieManager = attachAccountWebViewProfile(webView, acctKey);
        webView.setBackgroundColor(barBg);
        WebSettings s = webView.getSettings();
        configureWebSettingsCommon(s);
        CookieManager cm = getActiveCookieManager();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);
        if ("login".equals(mode)) {
            webView.addJavascriptInterface(new ProbeSink(), "MuseProbeSink");
            // login 模式同站页手动签到也要学习路径：PickSink 与 browse 共用，
            // 只在本站域名页注入 STEP_REC，OAuth 域（github/linux.do）不注入不学习。
            webView.addJavascriptInterface(new PickSink(), "RelayPickSink");
        } else if ("browse".equals(mode)) {
            webView.addJavascriptInterface(new PickSink(), "RelayPickSink");
        } else if ("autock".equals(mode)) {
            webView.addJavascriptInterface(new AutoCkSink(), "RelayAutoCkSink");
            webView.addJavascriptInterface(new PickSink(), "RelayPickSink");
        } else if ("keys".equals(mode)) {
            webView.addJavascriptInterface(new KeysSink(), "RelayKeysSink");
        }
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                if (finished || resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
                openPopupAuthWindow((WebView.WebViewTransport) resultMsg.obj, resultMsg);
                return true;
            }
            @Override
            public void onCloseWindow(WebView window) {
                closePopupWindow();
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String u, Bitmap favicon) {
                super.onPageStarted(view, u, favicon);
                try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
                if ("login".equals(mode) && backOriginBtn != null) {
                    boolean onOrigin = sameOrigin(u);
                    backOriginBtn.setVisibility((!onOrigin && (linuxDoPreLoginActive || (u != null && u.contains("linux.do")))) ? View.VISIBLE : View.GONE);
                    if (onOrigin && oauthHelpBar != null && oauthHelpBar.getVisibility() == View.VISIBLE && !linuxDoPreLoginActive) oauthHelpBar.setVisibility(View.GONE);
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                return handleNavigationUri(view, u);
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && !request.isForMainFrame()) return;
                String u = (request != null && request.getUrl() != null) ? request.getUrl().toString() : startOrigin;
                String msg = (Build.VERSION.SDK_INT >= 23 && error != null)
                        ? ("code=" + error.getErrorCode() + " " + String.valueOf(error.getDescription()))
                        : "webview load error";
                MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "ERR", "login-web", u, 0, msg, false);
            }
            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (Build.VERSION.SDK_INT < 23 || request == null || !request.isForMainFrame() || errorResponse == null) return;
                final int sc = errorResponse.getStatusCode();
                if (sc >= 500 && sc <= 599) {
                    final String u = request.getUrl() != null ? request.getUrl().toString() : startOrigin;
                    MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "WARN", "login-http", u, sc,
                            "登录页网关返回 HTTP " + sc, false);
                    if ("login".equals(mode) && !finished) {
                        handler.post(new Runnable() {
                            @Override public void run() { if (!finished) showGatewayErrorBanner(u, sc); }
                        });
                    }
                }
            }
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : startOrigin;
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "ERR", "login-ssl", u, 0, "SSL证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
            }
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "CRASH", "login-crash", startOrigin, 0,
                        "登录窗 WebView 渲染进程退出 didCrash=" + crashed, true);
                cancelAndFinish();
                return true;
            }
            @Override
            public void onPageFinished(WebView view, String u) {
                getActiveCookieManager().flush();
                // Authorize/login pages included: landing on
                // /login/oauth/authorize with a live session is exactly
                // when the snapshot must be taken (cancel/background after
                // this must not lose it). OAuth-only, so the station slot
                // is not overwritten mid-flow.
                if (isOAuthKeepAliveHost(u)) {
                    saveOAuthOnlyAsync();
                }
                if ("keys".equals(mode) && !finished && MirrorNativeKit.isHttpOrHttpsUrl(u) && sameSiteHost(u)) {
                    try { webView.evaluateJavascript(KEYS_PASSIVE_JS + "(" + JSONObject.quote(sessionNonce) + ")", null); } catch (Exception ignored) {}
                }
                if (("browse".equals(mode) || "login".equals(mode)) && !finished && MirrorNativeKit.isHttpOrHttpsUrl(u) && sameSiteHost(u)) {
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (!finished && webView != null && MirrorNativeKit.isHttpOrHttpsUrl(webView.getUrl()) && sameSiteHost(webView.getUrl())) {
                                try { String ckTxt = ""; try { if (hintJson != null && hintJson.length() > 2) ckTxt = new JSONObject(hintJson).optString("text", "").trim(); } catch (Exception ignoredCkTxt) {} webView.evaluateJavascript(STEP_REC_JS + "(" + JSONObject.quote(sessionNonce) + "," + JSONObject.quote(ckTxt) + ")", null); } catch (Exception ignored) {}
                            }
                        }
                    }, 220);
                }
                if (pickingBtn && !finished && MirrorNativeKit.isHttpOrHttpsUrl(u) && sameSiteHost(u)) {
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (pickingBtn && !finished && webView != null && MirrorNativeKit.isHttpOrHttpsUrl(webView.getUrl()) && sameSiteHost(webView.getUrl())) {
                                try { webView.evaluateJavascript(PICK_ON_JS + "(" + JSONObject.quote(sessionNonce) + "," + buildPickInitJson() + ")", null); } catch (Exception ignored) {}
                            }
                        }
                    }, 300);
                }
                if (probeAfterNav && !probeStarted) {
                    if (sameOrigin(u)) {
                        probeAfterNav = false;
                        startProbe();
                        return;
                    } else if (u != null && !u.startsWith("about:")) {
                        probeAfterNav = false;
                        legacyCaptureAndFinish();
                        return;
                    }
                }
                if ("autock".equals(mode) && !finished && !autoCkDone && sameSiteHost(u)) {
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (finished || autoCkDone || webView == null || !sameSiteHost(webView.getUrl())) return;
                            try {
                                String hintArg = (hintJson != null && hintJson.length() > 0)
                                        ? MirrorNativeKit.safeJsonObjectPayload(hintJson)
                                        : "null";
                                webView.evaluateJavascript(
                                        autockJs() + "(" + JSONObject.quote(sessionNonce) + "," + hintArg + ")", null);
                            } catch (Exception ignored) {}
                        }
                    }, 900);
                }
                if ("login".equals(mode) && !finished && u != null && MirrorNativeKit.isHttpOrHttpsUrl(u)) {
                    String hO = MirrorNativeKit.hostOfUrl(u).toLowerCase(java.util.Locale.US);
                    if (hO.equals("github.com") || hO.endsWith(".github.com")) { detectedOAuthProvider = "github"; visitedOAuthHost = true; }
                    else if (hO.equals("linux.do") || hO.endsWith(".linux.do")) { detectedOAuthProvider = "linuxdo"; visitedOAuthHost = true; }
                    else if (isOAuthKeepAliveHost(u)) { visitedOAuthHost = true; }
                    checkOAuthErrorOnPage(view, u);
                }
                maybeAutoFinish(u);
            }
        });
        contentArea = new FrameLayout(this);
        contentArea.setBackgroundColor(barBg);
        contentArea.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(contentArea, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        // mode=login 自切槽：旧口径排除 login、靠 JS 事先切槽，JS 未切/
        // 竞态时 live 是他账号 cookie 会串号捕获。OAuth 保活域除外
        // （其快照走独立 OAuth 槽，不切站槽）。
        if (acctKey != null && acctKey.length() > 0 && startOrigin.length() > 0
                && MirrorNativeKit.isValidAcctKey(acctKey)
                && !isOAuthKeepAliveHost(startOrigin)) {
            final android.content.Context appCtx = getApplicationContext();
            final String origCopy = startOrigin;
            final String akCopy = acctKey;
            // P2: JS 刚切完槽命中 4s 缓存时直接开载，消除弹出后白屏空等 COOKIE_VAULT_LOCK
            if (MainActivity.isOriginAcctRecentlyActive(appCtx, origCopy, akCopy)) {
                webView.loadUrl(url);
            } else {
                new Thread(new Runnable() {
                    @Override public void run() {
                        // LoginActivity 入口尊重 prepareBlank 空白标记（不把刚清掉的旧会话在加载登录页前回填进去）
                        MainActivity.ensureOriginAcctActiveForLogin(appCtx, origCopy, akCopy);
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                if (!finished && !isFinishing() && webView != null) {
                                    webView.loadUrl(url);
                                }
                            }
                        });
                    }
                }).start();
            }
        } else {
            try { webView.clearCache(false); } catch (Exception ignored) {}
            webView.loadUrl(url);
        }
        if (hintJson != null && hintJson.contains("\"openExternal\":true")) {
            handler.postDelayed(new Runnable() {
                @Override public void run() { if (!finished) openInSystemBrowser(); }
            }, 260L);
        }
    }

    @SuppressWarnings("deprecation")
    private void configureWebSettingsCommon(WebSettings s) {
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        try {
            if (desktopUaMode) s.setUserAgentString(MirrorNativeKit.DESKTOP_WEB_UA);
            else {
                // J-26: same persisted UA as main/background (single source).
                String clean = MirrorNativeKit.ensureWebUa(this, s.getUserAgentString());
                if (clean.length() > 0) s.setUserAgentString(clean);
            }
        } catch (Exception ignored) {}
    }

    private String tgDeepLinkToWebUrl(Uri u) {
        if (u == null) return "https://web.telegram.org/";
        try {
            String host = u.getHost() == null ? "" : u.getHost().toLowerCase(java.util.Locale.US);
            if ("resolve".equals(host)) {
                String domain = u.getQueryParameter("domain");
                String start = u.getQueryParameter("start");
                String startapp = u.getQueryParameter("startapp");
                if (domain != null && domain.trim().length() > 0) {
                    StringBuilder sb = new StringBuilder("https://t.me/").append(Uri.encode(domain.trim()));
                    if (start != null && start.length() > 0) {
                        sb.append("?start=").append(Uri.encode(start));
                    } else if (startapp != null && startapp.length() > 0) {
                        sb.append("?startapp=").append(Uri.encode(startapp));
                    }
                    return sb.toString();
                }
            }
        } catch (Exception ignored) {}
        return "https://web.telegram.org/";
    }

    private boolean isTelegramBotDeepLink(Uri u) {
        if (u == null) return false;
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(java.util.Locale.US);
        if ("tg".equals(scheme)) {
            String th = u.getHost() == null ? "" : u.getHost().toLowerCase(java.util.Locale.US);
            return "resolve".equals(th) || "login".equals(th) || "auth".equals(th)
                    || "msg".equals(th) || "openmessage".equals(th);
        }
        if ("http".equals(scheme) || "https".equals(scheme)) {
            String h = u.getHost() == null ? "" : u.getHost().toLowerCase(java.util.Locale.US);
            if ("t.me".equals(h) || "telegram.me".equals(h) || "telegram.dog".equals(h)) {
                String q = u.getQuery() == null ? "" : u.getQuery().toLowerCase(java.util.Locale.US);
                return q.contains("start=") || q.contains("startapp=");
            }
        }
        return false;
    }

    private boolean handleNavigationUri(WebView view, Uri u) {
        if (u == null) return true;
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(java.util.Locale.US);
        if (isTelegramBotDeepLink(u)) {
            try {
                Intent tgIntent = new Intent(Intent.ACTION_VIEW, u);
                tgIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(tgIntent);
                showToast("正在跳转 Telegram 确认登录…", Toast.LENGTH_SHORT);
                return true;
            } catch (ActivityNotFoundException e) {
                if ("tg".equals(scheme)) {
                    String webFallback = tgDeepLinkToWebUrl(u);
                    showToast("未检测到本机 Telegram 客户端，已切换网页版", Toast.LENGTH_LONG);
                    if (view != null) {
                        try { view.loadUrl(webFallback); } catch (Exception ignored) {}
                    }
                    return true;
                }
                showToast("未检测到本机 Telegram 客户端，已在网页版打开", Toast.LENGTH_LONG);
                return false;
            } catch (Exception e2) {
                if ("tg".equals(scheme)) {
                    showToast("无法拉起 Telegram 客户端，请确认已安装", Toast.LENGTH_SHORT);
                    return true;
                }
                return false;
            }
        }
        if ("http".equals(scheme) || "https".equals(scheme)) {
            String nh = u.getHost();
            if (WorkspaceKit.isDisallowedHostLiteral(nh) && !sameSiteHost(u.toString())) {
                return true;
            }
            return false;
        }
        return true;
    }

    private void openPopupAuthWindow(WebView.WebViewTransport transport, Message resultMsg) {
        closePopupWindow();
        if (contentArea == null) return;
        float den = getResources().getDisplayMetrics().density;
        int pBarH = Math.round(52 * den);
        int pIconSz = Math.round(36 * den);

        popupOverlay = new LinearLayout(this);
        popupOverlay.setOrientation(LinearLayout.VERTICAL);
        popupOverlay.setBackgroundColor(uiBarBg);
        popupOverlay.setClickable(true);

        LinearLayout pBar = new LinearLayout(this);
        pBar.setOrientation(LinearLayout.HORIZONTAL);
        pBar.setGravity(Gravity.CENTER_VERTICAL);
        pBar.setBackgroundColor(uiBarBg);
        pBar.setPadding(Math.round(12 * den), 0, Math.round(12 * den), 0);

        Button pClose = new Button(this);
        pClose.setText("✕");
        pClose.setContentDescription("关闭授权弹窗");
        styleIconPillBtn(pClose, den, uiNight);
        pClose.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { closePopupWindow(); }
        });

        popupTitleView = new TextView(this);
        popupTitleView.setText("第三方授权登录");
        popupTitleView.setTextSize(15);
        popupTitleView.setTypeface(Typeface.DEFAULT_BOLD);
        popupTitleView.setSingleLine(true);
        popupTitleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        popupTitleView.setTextColor(uiBarTx);
        popupTitleView.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        LinearLayout.LayoutParams pCloseLp = new LinearLayout.LayoutParams(pIconSz, pIconSz);
        pCloseLp.rightMargin = Math.round(10 * den);
        pBar.addView(pClose, pCloseLp);
        pBar.addView(popupTitleView, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f));
        popupOverlay.addView(pBar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, pBarH));

        View pDiv = new View(this);
        pDiv.setBackgroundColor(uiHairColor);
        popupOverlay.addView(pDiv, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, (int) (den * 0.75f))));

        popupWebView = new WebView(this);
        CookieManager pcmPopup = attachAccountWebViewProfile(popupWebView, acctKey);
        if (activeCookieManager == null) activeCookieManager = pcmPopup;
        popupWebView.setBackgroundColor(uiBarBg);
        configureWebSettingsCommon(popupWebView.getSettings());
        popupWebView.addJavascriptInterface(new ProbeSink(), "MuseProbeSink");
        CookieManager cm = pcmPopup != null ? pcmPopup : getActiveCookieManager();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(popupWebView, true);
        popupWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onCloseWindow(WebView window) {
                closePopupWindow();
            }
            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (popupTitleView != null && title != null && title.trim().length() > 0) {
                    popupTitleView.setText(title.trim());
                }
            }
        });
        popupWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                return handleNavigationUri(view, u);
            }
            @Override
            public void onPageStarted(WebView view, String u, Bitmap favicon) {
                super.onPageStarted(view, u, favicon);
                try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
            }
            @Override
            public void onPageFinished(WebView view, String u) {
                try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
                // Popup authorize page: snapshot now, not only on success.
                if (isOAuthKeepAliveHost(u)) {
                    visitedOAuthHost = true;
                    String hPop = MirrorNativeKit.hostOfUrl(u).toLowerCase(java.util.Locale.US);
                    if (hPop.equals("github.com") || hPop.endsWith(".github.com")) detectedOAuthProvider = "github";
                    else if (hPop.equals("linux.do") || hPop.endsWith(".linux.do")) detectedOAuthProvider = "linuxdo";
                    saveOAuthOnlyAsync();
                }
                if (popupTitleView != null && u != null && u.length() > 0) {
                    String host = MirrorNativeKit.hostOfUrl(u);
                    if (host.length() > 0) popupTitleView.setText("授权 · " + host);
                }
                if ("login".equals(mode) && !finished && u != null && sameOrigin(u) && !isLoginFlowPath(u)) {
                    final String targetBack = u;
                    handler.postDelayed(new Runnable() { @Override public void run() { if (finished) return; closePopupWindow(); if (webView != null) { try { webView.loadUrl(targetBack); } catch (Exception ignored) {} } } }, 450);
                } else if ("login".equals(mode) && !finished && u != null) checkOAuthErrorOnPage(view, u);
            }
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                String u = error != null ? error.getUrl() : startOrigin;
                int code = error != null ? error.getPrimaryError() : -1;
                MirrorNativeKit.appendDiagLogEx(LoginActivity.this, "ERR", "login-popup-ssl", u, 0, "授权弹窗 SSL 证书校验失败 primaryError=" + code, false);
                if (handler != null) handler.cancel();
            }
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                closePopupWindow();
                return true;
            }
        });
        popupOverlay.addView(popupWebView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        contentArea.addView(popupOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        transport.setWebView(popupWebView);
        resultMsg.sendToTarget();
    }


    private RippleDrawable makePillBg(int fillColor, int strokeColor, int strokePx, float radiusPx, int rippleColor) {
        GradientDrawable content = new GradientDrawable();
        content.setColor(fillColor);
        content.setCornerRadius(radiusPx);
        if (strokePx > 0 && strokeColor != 0) content.setStroke(strokePx, strokeColor);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(0xFFFFFFFF);
        mask.setCornerRadius(radiusPx);
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), content, mask);
    }
    private void styleIconPillBtn(Button b, float den, boolean night) {
        int fill = night ? 0xFF1C1C1E : 0xFFEBEBF0;
        int stroke = night ? 0x24FFFFFF : 0x18000000;
        int ripple = night ? 0x33FFFFFF : 0x1F000000;
        b.setTextSize(15);
        b.setAllCaps(false);
        b.setTextColor(night ? 0xFFF5F5F7 : 0xFF1D1D1F);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(0); b.setMinimumHeight(0);
        b.setPadding(0, 0, 0, 0);
        b.setGravity(Gravity.CENTER);
        b.setBackground(makePillBg(fill, stroke, Math.max(1, Math.round(den * 0.75f)), 18 * den, ripple));
        if (Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
    }
    private void stylePrimaryPillBtn(Button b, float den, boolean night) {
        int fill = night ? 0xFF1A2D45 : 0xFFE7F2FF;
        int stroke = night ? 0x550A84FF : 0x380071E3;
        int tx = night ? 0xFF7DC4FF : 0xFF0062C7;
        int ripple = night ? 0x330A84FF : 0x220071E3;
        b.setTextSize(13.5f);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(tx);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(0); b.setMinimumHeight(0);
        int ph = Math.round(14 * den);
        b.setPadding(ph, 0, ph, 0);
        b.setGravity(Gravity.CENTER);
        b.setBackground(makePillBg(fill, stroke, Math.max(1, Math.round(den * 0.75f)), 17 * den, ripple));
        if (Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
    }

    private static boolean isOAuthKeepAliveHost(String url) {
        if (url == null || url.length() == 0) return false;
        String h = MirrorNativeKit.hostOfUrl(url).toLowerCase(java.util.Locale.US);
        return "github.com".equals(h) || h.endsWith(".github.com")
                || "linux.do".equals(h) || "connect.linux.do".equals(h)
                || "accounts.google.com".equals(h);
    }

    private boolean isUiNightMode() {
        return getIntent() != null && getIntent().getIntExtra(EXTRA_DARK, 0) == 1;
    }

    private Dialog createStyledDialog(LinearLayout cardOut, float den, boolean night) {
        Dialog dlg = new Dialog(this);
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE);
        int cardBg = night ? 0xFF1C1C1E : 0xFFFFFFFF;
        int stroke = night ? 0x22FFFFFF : 0x16000000;
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(cardBg);
        bg.setCornerRadius(22 * den);
        bg.setStroke(Math.max(1, Math.round(den * 0.75f)), stroke);
        cardOut.setBackground(bg);
        dlg.setContentView(cardOut);
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            int maxW = Math.min(Math.round(getResources().getDisplayMetrics().widthPixels * 0.90f), Math.round(372 * den));
            w.setLayout(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
        }
        return dlg;
    }
    private void styleSecondaryPillBtn(Button b, float den, boolean night, boolean accentTone) {
        int fill = accentTone ? (night ? 0x240A84FF : 0x160071E3) : (night ? 0xFF1C1C1E : 0xFFEBEBF0);
        int stroke = accentTone ? (night ? 0x380A84FF : 0x280071E3) : (night ? 0x24FFFFFF : 0x18000000);
        int tx = accentTone ? (night ? 0xFF0A84FF : 0xFF0071E3) : (night ? 0xFFF5F5F7 : 0xFF1D1D1F);
        int ripple = accentTone ? (night ? 0x330A84FF : 0x220071E3) : (night ? 0x33FFFFFF : 0x1F000000);
        b.setTextSize(13f);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(tx);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(0); b.setMinimumHeight(0);
        int ph = Math.round(12 * den);
        b.setPadding(ph, 0, ph, 0);
        b.setGravity(Gravity.CENTER);
        b.setBackground(makePillBg(fill, stroke, Math.max(1, Math.round(den * 0.75f)), 17 * den, ripple));
        if (Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
    }
    private void buildOAuthHelpBar(LinearLayout root, float den, boolean night) {
        int bg = night ? 0xFF1C1C1E : 0xFFF5F5F7;
        int tx = night ? 0xFFFFB340 : 0xFFB45309;
        int padH = Math.round(12 * den), padV = Math.round(8 * den);
        oauthHelpBar = new LinearLayout(this); oauthHelpBar.setOrientation(LinearLayout.VERTICAL);
        oauthHelpBar.setBackgroundColor(bg); oauthHelpBar.setPadding(padH, padV, padH, padV); oauthHelpBar.setVisibility(View.GONE);
        oauthHelpMsg = new TextView(this); oauthHelpMsg.setTextSize(12); oauthHelpMsg.setTextColor(tx);
        oauthHelpMsg.setText("检测到第三方授权异常（invalid_request），可先登录 Linux.do 或用 Chrome 登录");
        oauthHelpBar.addView(oauthHelpMsg);
        HorizontalScrollView hsv = new HorizontalScrollView(this); hsv.setHorizontalScrollBarEnabled(false);
        LinearLayout row = new LinearLayout(this); row.setOrientation(LinearLayout.HORIZONTAL); row.setPadding(0, Math.round(6 * den), 0, 0);
        row.addView(makeOAuthChip("先登 Linux.do", den, night, new View.OnClickListener() { @Override public void onClick(View v) { startLinuxDoPreLogin(); } }));
        row.addView(makeOAuthChip("清缓存从首页重登", den, night, new View.OnClickListener() { @Override public void onClick(View v) { clearOAuthAndReloadRoot(); } }));
        row.addView(makeOAuthChip("切换电脑UA", den, night, new View.OnClickListener() { @Override public void onClick(View v) { toggleDesktopUaAndReload(); } }));
        row.addView(makeOAuthChip("系统浏览器打开", den, night, new View.OnClickListener() { @Override public void onClick(View v) { openInSystemBrowser(); } }));
        row.addView(makeOAuthChip("用 Chrome 打开", den, night, new View.OnClickListener() { @Override public void onClick(View v) { openInExternalChrome(); } }));
        row.addView(makeOAuthChip("导入令牌/Cookie", den, night, new View.OnClickListener() { @Override public void onClick(View v) { showSmartCredentialImportDialog(); } }));
        hsv.addView(row); oauthHelpBar.addView(hsv);
        View hDiv = new View(this);
        hDiv.setBackgroundColor(uiHairColor);
        LinearLayout.LayoutParams hdLp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(den * 0.75f)));
        hdLp.topMargin = Math.round(8 * den);
        oauthHelpBar.addView(hDiv, hdLp);
        root.addView(oauthHelpBar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    }
    private Button makeOAuthChip(String label, float den, boolean night, View.OnClickListener l) {
        Button b = new Button(this); b.setText(label);
        styleSecondaryPillBtn(b, den, night, true);
        b.setTextSize(12f);
        int ph = Math.round(11 * den);
        b.setPadding(ph, 0, ph, 0);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, Math.round(30 * den));
        lp.rightMargin = Math.round(8 * den); b.setLayoutParams(lp); b.setOnClickListener(l);
        return b;
    }
    private void checkOAuthErrorOnPage(WebView view, final String u) {
        if (view == null || u == null) return;
        String low = u.toLowerCase(java.util.Locale.US);
        if (low.contains("error=invalid_request") || low.contains("error=unauthorized_client")
                || low.contains("error=invalid_client") || low.contains("error=redirect_uri_mismatch")) {
            showOAuthRecoveryBanner(u, "URL 携带 OAuth 错误参数"); return;
        }
        // Inject live ban-dialog & login-API ban detector on the station's own login pages
        if (sameOrigin(u)) {
            String banHookJs = "(function(N){try{"
                    + "var BAN_RE=/账号(?:已|被)?(?:封禁|禁用|冻结|停用|注销)|用户(?:已|被)?(?:封禁|禁用|拉黑|冻结|注销)|账户(?:已|被)?(?:封禁|禁用|冻结)|封禁理由|account.{0,12}(?:banned|disabled|suspended|blocked)|user.{0,12}(?:banned|disabled|suspended)/i;"
                    + "function pickReason(t){var s=String(t||'').replace(/\\s+/g,' ').trim();"
                    + "var m=s.match(/(?:封禁理由|封禁原因|禁用原因|原因|reason)\\s*[:：]\\s*([^\\n。!！；;]{2,80})/i);if(m&&m[1])return m[1].trim();"
                    + "var m2=s.match(/((?:账号|用户|账户)(?:已|被)?(?:封禁|禁用|冻结|拉黑|停用)[^\\n]{0,60})/i);if(m2&&m2[1])return m2[1].trim();"
                    + "return s.slice(0,90);}"
                    + "var AMBIG_AUTH_RE=/username or password|password is incorrect|invalid credentials|wrong password|用户名或密码|账号或密码|密码错误|密码不正确/i;"
                    + "function notifyBan(raw){if(!raw||AMBIG_AUTH_RE.test(raw)||!BAN_RE.test(raw))return false;if(window.MuseProbeSink&&MuseProbeSink.accountBanned){MuseProbeSink.accountBanned(N,pickReason(raw));return true;}return false;}"
                    + "function scanDom(){var els=document.querySelectorAll('[role=dialog],[role=alert],[class*=modal],[class*=dialog],[class*=toast],[class*=alert],[class*=message],[class*=notice]');"
                    + "for(var i=0;i<els.length;i++){var t=(els[i].innerText||els[i].textContent||'').trim();if(t&&t.length<=600&&notifyBan(t))return;}"
                    + "var bt=((document.body&&document.body.innerText)||'').slice(0,1800);if(bt&&/账号已被封禁|用户已被封禁|封禁理由/.test(bt))notifyBan(bt);}"
                    + "if(!window.__JZ_BAN_HOOK__){window.__JZ_BAN_HOOK__=1;"
                    + "try{var of=window.fetch;if(of)window.fetch=function(){return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){if(t&&t.length<4000)notifyBan(t);});}catch(e){}return r;});};}catch(e){}"
                    + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__jbu2=u;return xo.apply(this,arguments);};"
                    + "XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{var t=this.responseText||'';if(t&&t.length<4000)notifyBan(t);}catch(e){}});return xs.apply(this,arguments);};}catch(e){}"
                    + "try{new MutationObserver(function(){scanDom();}).observe(document.documentElement,{childList:true,subtree:true,characterData:true});}catch(e){}}"
                    + "scanDom();}catch(e){}})(" + JSONObject.quote(sessionNonce) + ")";
            try { view.evaluateJavascript(banHookJs, null); } catch (Exception ignored) {}
        }
        // Detect Cloudflare / origin 502/503/504 Bad Gateway error pages on station or OAuth hosts
        String gwJs = "(function(N,U){try{var ti=String(document.title||'');var t=((document.body&&document.body.innerText)||'').slice(0,1600);"
                + "var s=ti+' '+t;"
                + "var m=s.match(/error code\\s*(50[234])|(50[234])\\s*bad gateway|(50[234])\\s*gateway/i);"
                + "if(m||(/bad gateway/i.test(s)&&/host error|cloudflare/i.test(s))){"
                + "var code=parseInt((m&&(m[1]||m[2]||m[3]))||'502',10)||502;"
                + "if(window.MuseProbeSink&&MuseProbeSink.gatewayError)MuseProbeSink.gatewayError(N,location.href||U,code);}"
                + "}catch(e){}})(" + JSONObject.quote(sessionNonce) + "," + JSONObject.quote(u) + ")";
        try { view.evaluateJavascript(gwJs, null); } catch (Exception ignored) {}
        String host = MirrorNativeKit.hostOfUrl(u).toLowerCase(java.util.Locale.US);
        if (!(host.contains("connect.linux.do") || host.equals("linux.do") || host.contains("github.com") || host.contains("accounts.google.com"))) return;
        String detectJs = "(function(N,U){try{var t=((document.body&&document.body.innerText)||'').slice(0,1800);"
                + "if(/\\binvalid_request\\b|missing a required parameter|invalid parameter value|redirect_uri_mismatch/i.test(t)){"
                + "if(window.MuseProbeSink&&MuseProbeSink.oauthError)MuseProbeSink.oauthError(N,location.href||U,'页面返回 invalid_request');}"
                + "}catch(e){}})(" + JSONObject.quote(sessionNonce) + "," + JSONObject.quote(u) + ")";
        try { view.evaluateJavascript(detectJs, null); } catch (Exception ignored) {}
    }
    private String buildSafeOAuthParamSummary(String rawUrl) {
        if (rawUrl == null || rawUrl.length() == 0) return "";
        try {
            Uri uri = Uri.parse(rawUrl); String host = uri.getHost() == null ? "" : uri.getHost();
            String[] keys = new String[]{"client_id", "response_type", "redirect_uri", "state"};
            StringBuilder sb = new StringBuilder();
            for (String k : keys) {
                java.util.List<String> vals = uri.getQueryParameters(k);
                if (sb.length() > 0) sb.append(" ");
                if (vals == null || vals.isEmpty()) sb.append(k).append("=缺");
                else if (vals.size() > 1) sb.append(k).append("=重复(").append(vals.size()).append(")");
                else { String v0 = vals.get(0); sb.append(k).append("=").append((v0 != null && v0.trim().length() > 0) ? "✓" : "空"); }
            }
            return host + " · " + sb.toString();
        } catch (Exception e) { return ""; }
    }
    private void showOAuthRecoveryBanner(String errUrl, String errHint) {
        lastOAuthErrorUrl = errUrl == null ? "" : errUrl;
        String diag = buildSafeOAuthParamSummary(errUrl);
        MirrorNativeKit.appendDiagLogEx(this, "WARN", "oauth-err", startOrigin, 0,
                "登录授权报错: " + (errHint == null ? "invalid_request" : errHint) + (diag.length() > 0 ? (" [" + diag + "]") : ""), false);
        if (oauthHelpBar == null || oauthHelpMsg == null) return;
        oauthHelpMsg.setText("检测到授权报错 (invalid_request)" + (diag.length() > 0 ? (" · " + diag) : "")
                + "\n建议点「先登 Linux.do」或「清缓存从首页重登」；也可直接「用 Chrome 打开」并导入令牌");
        oauthHelpBar.setVisibility(View.VISIBLE);
    }
    private void showGatewayErrorBanner(String errUrl, int statusCode) {
        int sc = (statusCode >= 500 && statusCode <= 599) ? statusCode : 502;
        if (oauthHelpBar == null || oauthHelpMsg == null) return;
        oauthHelpMsg.setText("检测到站点网关返回 HTTP " + sc + "（源站回源失败/代理节点被拒）"
                + "\n建议在代理中将该站设为直连或换节点后点「清缓存从首页重登」；也可点「系统浏览器打开」登录后「导入令牌/Cookie」");
        oauthHelpBar.setVisibility(View.VISIBLE);
    }
    private void startLinuxDoPreLogin() {
        closePopupWindow(); linuxDoPreLoginActive = true;
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        if (backOriginBtn != null) backOriginBtn.setVisibility(View.VISIBLE);
        showToast("请先登录 Linux.do，登录完成后点右上角「回原站」", Toast.LENGTH_LONG);
        if (webView != null) { try { webView.loadUrl("https://linux.do/login"); } catch (Exception ignored) {} }
    }
    private void returnToStationLogin(boolean clearCacheFirst) {
        closePopupWindow(); linuxDoPreLoginActive = false;
        try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
        if (backOriginBtn != null) backOriginBtn.setVisibility(View.GONE);
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        if (webView != null) {
            if (clearCacheFirst) { try { webView.clearCache(true); } catch (Exception ignored) {} }
            String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
            try { webView.loadUrl(dst); } catch (Exception ignored) {}
            showToast("已返回原站，请重新点击登录", Toast.LENGTH_SHORT);
        }
    }
    private void clearOAuthAndReloadRoot() {
        try {
            float den = getResources().getDisplayMetrics().density;
            boolean night = isUiNightMode();
            int ink = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
            int sub = night ? 0xFFA1A1A6 : 0xFF6E6E73;
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            int p = Math.round(18 * den);
            card.setPadding(p, p, p, Math.round(14 * den));
            TextView tvTitle = new TextView(this);
            tvTitle.setText("清除 OAuth 与当前站缓存？");
            tvTitle.setTextSize(16f); tvTitle.setTypeface(Typeface.DEFAULT_BOLD); tvTitle.setTextColor(ink);
            card.addView(tvTitle);
            TextView tvMsg = new TextView(this);
            tvMsg.setText("此操作会清除当前站点以及应用内 Linux.do、GitHub、Google 的授权 Cookie（其他中转站已隔离的账号不受影响），确认继续？");
            tvMsg.setTextSize(13f); tvMsg.setTextColor(sub); tvMsg.setPadding(0, Math.round(8 * den), 0, Math.round(14 * den));
            card.addView(tvMsg);
            final Dialog dlg = createStyledDialog(card, den, night);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.END);
            int bh = Math.round(36 * den);
            int gap = Math.round(8 * den);
            Button bCancel = new Button(this); bCancel.setText("取消"); styleSecondaryPillBtn(bCancel, den, night, false);
            LinearLayout.LayoutParams lp0 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, bh); lp0.rightMargin = gap;
            bCancel.setLayoutParams(lp0);
            bCancel.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { dlg.dismiss(); } });
            Button bCur = new Button(this); bCur.setText("仅清当前站"); styleSecondaryPillBtn(bCur, den, night, false);
            LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, bh); lp1.rightMargin = gap;
            bCur.setLayoutParams(lp1);
            bCur.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { dlg.dismiss(); doClearOAuthAndReloadRoot(false); } });
            Button bAll = new Button(this); bAll.setText("清除全部授权"); stylePrimaryPillBtn(bAll, den, night);
            bAll.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, bh));
            bAll.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { dlg.dismiss(); doClearOAuthAndReloadRoot(true); } });
            row.addView(bCancel); row.addView(bCur); row.addView(bAll);
            card.addView(row);
            dlg.show();
        } catch (Exception e) {
            doClearOAuthAndReloadRoot(false);
        }
    }
    private void doClearOAuthAndReloadRoot(boolean includeGlobalOAuth) {
        // Explicit clear: the popup-close snapshot must not recreate what
        // the user is clearing.
        suppressOAuthSave = true;
        closePopupWindow(); linuxDoPreLoginActive = false;
        String[] targets = includeGlobalOAuth
                ? new String[]{"https://connect.linux.do", "https://linux.do", "https://github.com", "https://accounts.google.com", startOrigin}
                : new String[]{"https://connect.linux.do", startOrigin};
        if (includeGlobalOAuth) {
            // 仅清当前账号槽与全局未绑槽，遵守弹窗承诺「其他中转站已隔离的账号不受影响」
            String clearAk = MirrorNativeKit.isValidAcctKey(acctKey) ? acctKey : "";
            try { MainActivity.clearOAuthCookieSnapshots(LoginActivity.this, clearAk); } catch (Exception ignored) {}
        }
        for (String u : targets) {
            if (u != null && u.length() > 0) { try { MainActivity.clearCookiesForUrlStatic(u); } catch (Exception ignored) {} }
        }
        try { getActiveCookieManager().flush(); } catch (Exception ignored) {}
        suppressOAuthSave = false;
        if (webView != null) { try { webView.clearCache(true); } catch (Exception ignored) {} }
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        if (backOriginBtn != null) backOriginBtn.setVisibility(View.GONE);
        String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
        if (webView != null && dst != null && dst.length() > 0) { try { webView.loadUrl(dst); } catch (Exception ignored) {} }
        showToast(includeGlobalOAuth ? "已清除全部 OAuth 缓存并重载首页" : "已清除当前站授权缓存并重载首页", Toast.LENGTH_SHORT);
    }
    private void toggleDesktopUaAndReload() {
        desktopUaMode = !desktopUaMode;
        // 按 origin 持久：后台 Rust/离屏执行同 origin 跟随同一 UA 指纹。
        MirrorNativeKit.setDesktopUaForOrigin(this, startOrigin, desktopUaMode);
        if (webView != null) {
            configureWebSettingsCommon(webView.getSettings());
            try { webView.clearCache(false); } catch (Exception ignored) {}
            String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
            try { webView.loadUrl(dst); } catch (Exception ignored) {}
        }
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        showToast(desktopUaMode ? "已切换为桌面版 Chrome UA 并重试" : "已恢复手机版 Chrome UA 并重试", Toast.LENGTH_SHORT);
    }
    private boolean pendingExternalBrowserImport = false;
    private String preExternalClipSig = "";
    private String snapshotClipboardSig() {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                CharSequence cs = cm.getPrimaryClip().getItemAt(0).coerceToText(this);
                if (cs != null) {
                    String s = cs.toString().trim();
                    return s.length() + ":" + s.hashCode();
                }
            }
        } catch (Exception ignored) {}
        return "";
    }
    private boolean looksLikeImportableCredential(String clip) {
        if (clip == null) return false;
        String s = clip.trim();
        if (s.length() < 8 || s.length() > 8192) return false;
        String sl = s.toLowerCase(java.util.Locale.US);
        if (sl.startsWith("http://") || sl.startsWith("https://")) return false;
        if (sl.startsWith("cookie:") || sl.startsWith("authorization:") || sl.startsWith("bearer ")) return true;
        if (s.startsWith("sk-") || s.startsWith("eyJ") || (s.startsWith("{") && s.endsWith("}"))) return true;
        return s.contains("=") && (s.contains(";") || sl.contains("session") || sl.contains("token") || sl.contains("auth"));
    }
    private void checkClipboardAutoImportAfterExternalBrowser() {
        if (finished || isFinishing() || isDestroyed()) return;
        try {
            String curSig = snapshotClipboardSig();
            if (curSig.length() == 0 || curSig.equals(preExternalClipSig)) return;
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip() || cm.getPrimaryClip() == null || cm.getPrimaryClip().getItemCount() == 0) return;
            CharSequence cs = cm.getPrimaryClip().getItemAt(0).coerceToText(this);
            String clip = cs == null ? "" : cs.toString().trim();
            if (!looksLikeImportableCredential(clip)) return;
            preExternalClipSig = curSig;
            showToast("检测到外部浏览器复制的凭据，确认即可导入", Toast.LENGTH_SHORT);
            showSmartCredentialImportDialog();
        } catch (Exception ignored) {}
    }
    private void openInSystemBrowser() {
        String target = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
        if (target == null || !MirrorNativeKit.isHttpOrHttpsUrl(target)) return;
        preExternalClipSig = snapshotClipboardSig();
        pendingExternalBrowserImport = true;
        if (openWithCustomTabs(this, target, isUiNightMode(), false)) {
            showToast("已通过 Custom Tabs 打开 · 登录后关闭即可返回，复制令牌自动导入", Toast.LENGTH_LONG);
            return;
        }
        try {
            Intent bi = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
            bi.addCategory(Intent.CATEGORY_BROWSABLE);
            bi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(bi);
            showToast("已用系统默认浏览器打开 · 登录后复制 Cookie/令牌，切回镜站自动识别导入", Toast.LENGTH_LONG);
        } catch (Exception e) {
            pendingExternalBrowserImport = false;
            showToast("未找到可用的系统浏览器", Toast.LENGTH_SHORT);
        }
    }
    private void openInExternalChrome() {
        String target = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
        if (target == null || !MirrorNativeKit.isHttpOrHttpsUrl(target)) return;
        preExternalClipSig = snapshotClipboardSig();
        if (openWithCustomTabs(this, target, isUiNightMode(), true)) {
            pendingExternalBrowserImport = true;
            showToast("已用 Chrome Custom Tabs 打开（复用 Chrome 登录态与过盾）· 复制令牌返回自动导入", Toast.LENGTH_LONG);
            return;
        }
        boolean launched = false;
        for (String pkg : new String[]{"com.android.chrome", "com.chrome.beta"}) {
            try {
                Intent ci = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
                ci.setPackage(pkg); ci.addCategory(Intent.CATEGORY_BROWSABLE); ci.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(ci); launched = true; break;
            } catch (Exception ignored) {}
        }
        if (!launched) {
            try {
                Intent fb = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
                fb.addCategory(Intent.CATEGORY_BROWSABLE); fb.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(fb); launched = true;
            } catch (Exception e) { showToast("未找到可用的外部浏览器", Toast.LENGTH_SHORT); }
        }
        if (launched) {
            pendingExternalBrowserImport = true;
            showToast("已在外部浏览器打开 · 登录后复制 Cookie/令牌，切回镜站自动识别导入", Toast.LENGTH_LONG);
        }
    }
    private void showLoginToolsMenu() {
        if (finished) return;
        final String[] items = new String[]{
                "1. 先登录 Linux.do（解决 Connect 报错）",
                "2. 清 OAuth 缓存并从站点首页重试",
                "3. " + (desktopUaMode ? "切回手机版 Chrome UA" : "切换为桌面版 Chrome UA"),
                "4. 用系统自带浏览器打开登录（推荐）",
                "5. 用 Chrome 浏览器打开登录",
                "6. 粘贴导入（Cookie / 令牌 / 密钥）",
                "7. 刷新当前页面",
                "8. 查看 GitHub 登录态"
        };
        try {
            float den = getResources().getDisplayMetrics().density;
            boolean night = isUiNightMode();
            int ink = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
            int hair = night ? 0x1EFFFFFF : 0x12000000;
            int itemBg = night ? 0xFF262629 : 0xFFF7F8FA;
            int ripple = night ? 0x28FFFFFF : 0x16000000;
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            int p = Math.round(18 * den);
            card.setPadding(p, p, p, Math.round(14 * den));
            TextView tvTitle = new TextView(this);
            tvTitle.setText("登录排错与外部浏览器工具");
            tvTitle.setTextSize(16f); tvTitle.setTypeface(Typeface.DEFAULT_BOLD); tvTitle.setTextColor(ink);
            tvTitle.setPadding(0, 0, 0, Math.round(12 * den));
            card.addView(tvTitle);
            final Dialog dlg = createStyledDialog(card, den, night);
            for (int idx = 0; idx < items.length; idx++) {
                final int which = idx;
                Button rowBtn = new Button(this);
                rowBtn.setText(items[idx]);
                rowBtn.setAllCaps(false);
                rowBtn.setTextSize(13.5f);
                rowBtn.setTextColor(ink);
                rowBtn.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
                rowBtn.setMinHeight(0); rowBtn.setMinimumHeight(0);
                rowBtn.setPadding(Math.round(14 * den), Math.round(11 * den), Math.round(14 * den), Math.round(11 * den));
                rowBtn.setBackground(makePillBg(itemBg, hair, Math.max(1, Math.round(den * 0.5f)), 12 * den, ripple));
                if (Build.VERSION.SDK_INT >= 21) rowBtn.setStateListAnimator(null);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lp.bottomMargin = Math.round(7 * den);
                rowBtn.setLayoutParams(lp);
                rowBtn.setOnClickListener(new View.OnClickListener() {
                    @Override public void onClick(View v) {
                        dlg.dismiss();
                        if (which == 0) startLinuxDoPreLogin();
                        else if (which == 1) clearOAuthAndReloadRoot();
                        else if (which == 2) toggleDesktopUaAndReload();
                        else if (which == 3) openInSystemBrowser();
                        else if (which == 4) openInExternalChrome();
                        else if (which == 5) showSmartCredentialImportDialog();
                        else if (which == 6 && webView != null) { try { webView.reload(); } catch (Exception ignored) {} }
                        else if (which == 7 && webView != null) { try { webView.loadUrl("https://github.com/"); showToast("正在查看内置浏览器 GitHub 登录态", Toast.LENGTH_SHORT); } catch (Exception ignored) {} }
                    }
                });
                card.addView(rowBtn);
            }
            Button cancelBtn = new Button(this);
            cancelBtn.setText("取消");
            styleSecondaryPillBtn(cancelBtn, den, night, false);
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.round(38 * den));
            clp.topMargin = Math.round(4 * den);
            cancelBtn.setLayoutParams(clp);
            cancelBtn.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { dlg.dismiss(); } });
            card.addView(cancelBtn);
            dlg.show();
        } catch (Exception ignored) {}
    }
    private void showSmartCredentialImportDialog() {
        if (finished) return;
        float den = getResources().getDisplayMetrics().density;
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (16 * den); box.setPadding(pad, (int) (8 * den), pad, 0);
        TextView hint = new TextView(this); hint.setTextSize(12);
        hint.setText("在 Chrome 登录成功后，可复制以下任意一种粘贴导入：\n• 站点 Cookie（如 session=xxx; 或 new_api_refresh=xxx;）\n• 系统访问令牌 / PAT / JWT（如 pat_... / eyJ... / Bearer ...）\n• API 密钥（如 sk-...）\n• JSON（{\"token\":\"...\",\"userId\":\"...\"}）");
        box.addView(hint);
        final EditText input = new EditText(this); input.setHint("在此粘贴 Cookie / 令牌 / 密钥…"); input.setMinLines(3); input.setMaxLines(6);
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                CharSequence cs = cm.getPrimaryClip().getItemAt(0).coerceToText(this);
                if (cs != null) {
                    String clip = cs.toString().trim();
                    if (clip.length() >= 8 && clip.length() <= 8192 && (clip.contains("=") || clip.startsWith("sk-") || clip.startsWith("eyJ") || clip.startsWith("Bearer ") || clip.startsWith("{"))) input.setText(clip);
                }
            }
        } catch (Exception ignored) {}
        box.addView(input);
        try {
            boolean night = isUiNightMode();
            int ink = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
            int sub = night ? 0xFFA1A1A6 : 0xFF6E6E73;
            int inpBg = night ? 0xFF262629 : 0xFFF5F6F8;
            int hair = night ? 0x24FFFFFF : 0x18000000;
            hint.setTextColor(sub);
            input.setTextColor(ink);
            input.setHintTextColor(sub);
            input.setPadding(Math.round(10 * den), Math.round(8 * den), Math.round(10 * den), Math.round(8 * den));
            GradientDrawable ibg = new GradientDrawable();
            ibg.setColor(inpBg); ibg.setCornerRadius(10 * den); ibg.setStroke(Math.max(1, Math.round(den * 0.75f)), hair);
            input.setBackground(ibg);
            LinearLayout card = new LinearLayout(this);
            card.setOrientation(LinearLayout.VERTICAL);
            int p = Math.round(18 * den);
            card.setPadding(p, p, p, Math.round(14 * den));
            TextView tvTitle = new TextView(this);
            tvTitle.setText("从浏览器导入登录态 / 凭据");
            tvTitle.setTextSize(16f); tvTitle.setTypeface(Typeface.DEFAULT_BOLD); tvTitle.setTextColor(ink);
            card.addView(tvTitle);
            box.setPadding(0, Math.round(8 * den), 0, Math.round(12 * den));
            card.addView(box);
            final Dialog dlg = createStyledDialog(card, den, night);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL); row.setGravity(Gravity.END);
            int bh = Math.round(36 * den);
            Button bCancel = new Button(this); bCancel.setText("取消"); styleSecondaryPillBtn(bCancel, den, night, false);
            LinearLayout.LayoutParams lp0 = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, bh); lp0.rightMargin = Math.round(8 * den);
            bCancel.setLayoutParams(lp0);
            bCancel.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { dlg.dismiss(); } });
            Button bOk = new Button(this); bOk.setText("识别并导入"); stylePrimaryPillBtn(bOk, den, night);
            bOk.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, bh));
            bOk.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    dlg.dismiss();
                    applyImportedBrowserCredential(input.getText() == null ? "" : input.getText().toString().trim());
                }
            });
            row.addView(bCancel); row.addView(bOk);
            card.addView(row);
            dlg.show();
        } catch (Exception ignored) {}
    }
    private void applyImportedBrowserCredential(String raw) {
        if (raw == null || raw.trim().length() < 6) { showToast("内容为空或过短，无法识别", Toast.LENGTH_SHORT); return; }
        String s = raw.trim();
        if (s.toLowerCase(java.util.Locale.US).startsWith("cookie:")) s = s.substring(7).trim();
        if (s.toLowerCase(java.util.Locale.US).startsWith("authorization:")) s = s.substring(14).trim();
        if (s.startsWith("{") && s.endsWith("}")) {
            try {
                JSONObject jo = new JSONObject(s);
                String ck = jo.optString("cookie", "").trim();
                if (ck.length() > 0) { injectCookiesAndProbeFinish(ck); return; }
                String tk = jo.optString("token", jo.optString("access_token", jo.optString("webToken", ""))).trim();
                String uid = jo.optString("userId", jo.optString("user_id", jo.optString("id", ""))).trim();
                String ak = jo.optString("apiKey", jo.optString("api_key", "")).trim();
                if (tk.length() >= 10 || ak.length() >= 10) { finishWithDirectImportedCred(tk, uid, ak); return; }
            } catch (Exception ignored) {}
        }
        if (s.toLowerCase(java.util.Locale.US).startsWith("bearer ")) {
            String tk = s.substring(7).trim();
            if (tk.length() >= 10) { finishWithDirectImportedCred(tk, "", ""); return; }
        }
        if (!s.contains("=") && !s.contains(";") && (s.startsWith("sk-") || s.startsWith("cr_") || s.startsWith("ak-") || s.startsWith("pk-"))) {
            finishWithDirectImportedCred("", "", s); return;
        }
        if (s.contains("=")) { injectCookiesAndProbeFinish(s); return; }
        if (s.length() >= 12 && !s.contains(" ")) { finishWithDirectImportedCred(s, "", ""); return; }
        showToast("未识别格式：请粘贴 Cookie、Bearer/JWT 令牌或 sk- 密钥", Toast.LENGTH_LONG);
    }
    private void injectCookiesAndProbeFinish(String cookieStr) {
        if (startOrigin == null || startOrigin.length() == 0) { showToast("缺少站点地址，无法写入 Cookie", Toast.LENGTH_SHORT); return; }
        try {
            CookieManager cm = getActiveCookieManager(); cm.setAcceptCookie(true);
            boolean isHttps = startOrigin.startsWith("https://");
            int added = 0;
            for (String p : cookieStr.split(";")) {
                String t = p.trim(); int eq = t.indexOf('='); if (eq <= 0) continue;
                String kl = t.substring(0, eq).trim().toLowerCase(java.util.Locale.US);
                if ("path".equals(kl) || "domain".equals(kl) || "expires".equals(kl) || "max-age".equals(kl) || "samesite".equals(kl) || "secure".equals(kl) || "httponly".equals(kl)) continue;
                cm.setCookie(startOrigin, t + "; Path=/" + (isHttps ? "; Secure" : "")); added++;
            }
            cm.flush();
            if (added == 0) { showToast("未解析到有效 Cookie 键值对", Toast.LENGTH_SHORT); return; }
            showToast("✓ 已导入 " + added + " 项 Cookie，正在验证登录态…", Toast.LENGTH_SHORT);
            if (webView != null) { probeAfterNav = true; probeStarted = false; webView.loadUrl(startOrigin + "/"); }
            else captureAndFinish();
        } catch (Exception e) { showToast("Cookie 注入失败：" + e.getMessage(), Toast.LENGTH_SHORT); }
    }
    private void finishWithDirectImportedCred(String token, String userId, String apiKey) {
        if (finished) return;
        finished = true;
        Intent data = new Intent();
        if (token != null && token.length() > 0) data.putExtra(RESULT_TOKEN, token);
        if (userId != null && userId.length() > 0) data.putExtra(RESULT_USER_ID, userId);
        if (apiKey != null && apiKey.length() > 0) { JSONArray arr = new JSONArray(); arr.put(apiKey); data.putExtra(RESULT_CAPTURED_KEYS, arr.toString()); }
        setResult(RESULT_OK, data); finish();
    }

    private void closePopupWindow() {
        // Closing/cancelling the authorize popup still snapshots the live
        // OAuth session before the popup WebView goes away.
        if (popupWebView != null && isOAuthKeepAliveHost(popupWebView.getUrl())) {
            saveOAuthOnly();
        }
        if (popupWebView != null) {
            try {
                popupWebView.stopLoading();
                if (popupWebView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) popupWebView.getParent()).removeView(popupWebView);
                }
                popupWebView.destroy();
            } catch (Exception ignored) {}
            popupWebView = null;
        }
        if (popupOverlay != null) {
            try {
                if (popupOverlay.getParent() instanceof ViewGroup) {
                    ((ViewGroup) popupOverlay.getParent()).removeView(popupOverlay);
                }
            } catch (Exception ignored) {}
            popupOverlay = null;
        }
        popupTitleView = null;
    }

    /** URL currently scheduled for auto-finish; fires only if the WebView is
     *  still on this exact URL when the delay elapses. */
    private String pendingFinishUrl = null;

    /** Paths that mean "still inside the login flow" — never auto-finish here.
     *  /oauth/* is the SPA callback route of classic New API frontends
     *  (AgentRouter code-verified): after GitHub redirects back there, the
     *  page still has to exchange the code via XHR — that XHR's response is
     *  what sets the session cookie. The old logic finished 600 ms after
     *  that page loaded, destroying the WebView mid-exchange, so no session
     *  ever landed and the app reported "no login state detected" for every
     *  GitHub-login station (real-device bug, v2.2.2). */
    private boolean isLoginFlowPath(String u) {
        if (u == null) return true;
        String p = "";
        try {
            Uri parsed = Uri.parse(u);
            String path = parsed.getPath();
            String frag = parsed.getFragment();
            p = ((path == null ? "" : path) + " " + (frag == null ? "" : frag)).toLowerCase(java.util.Locale.US);
        } catch (Exception ignored) {}
        return p.contains("/login") || p.contains("/sign-in") || p.contains("/signin")
                || p.contains("/sign-up") || p.contains("/signup")
                || p.contains("/register") || p.contains("/oauth") || p.contains("/auth/")
                || p.contains("/callback") || p.contains("/sso")
                || p.contains("/telegram") || p.contains("/tg-login") || p.contains("/tg-auth")
                || p.contains("/tg_login") || p.contains("/tg_auth");
    }


    private static final String QUICK_AUTH_CHECK_JS =
            "(function(__NONCE__,__URL__){var SINK=window.MuseProbeSink;var sent=false;"
            + "function done(ok){if(sent)return;sent=true;if(SINK){try{SINK.authCheck(__NONCE__,__URL__,!!ok);}catch(e){}}}"
            + "function sg(st,k){try{return st.getItem(k)||'';}catch(e){return '';}}"
            + "function pj(t){try{return JSON.parse(t);}catch(e){return null;}}"
            + "function walkAuth(o,d){if(!o||typeof o!=='object'||d>3)return false;"
            + "var tk=o.token||o.access_token||o.accessToken||o.auth_token||o.authToken||o.jwt||o.bearer||'';"
            + "if(typeof tk==='string'&&tk.length>=10)return true;"
            + "var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid||o.user_id||'');"
            + "if(uid!==''&&(o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined||o.points!==undefined||o.credits!==undefined))return true;"
            + "if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<24;i++){var v=o[ks[i]];if(typeof v==='string'&&v.length>=20&&/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(v))return true;if(v&&typeof v==='object'&&walkAuth(v,d+1))return true;}}return false;}"
            + "function scanStoreAuth(st){try{for(var i=0;i<st.length;i++){var k=st.key(i),v=sg(st,k);if(!v)continue;"
            + "if(/(?:^|[._-])(access_?token|auth_?token|token|bearer|jwt)$/i.test(k)&&v.length>=10&&v.charAt(0)!=='{'&&v.charAt(0)!=='[')return true;"
            + "if(/^eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}$/.test(v))return true;"
            + "var o=pj(v);if(o&&walkAuth(o,0))return true;}}catch(e){}return false;}"
            + "try{if(scanStoreAuth(localStorage)||scanStoreAuth(sessionStorage)){done(true);return;}}catch(e){}"
            + "function domLoggedIn(){try{if(document.querySelector('input[type=password]'))return false;"
            + "var bt=((document.body&&document.body.innerText)||'').replace(/\\s+/g,' ').trim();"
            + "if(bt.length<12)return false;"
            + "var hasStore=!!((document.cookie&&document.cookie.trim().length>0)||localStorage.length>0);"
            + "if(!hasStore)return false;"
            + "if(/请先登录|请登录|立即登录|账号登录|sign\\s*in\\s*to\\s*continue/i.test(bt)&&!/退出登录|登出|sign\\s*out|log\\s*out/i.test(bt))return false;"
            + "return /退出登录|登出|sign\\s*out|log\\s*out|(?:剩余|当前|可用)?积分|算力|余额|credits|balance|quota|个人中心|用户信息|api\\s*key/i.test(bt);}catch(e){return false;}}"
            + "function chk(p,m){return fetch(p,{method:m||'GET',credentials:'include'}).then(function(r){if(!(r.status>=200&&r.status<300))return false;return r.text().then(function(t){var j=pj(t);if(!j||typeof j!=='object')return false;"
            + "if(p==='/auth/status')return j.authenticated===true;"
            + "if(p==='/api/auth/session')return !!(j.user&&(j.user.id||j.user.email||j.user.name));"
            + "if(p==='/api/user/auth/refresh')return j.success===true&&!!(j.data&&j.data.access_token);"
            + "if(j.success===false)return false;"
            + "if(typeof j.code==='number'&&j.code!==0&&j.code!==200)return false;"
            + "return !!(j.id||j.uid||j.username||j.email||j.credits!==undefined||j.points!==undefined||(j.data&&(j.data.id||j.data.uid||j.data.username||j.data.email||j.data.quota!==undefined||j.data.balance!==undefined||j.data.credits!==undefined||j.data.points!==undefined)));});}).catch(function(){return false;});}"
            + "Promise.all([chk('/auth/status','GET'),chk('/api/user/self','GET'),chk('/api/user/auth/refresh','POST'),chk('/api/v1/auth/me','GET'),chk('/api/user/profile','GET'),chk('/api/auth/session','GET'),chk('/api/admin/user-info','GET')])"
            + ".then(function(arr){done(arr.some(Boolean)||domLoggedIn());}).catch(function(){done(domLoggedIn());});"
            + "setTimeout(function(){done(domLoggedIn());},4500);})";

    /** Login mode only: landing on a settled non-login page of the station
     *  host = login done. "Settled" = the same URL is still current 1.5 s
     *  later, so SPA post-login exchanges/redirects get to complete first.
     *  v4.0.20: if landed on bare homepage "/", verify actual auth state
     *  before closing (prevents premature close when /login redirects to
     *  a public home page like wududu.edu.kg). */
    private void maybeAutoFinish(final String u) {
        if (finished || !"login".equals(mode) || !startWasLogin || u == null) return;
        if (!sameOrigin(u) || isLoginFlowPath(u)) { pendingFinishUrl = null; return; }
        if (u.equals(pendingFinishUrl)) return; /* already scheduled */
        pendingFinishUrl = u;
        pendingFinishRetries = 0;
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (finished || webView == null) return;
                String now = webView.getUrl();
                if (u.equals(now) && sameOrigin(now) && !isLoginFlowPath(now)) {
                    try {
                        webView.evaluateJavascript(
                                QUICK_AUTH_CHECK_JS + "(" + JSONObject.quote(sessionNonce) + "," + JSONObject.quote(now) + ")", null);
                    } catch (Exception e) {
                        pendingFinishUrl = null;
                    }
                } else {
                    pendingFinishUrl = null;
                }
            }
        }, 1500);
    }

    private boolean sameOrigin(String u) {
        if (u == null || startOrigin.length() == 0) return false;
        return startOrigin.equals(MirrorNativeKit.originOfUrl(u));
    }

    private static String registrableDomain(String host) {
        if (host == null) return "";
        String h = host.trim().toLowerCase(java.util.Locale.US);
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        if (h.length() == 0) return "";
        if (h.indexOf(':') >= 0 || h.matches("^(\\d+\\.){3}\\d+$")) return h;
        String[] ps = h.split("\\.");
        if (ps.length <= 2) return h;
        String t2 = ps[ps.length - 2] + "." + ps[ps.length - 1];
        if ("com.cn".equals(t2) || "net.cn".equals(t2) || "org.cn".equals(t2)
                || "gov.cn".equals(t2) || "edu.cn".equals(t2) || "co.uk".equals(t2)
                || "org.uk".equals(t2) || "ac.uk".equals(t2) || "gov.uk".equals(t2)
                || "com.hk".equals(t2) || "com.tw".equals(t2) || "edu.tw".equals(t2) || "org.tw".equals(t2)
                || "co.jp".equals(t2) || "ne.jp".equals(t2) || "or.jp".equals(t2) || "ac.jp".equals(t2)
                || "com.au".equals(t2) || "net.au".equals(t2) || "org.au".equals(t2) || "co.nz".equals(t2)
                || "com.br".equals(t2) || "co.kr".equals(t2) || "or.kr".equals(t2) || "com.sg".equals(t2)
                || "com.my".equals(t2) || "co.th".equals(t2) || "com.vn".equals(t2) || "com.ph".equals(t2)
                || "com.pk".equals(t2) || "co.id".equals(t2) || "com.ar".equals(t2) || "com.co".equals(t2)
                || "com.pe".equals(t2) || "com.ua".equals(t2) || "com.pl".equals(t2) || "com.tr".equals(t2)
                || "com.mx".equals(t2) || "co.in".equals(t2) || "edu.kg".equals(t2)
                || "pages.dev".equals(t2) || "workers.dev".equals(t2) || "vercel.app".equals(t2)
                || "netlify.app".equals(t2) || "github.io".equals(t2) || "onrender.com".equals(t2)
                || "zeabur.app".equals(t2) || "hf.space".equals(t2) || "fly.dev".equals(t2) || "railway.app".equals(t2)) {
            return ps[ps.length - 3] + "." + t2;
        }
        return t2;
    }

    private boolean sameSiteHost(String u) {
        if (u == null || startHost.length() == 0) return false;
        if (sameOrigin(u)) return true;
        String h2 = MirrorNativeKit.hostOfUrl(u).toLowerCase(java.util.Locale.US);
        String h1 = startHost.toLowerCase(java.util.Locale.US);
        if (h2.length() == 0) return false;
        if (h1.equals(h2)) return true;
        return registrableDomain(h1).equals(registrableDomain(h2));
    }

    private void attachKeysExtras(Intent data) {
        if (savedKeyPageUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(savedKeyPageUrl)) {
            data.putExtra(RESULT_KEY_PAGE, savedKeyPageUrl);
        }
        if (!capturedKeys.isEmpty()) {
            JSONArray arr = new JSONArray();
            for (String k : capturedKeys) arr.put(k);
            data.putExtra(RESULT_CAPTURED_KEYS, arr.toString());
        }
    }

    private void captureKeysStorageAndFinish(final int resCode) {
        if (finished) return;
        final int effCode = (resCode == RESULT_OK || savedKeyPageUrl != null || !capturedKeys.isEmpty()) ? RESULT_OK : resCode;
        if (webView == null || !sameOrigin(webView.getUrl())) {
            finished = true;
            saveAcctCookiesIfNeeded();
            Intent out = new Intent();
            attachKeysExtras(out);
            setResult(effCode, out);
            finish();
            return;
        }
        final boolean[] doneFlag = new boolean[]{false};
        final Runnable fallback = new Runnable() {
            @Override public void run() {
                if (doneFlag[0] || finished) return;
                doneFlag[0] = true;
                finished = true;
                saveAcctCookiesIfNeeded();
                Intent out = new Intent();
                attachKeysExtras(out);
                setResult(effCode, out);
                finish();
            }
        };
        handler.postDelayed(fallback, 900);
        String js = "(function(){try{function ls(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}function ss(k){try{return sessionStorage.getItem(k)||'';}catch(e){return '';}}"
                + "var S={token:ls('auth_token')||ss('chatgpt2api.web-user.bearer.v1')||ss('auth_token'),refresh:ls('refresh_token')||ss('refresh_token'),userRaw:'',userId:'',bearer:'',snap:{}};"
                + "var tot=0;try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(!k)continue;var v=ls(k);"
                + "if(tot+k.length+v.length<120000){S.snap[k]=v;tot+=k.length+v.length;}"
                + "var o=null;try{o=JSON.parse(v);}catch(e){}"
                + "if(o&&typeof o==='object'){if(!S.userId&&o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1'&&(k==='auth_user'||k==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined)){S.userId=String(o.id);S.userRaw=v;}"
                + "var tk=o.token||o.access_token||'';if(tk&&!S.bearer)S.bearer=String(tk);}}}catch(e){}"
                + "if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user')||ss('auth_user')||ss('user');"
                + "S.bearer=S.token||ls('access_token')||ls('token')||ss('access_token')||ss('token')||S.bearer||'';"
                + "return JSON.stringify(S);}catch(e){return '';}})()";
        try {
            webView.evaluateJavascript(js, new ValueCallback<String>() {
                @Override public void onReceiveValue(String value) {
                    if (doneFlag[0] || finished) return;
                    doneFlag[0] = true;
                    handler.removeCallbacks(fallback);
                    finished = true;
                    saveAcctCookiesIfNeeded();
                    Intent data = new Intent();
                    try {
                        String raw = value;
                        if (raw != null && raw.length() >= 2 && raw.startsWith("\"")) {
                            raw = new JSONObject("{\"v\":" + raw + "}").getString("v");
                        }
                        if (raw != null && raw.length() > 2) {
                            JSONObject j = new JSONObject(raw);
                            String tok = j.optString("token", "");
                            if (tok.length() == 0) tok = j.optString("bearer", "");
                            String ref = j.optString("refresh", "");
                            String usr = j.optString("userRaw", "");
                            String uid = j.optString("userId", "");
                            if (tok.length() > 0) data.putExtra(RESULT_TOKEN, tok);
                            if (ref.length() > 0) data.putExtra(RESULT_REFRESH, ref);
                            if (usr.length() > 0) data.putExtra(RESULT_USER, usr);
                            if (uid.length() > 0) data.putExtra(RESULT_USER_ID, uid);
                            JSONObject snap = j.optJSONObject("snap");
                            if (snap != null && snap.length() > 0) {
                                data.putExtra(RESULT_LS_SNAP, snap.toString());
                            }
                        }
                    } catch (Exception ignored) {}
                    attachKeysExtras(data);
                    setResult(effCode, data);
                    finish();
                }
            });
        } catch (Exception e) {
            fallback.run();
        }
    }

    /**
     * v2.2.3: before the window closes, probe from inside the window itself.
     * Instead of guessing where a station keeps its login proof, run a
     * script in the station's own page context that (1) tries the read
     * endpoints of both API families with the window's credentials,
     * (2) scans ALL localStorage keys for token-like values and for the
     * user object the site's frontend stored, and (3) reports back
     * which transport worked plus the response bodies it already read —
     * v2.2.4: some New API forks (AgentRouter, bundle-verified) reject
     * session calls unless they also carry the header
     * "New-Api-User: <user id from the stored user object>" — the site's
     * own frontend sends it on every API call, so round 1 (no header)
     * 401s everywhere on such stations. When round 1 reads nothing, the
     * probe waits 1.5 s (the OAuth callback's session-exchange XHR may
     * still be landing), re-scans storage, and retries the data
     * endpoints with the user-id header attached (cookie first, then
     * Bearer). Each hit records whether the header was attached, so the
     * main page can show a granular failure line.
     * the main page consumes those for the first refresh, so a successful
     * login shows real data immediately. If the window is not on the
     * station origin (e.g. still on the OAuth provider), navigate to the
     * station root first and probe when it lands. If the probe never
     * reports (10 s), fall back to the pre-v2.2.3 token-only capture.
     */
    private void putLearnedExtras(Intent out) {
        if (out == null) return;
        if (learnedCkUrl != null) {
            out.putExtra(RESULT_CK_URL, learnedCkUrl);
            if (learnedCkSel != null) out.putExtra(RESULT_CK_BTN_SEL, learnedCkSel);
            if (learnedCkTxt != null) out.putExtra(RESULT_CK_BTN_TEXT, learnedCkTxt);
            if (learnedCkSteps != null) out.putExtra(RESULT_CK_STEPS, learnedCkSteps);
            if (learnedCkAnchor != null) out.putExtra(RESULT_CK_ANCHOR, learnedCkAnchor);
            if (learnedCkApi != null) out.putExtra(RESULT_CK_API, learnedCkApi);
            if (learnedCkFramePath != null) out.putExtra(RESULT_CK_FRAME_PATH, learnedCkFramePath);
            if (learnedAlreadyStrong) out.putExtra(RESULT_CK_ALREADY_STRONG, true);
        }
        if (pickedRegionJson != null) out.putExtra(RESULT_CK_REGION, pickedRegionJson);
        if (regionCleared) out.putExtra(RESULT_CK_REGION_CLEARED, true);
    }

    private void captureAndFinish() {
        if (finished || probeStarted || autoCkDone) return;
        if ("keys".equals(mode)) {
            captureKeysStorageAndFinish(RESULT_OK);
            return;
        }
        if (!"login".equals(mode) || webView == null || isOAuthKeepAliveHost(startOrigin) || isOAuthKeepAliveHost(webView.getUrl())) {
            saveAcctCookiesIfNeeded();
            finished = true;
            Intent out = new Intent();
            putLearnedExtras(out);
            setResult(RESULT_OK, out);
            finish();
            return;
        }
        if (!probeTimeoutScheduled) {
            probeTimeoutScheduled = true;
            handler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (!finished && !probeReported) legacyCaptureAndFinish();
                }
            }, 10000);
        }
        if (probeAfterNav) return; /* a probe navigation is already in flight */
        String cur = webView.getUrl();
        if (sameOrigin(cur)) {
            startProbe();
        } else if (startOrigin.length() > 0) {
            probeAfterNav = true;
            try { webView.loadUrl(startOrigin + "/"); }
            catch (Exception e) { legacyCaptureAndFinish(); }
        } else {
            legacyCaptureAndFinish();
        }
    }

    private void startProbe() {
        if (probeStarted || finished) return;
        probeStarted = true;
        try { webView.evaluateJavascript(PROBE_JS + "(" + JSONObject.quote(sessionNonce) + ")", null); }
        catch (Exception e) { legacyCaptureAndFinish(); }
    }

    private void finishWithProbe() {
        if (finished) return;
        finished = true;
        saveAcctCookiesIfNeeded();
        Intent data = new Intent();
        try {
            if (probeJson != null && probeJson.length() > 0) {
                JSONObject j = new JSONObject(probeJson);
                data.putExtra(RESULT_TOKEN, j.optString("token", ""));
                data.putExtra(RESULT_REFRESH, j.optString("refresh", ""));
                data.putExtra(RESULT_USER, j.optString("user", ""));
                data.putExtra(RESULT_USER_ID, j.optString("userId", ""));
                data.putExtra(RESULT_PROBE, probeJson);
            }
            if (detectedOAuthProvider != null && detectedOAuthProvider.length() > 0) data.putExtra(RESULT_OAUTH_PROVIDER, detectedOAuthProvider);
        } catch (Exception ignored) {
        }
        putLearnedExtras(data);
        setResult(RESULT_OK, data);
        finish();
    }

    /** Pre-v2.2.3 capture: read only the token keys the site stored. */
    private void legacyCaptureAndFinish() {
        if (finished) return;
        finished = true;
        saveAcctCookiesIfNeeded();
        if (webView == null) {
            setResult(RESULT_OK, new Intent());
            finish();
            return;
        }
        String js = "(function(){try{return JSON.stringify({"
                + "token:localStorage.getItem('auth_token')||sessionStorage.getItem('chatgpt2api.web-user.bearer.v1')||sessionStorage.getItem('auth_token')||localStorage.getItem('access_token')||sessionStorage.getItem('access_token')||'',"
                + "refresh:localStorage.getItem('refresh_token')||sessionStorage.getItem('refresh_token')||'',"
                + "user:localStorage.getItem('auth_user')||localStorage.getItem('user')||sessionStorage.getItem('auth_user')||''})}catch(e){return ''}})()";
        try {
            webView.evaluateJavascript(js, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    Intent data = new Intent();
                    try {
                        String raw = value;
                        if (raw != null && raw.length() >= 2 && raw.startsWith("\"")) {
                            raw = new JSONObject("{\"v\":" + raw + "}").getString("v");
                        }
                        if (raw != null && raw.length() > 0) {
                            JSONObject j = new JSONObject(raw);
                            data.putExtra(RESULT_TOKEN, j.optString("token", ""));
                            data.putExtra(RESULT_REFRESH, j.optString("refresh", ""));
                            data.putExtra(RESULT_USER, j.optString("user", ""));
                        }
                        if (detectedOAuthProvider != null && detectedOAuthProvider.length() > 0) data.putExtra(RESULT_OAUTH_PROVIDER, detectedOAuthProvider);
                    } catch (Exception ignored) {
                    }
                    putLearnedExtras(data);
                    setResult(RESULT_OK, data);
                    finish();
                }
            });
        } catch (Exception e) {
            setResult(RESULT_OK, new Intent());
            finish();
        }
    }

    /* The probe script. Constraint for test extraction: single quotes only,
       no backslashes, no double quotes inside the JS.
       v2.3.3: scan()'s user-object half is mirrored by
       MainActivity.WEBFETCH_SCAN_USER_JS (runs on every webFetch) —
       keep the two in sync. */
    // ==PROBE-JS-BEGIN==
    private static final String PROBE_JS =
            "(function(__NONCE__){var SINK=window.MuseProbeSink;var reported=false;"
            + "function report(o){if(reported)return;reported=true;if(SINK){try{SINK.report(__NONCE__,JSON.stringify(o));}catch(e){}}}"
            + "function sg(st,k){try{return st.getItem(k)||'';}catch(e){return '';}}"
            + "function ls(k){return sg(localStorage,k);}"
            + "function ss(k){return sg(sessionStorage,k);}"
            + "function pj(t){try{return JSON.parse(t);}catch(e){return null;}}"
            + "function isUserObj(o,k){if(!o||typeof o!=='object')return false;"
            + "if(k==='auth_user'||k==='user')return true;"
            + "return !!(o.username!==undefined||o.email!==undefined||o.role!==undefined||o.quota!==undefined||o.balance!==undefined||o.balance_points!==undefined||o.points!==undefined||o.credits!==undefined||o.aff_code!==undefined||o.display_name!==undefined);}"
            + "function walkJson(o,d,k,S){if(!o||typeof o!=='object'||d>3)return;"
            + "var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid!==undefined&&o.uid!==null&&o.uid!==''?o.uid:(o.user_id!==undefined&&o.user_id!==null&&o.user_id!==''?o.user_id:''));"
            + "if(!S.userId&&isUserObj(o,k)&&uid!==''){S.userId=String(uid);try{S.userRaw=JSON.stringify(o);}catch(e){}}"
            + "var tk=o.token||o.access_token||o.accessToken||o.auth_token||o.authToken||o.jwt||o.bearer||'';"
            + "if(typeof tk==='string'&&tk.length>=10&&!S.bearer)S.bearer=tk;"
            + "var rf=o.refresh_token||o.refreshToken||'';"
            + "if(typeof rf==='string'&&rf.length>=10&&!S.refresh)S.refresh=rf;"
            + "if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<30;i++){var ck=ks[i],cv=o[ck];"
            + "if(typeof cv==='string'&&cv.length>=20&&!S.bearer&&cv.indexOf('eyJ')===0&&cv.split('.').length===3)S.bearer=cv;"
            + "else if(cv&&typeof cv==='object')walkJson(cv,d+1,ck,S);}}}"
            + "function scanStore(st,S,collect){var keys=['auth_user','user'];try{for(var i=0;i<st.length;i++){var k=st.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}"
            + "var sz=0;for(var j=0;j<keys.length;j++){var k2=keys[j],v=sg(st,k2);if(!v)continue;"
            + "if(collect&&k2.length<=128&&v.length<=16384&&k2.indexOf('__wl_')!==0&&k2.indexOf('__jz')!==0&&k2.indexOf('__pw')!==0&&sz+k2.length+v.length<=65536){S.lsSnap[k2]=v;sz+=k2.length+v.length;}"
            + "if(!S.bearer&&(k2==='chatgpt2api.web-user.bearer.v1'||/(?:^|[._-])(access_?token|auth_?token|token|bearer|jwt)$/i.test(k2)||(v.indexOf('eyJ')===0&&v.split('.').length===3))&&v.length>=10&&v.charAt(0)!=='{'&&v.charAt(0)!=='['){S.bearer=v;}"
            + "var o=pj(v);if(o&&typeof o==='object')walkJson(o,0,k2,S);}}"
            + "function scan(){var S={token:ls('auth_token')||ss('chatgpt2api.web-user.bearer.v1')||ss('auth_token'),refresh:ls('refresh_token')||ss('refresh_token'),userRaw:'',userId:'',bearer:'',lsSnap:{}};"
            + "scanStore(localStorage,S,true);scanStore(sessionStorage,S,false);"
            + "if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user')||ss('auth_user')||ss('user');"
            + "S.bearer=S.token||ls('access_token')||ls('token')||ss('access_token')||ss('token')||S.bearer||'';"
            + "return S;}"
            + "var t0=new Date();t0.setHours(0,0,0,0);var dayStart=Math.floor(t0.getTime()/1000),nowS=Math.floor(Date.now()/1000);"
            + "var paths=['/api/status','/api/user/self','/api/log/self/stat?type=2&start_timestamp='+dayStart+'&end_timestamp='+nowS,'/api/v1/auth/me','/api/v1/usage/dashboard/stats','/auth/status','/api/user/profile','/api/admin/user-info','/api/user/check-in','/api/auth/session','/api/auth/me','/api/me'];"
            + "function isData(p){return p!=='/api/status';}"
            + "function pn(p){var i=p.indexOf('?');return i>=0?p.slice(0,i):p;}"
            + "function hitDataOk(x){if(!x||!isData(x.path)||!(x.status>=200&&x.status<300)||!x.body)return false;"
            + "var j=pj(x.body);if(!j||typeof j!=='object')return false;"
            + "if(x.path==='/auth/status')return j.authenticated===true;"
            + "if(x.path==='/api/auth/session')return !!(j.user&&(j.user.id||j.user.email||j.user.name));"
            + "if(j.success===false)return false;"
            + "if(typeof j.code==='number'&&j.code!==0&&j.code!==200)return false;"
            + "return true;}"
            + "function attempt(p,tok,uid){var h={};if(tok)h.Authorization='Bearer '+tok;if(uid){h['New-Api-User']=uid;h['Veloera-User']=uid;}"
            + "return fetch(p,{method:'GET',headers:h,credentials:'include'}).then(function(r){"
            + "return r.text().then(function(t){return{path:pn(p),full:p,status:r.status,body:(r.status>=200&&r.status<300)?t.slice(0,20000):'',auth:tok?'bearer':'cookie',uid:uid?1:0};});"
            + "}).catch(function(e){return{path:pn(p),full:p,status:0,body:'',auth:tok?'bearer':'cookie',uid:uid?1:0};});}"
            + "function tryNewApiRefresh(uid){var h={};if(uid){h['New-Api-User']=uid;h['Veloera-User']=uid;}"
            + "return fetch('/api/user/auth/refresh',{method:'POST',headers:h,credentials:'include'}).then(function(r){"
            + "if(!(r.status>=200&&r.status<300))return null;"
            + "return r.text().then(function(t){var j=pj(t);var b=(j&&j.data&&typeof j.data==='object')?j.data:j;"
            + "if(b&&typeof b.access_token==='string'&&b.access_token.length>=10){return{access_token:b.access_token,access_expires_at:b.access_expires_at||0,sid:(b.session&&b.session.sid)?String(b.session.sid):'',user:(b.user&&typeof b.user==='object')?b.user:null};}return null;});"
            + "}).catch(function(){return null;});}"
            + "function runAll(tok,uid){return Promise.all(paths.map(function(p){return attempt(p,tok,uid);}));}"
            + "function runData(tok,uid){return Promise.all(paths.filter(isData).map(function(p){return attempt(p,tok,uid);}));}"
            + "function dataOk(hits){return hits.some(hitDataOk);}"
            + "function merge(base,over){var map={};base.forEach(function(x){map[x.path]=x;});over.forEach(function(x){var old=map[x.path];if(!old||hitDataOk(x)||(!hitDataOk(old)&&x.status>=200&&x.status<300))map[x.path]=x;});return paths.map(function(p){return map[pn(p)];}).filter(function(x){return !!x;});}"
            + "var refBundle=null;"
            + "function finish(S,hits,round){var via='';hits.forEach(function(x){if(hitDataOk(x)){if(x.auth==='bearer')via='bearer';else if(!via)via='cookie';}});"
            + "var hasCk=false;try{hasCk=!!(document.cookie&&document.cookie.trim().length>0);}catch(e){}"
            + "report({token:S.token,refresh:S.refresh,user:S.userRaw,userId:S.userId,bearer:S.bearer,via:via,round:round,hasCookie:hasCk,url:String(location.href||''),refreshed:refBundle,hits:hits,lsSnap:S.lsSnap});}"
            + "function afterR1(S,h1){if(dataOk(h1)){finish(S,h1,1);return;}"
            + "var selfHit=h1.filter(function(x){return x.path==='/api/user/self';})[0];"
            + "var needRef=!!(selfHit&&(selfHit.status===401||selfHit.status===403));"
            + "var refP=needRef?tryNewApiRefresh(S.userId):Promise.resolve(null);"
            + "refP.then(function(rb){if(rb&&rb.access_token){refBundle=rb;var rUid=(rb.user&&rb.user.id)?String(rb.user.id):S.userId;if(rUid&&!S.userId)S.userId=rUid;if(rb.user&&!S.userRaw){try{S.userRaw=JSON.stringify(rb.user);}catch(e){}}"
            + "return Promise.all([attempt('/api/user/self',rb.access_token,rUid),attempt('/api/log/self/stat?type=2&start_timestamp='+dayStart+'&end_timestamp='+nowS,rb.access_token,rUid)]).then(function(hRef){var mRef=merge(h1,hRef);finish(S,mRef,1);});}"
            + "setTimeout(function(){var S2=scan();runData(S2.bearer||'',S2.userId).then(function(h2){var merged=merge(h1,h2);if(dataOk(merged)){finish(S2,merged,2);return;}"
            + "tryNewApiRefresh(S2.userId).then(function(rb2){if(rb2&&rb2.access_token){refBundle=rb2;var rUid2=(rb2.user&&rb2.user.id)?String(rb2.user.id):S2.userId;if(rUid2&&!S2.userId)S2.userId=rUid2;if(rb2.user&&!S2.userRaw){try{S2.userRaw=JSON.stringify(rb2.user);}catch(e){}}"
            + "return Promise.all([attempt('/api/user/self',rb2.access_token,rUid2),attempt('/api/log/self/stat?type=2&start_timestamp='+dayStart+'&end_timestamp='+nowS,rb2.access_token,rUid2)]).then(function(hRef2){finish(S2,merge(merged,hRef2),2);});}"
            + "if(!S2.bearer){finish(S2,merged,2);return;}"
            + "var failed=merged.filter(function(x){return isData(x.path)&&(x.status===401||x.status===403);});"
            + "Promise.all(failed.map(function(x){return attempt(x.full,S2.bearer,S2.userId);})).then(function(h3){finish(S2,merge(merged,h3),2);}).catch(function(){finish(S2,merged,2);});});}).catch(function(){finish(S2,h1,2);});},1300);});}"
            + "var S1=scan();runAll(S1.bearer||'',S1.userId).then(function(h1){afterR1(S1,h1);}).catch(function(){var Sx=scan();finish(Sx,[],0);});"
            + "setTimeout(function(){var Sx=scan();finish(Sx,[],0);},9000);})";
    // ==PROBE-JS-END==

    private void cancelAndFinish() {
        if (finished || autoCkDone) return;
        if ("keys".equals(mode)) {
            captureKeysStorageAndFinish(RESULT_CANCELED);
            return;
        }
        finished = true;
        // Cancel always snapshots the OAuth session first (the user may
        // have completed GitHub login but cancelled the station flow).
        saveOAuthOnly();
        if (!"login".equals(mode) || isOAuthKeepAliveHost(startOrigin) || (webView != null && isOAuthKeepAliveHost(webView.getUrl()))) {
            saveAcctCookiesIfNeeded();
        }
        Intent cancelOut = new Intent();
        if (detectedBanned) {
            cancelOut.putExtra(RESULT_BANNED, true);
            if (detectedBanReason != null && detectedBanReason.length() > 0) {
                cancelOut.putExtra(RESULT_BAN_REASON, detectedBanReason);
            }
        }
        if (learnedCkUrl != null || pickedRegionJson != null || regionCleared) {
            putLearnedExtras(cancelOut);
            setResult(RESULT_OK, cancelOut);
        } else {
            setResult(RESULT_CANCELED, cancelOut);
        }
        finish();
    }

    private void handleBackNavigation() {
        if (popupWebView != null) {
            if (popupWebView.canGoBack()) {
                popupWebView.goBack();
            } else {
                closePopupWindow();
            }
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            cancelAndFinish();
        }
    }

    @Override
    public void onBackPressed() {
        handleBackNavigation();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (popupWebView != null) {
            try { popupWebView.onResume(); } catch (Exception ignored) {}
        }
        if (webView != null) {
            try { webView.onResume(); } catch (Exception ignored) {}
        }
        if (pendingExternalBrowserImport && !finished) {
            pendingExternalBrowserImport = false;
            handler.postDelayed(new Runnable() {
                @Override public void run() { checkClipboardAutoImportAfterExternalBrowser(); }
            }, 320L);
        }
    }

    @Override
    protected void onPause() {
        if (popupWebView != null) {
            try { popupWebView.onPause(); } catch (Exception ignored) {}
        }
        if (webView != null) {
            try { webView.onPause(); } catch (Exception ignored) {}
        }
        if (isFinishing()) {
            // finish 前已同步存过快照，onPause 不再异步存一遍抢锁拉长回跳黑屏
        } else if (!"login".equals(mode) || isOAuthKeepAliveHost(startOrigin)) {
            saveAcctCookiesAsync();
        } else {
            // Backgrounding mid-OAuth (authorize page in main or popup
            // WebView): snapshot the OAuth session even though the station
            // slot must not be touched mid-flow.
            saveOAuthOnlyAsync();
        }
        super.onPause();
    }

    @Override
    public void finish() {
        super.finish();
        try { overridePendingTransition(R.anim.ios_pop_enter, R.anim.ios_pop_exit); } catch (Throwable ignore) {}
    }

    @Override
    protected void onDestroy() {
        // Last-resort snapshot before the WebViews are destroyed (covers
        // paths that finish without going through cancel/probe).
        // 异步落盘：同步加密写在主线程会拉长回跳黑屏（2026-12-26）。
        saveOAuthOnlyAsync();
        if (activeInstance == this) activeInstance = null;
        if (Build.VERSION.SDK_INT >= 33 && backInvokedCallback != null) {
            Api33BackHelper.unregister(this, backInvokedCallback);
            backInvokedCallback = null;
        }
        if (activeToast != null) { try { activeToast.cancel(); } catch (Exception ignored) {} activeToast = null; }
        handler.removeCallbacksAndMessages(null);
        closePopupWindow();
        if (webView != null) {
            try {
                webView.stopLoading();
                if (webView.getParent() instanceof ViewGroup) {
                    ((ViewGroup) webView.getParent()).removeView(webView);
                }
                webView.destroy();
            } catch (Exception ignored) {}
            webView = null;
        }
        super.onDestroy();
    }
}
