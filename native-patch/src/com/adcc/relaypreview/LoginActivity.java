package com.adcc.relaypreview;

import android.app.Activity;
import android.app.Dialog;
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
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.net.http.SslError;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.Toast;
import android.widget.LinearLayout;
import android.widget.ScrollView;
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

    private void saveAcctCookiesIfNeeded() {
        try {
            CookieManager.getInstance().flush();
            if (acctKey != null && acctKey.length() > 0 && startOrigin != null && startOrigin.length() > 0) {
                MainActivity.saveOriginCookieSnapshot(LoginActivity.this, startOrigin, acctKey);
            }
            MainActivity.saveOAuthCookieSnapshot(LoginActivity.this,
                    (acctKey != null && acctKey.length() > 0) ? acctKey : "__global__");
        } catch (Exception ignored) {}
    }

    private void saveAcctCookiesAsync() {
        final String ak = acctKey;
        final String orig = startOrigin;
        final android.content.Context appCtx = getApplicationContext();
        final String oauthAk = (ak != null && ak.length() > 0) ? ak : "__global__";
        if (ak == null || ak.length() == 0 || orig == null || orig.length() == 0) {
            new Thread(new Runnable() {
                @Override public void run() {
                    try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
                    try { MainActivity.saveOAuthCookieSnapshot(appCtx, oauthAk); } catch (Exception ignored) {}
                }
            }).start();
            return;
        }
        // R-10: capture the origin session generation now; if the account is
        // switched before the worker runs, the snapshot is discarded instead
        // of writing the new account's cookies into this account's slot.
        final long expectedGen = MainActivity.originSessionGeneration(orig);
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    MainActivity.saveOriginCookieSnapshotChecked(appCtx, orig, ak, expectedGen);
                } catch (Exception ignored) {}
                try {
                    MainActivity.saveOAuthCookieSnapshot(appCtx, oauthAk);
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
    public static final String RESULT_CK_API = "web_ck_api";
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
    private Dialog activeSheetDialog = null;
    private static final String DESKTOP_CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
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

    private String buildPickInitJson() {
        try {
            JSONObject o = new JSONObject();
            JSONArray arr = new JSONArray();
            for (int i = 0; i < markedSteps.size(); i++) arr.put(markedSteps.get(i));
            o.put("steps", arr);
            o.put("subMode", pickSubMode);
            o.put("dock", pickBarDock);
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
                if (src.optInt("needVisible", 0) == 1 || src.optBoolean("needVisible", false)) {
                    out.put("needVisible", 1);
                }
                return out.length() > 0 ? out : null;
            } catch (Exception ignored) {
                return null;
            }
        }

        @JavascriptInterface
        public void addStep(final String nonce, final String url, final String sel, final String txt) {
            addStepEx(nonce, url, sel, txt, "");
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
        public void picked(final String nonce, final String url, final String sel, final String txt) {
            pickedFull(nonce, url, sel, txt, "", "");
        }

        @JavascriptInterface
        public void pickedEx(final String nonce, final String url, final String sel, final String txt, final String stepsJson) {
            pickedFull(nonce, url, sel, txt, stepsJson, "");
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
        public void learnedCheckin(final String nonce, final String url, final String sel, final String txt,
                                   final String stepsJson, final String anchorJson, final String apiJson) {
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
    private static final String AUTOCK_JS =
            "(function(__NONCE__,H){if(window.__JZ_AUTOCK_ON__)return;window.__JZ_AUTOCK_ON__=1;var D=document,dn=0;"
            + "function ban(msg,ok){try{var b=D.getElementById('__jz_autock_ban');if(!b){b=D.createElement('div');b.id='__jz_autock_ban';b.style.cssText='position:fixed;left:12px;right:12px;top:10px;z-index:2147483647;padding:9px 14px;border-radius:12px;font-size:13px;font-weight:700;text-align:center;color:#fff;box-shadow:0 6px 20px rgba(0,0,0,.24);pointer-events:none;transition:background .2s ease;';(D.body||D.documentElement).appendChild(b);}b.style.background=ok?'#0e9f6e':'#0071e3';b.textContent=msg;}catch(e){}}"
            + "function rp(o){if(dn)return;dn=1;try{RelayAutoCkSink.done(__NONCE__,JSON.stringify(o||{}));}catch(e){}}"
            + "function vs(e){if(!e||e.nodeType!==1)return 0;var p=e,w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var isFix=0;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return 0;try{var s=w.getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return 0;if(s.position==='fixed')isFix=1;if(p===e&&s.pointerEvents==='none')return 0;}catch(ex){}if(p.tagName==='BODY')break;p=p.parentElement;}if(w.innerWidth>40){var r=e.getClientRects();if(!r||!r.length)return 0;var b=e.getBoundingClientRect();if(b.width<1||b.height<1)return 0;if(b.right<=0||b.left>=w.innerWidth)return 0;if(isFix&&(b.bottom<=0||b.top>=w.innerHeight))return 0;}return 1;}"
            + "function isDis(e){if(!e)return 0;if(e.disabled||e.getAttribute('aria-disabled')==='true')return 1;var cl=String((typeof e.className==='string'?e.className:(e.getAttribute&&e.getAttribute('class')))||'');if(/(?:^|\\s)(?:is-disabled|disabled|ant-btn-disabled|n-button--disabled|semi-button-disabled|el-button--disabled|btn-disabled)(?:\\s|$)/i.test(cl))return 1;try{var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;if(w.getComputedStyle(e).pointerEvents==='none')return 1;}catch(ex){}return 0;}"
            + "function safeClick(e){if(!e)return 0;try{e.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(ex1){try{e.scrollIntoView(true);}catch(ex2){}}var vw=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cx=0,cy=0;try{var b=e.getBoundingClientRect();cx=b.left+b.width/2;cy=b.top+b.height/2;}catch(ex3){}var needPtr=e.hasAttribute&&(e.hasAttribute('data-state')||e.hasAttribute('aria-haspopup')||/radix|headlessui/i.test(String(e.id||'')+' '+String(typeof e.className==='string'?e.className:'')));try{if(needPtr&&typeof vw.PointerEvent==='function'){e.dispatchEvent(new vw.PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1,isPrimary:true,pointerType:'touch'}));e.dispatchEvent(new vw.PointerEvent('pointerup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0,isPrimary:true,pointerType:'touch'}));}if(typeof e.click==='function'){e.click();}else{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0}));}return 1;}catch(ex4){try{e.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,view:vw}));return 1;}catch(ex5){return 0;}}}"
            + "function tx(e){return String(e&&(e.innerText||e.textContent||e.value||e.getAttribute('aria-label')||e.getAttribute('title'))||'').replace(/\\s+/g,' ').trim();}"
            + "function allDocs(){var out=[D];try{var ifs=D.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{var cd=ifs[i].contentDocument;if(cd&&cd.body&&out.indexOf(cd)<0)out.push(cd);}catch(e){}}}catch(e){}return out;}"
            + "function walkRoots(root,out){if(!root)return;out.push(root);try{var all=root.querySelectorAll('*');for(var i=0;i<all.length;i++)if(all[i].shadowRoot)walkRoots(all[i].shadowRoot,out);}catch(e){}}"
            + "function qaAll(sel){var out=[],ds=allDocs(),roots=[];for(var d=0;d<ds.length;d++)walkRoots(ds[d],roots);for(var i=0;i<roots.length;i++){try{var nl=roots[i].querySelectorAll(sel);for(var j=0;j<nl.length;j++)out.push(nl[j]);}catch(e){}}return out;}"
            + "function hasSkeleton(){var sk=qaAll('.ant-spin-spinning,.el-loading-mask,.n-spin-body,[aria-busy=true],[class*=skeleton i]');for(var i=0;i<sk.length;i++)if(vs(sk[i])){var b=sk[i].getBoundingClientRect();if(b.width>=60&&b.height>=40)return 1;}return 0;}"
            + "var scrollStage=0;"
            + "function tryScrollScan(){if(scrollStage>=3)return 0;var docH=(D.documentElement&&D.documentElement.scrollHeight)||0,vh=window.innerHeight||800;if(docH<=vh+120)return 0;scrollStage++;var y=scrollStage===1?Math.round(docH*0.42):(scrollStage===2?Math.round(docH*0.82):0);try{window.scrollTo(0,y);}catch(e){}return 1;}"
            + "var CH_SEL=\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey]\";"
            + "var CH_RE=/安全验证|请完成安全验证|安全校验|Turnstile\\s*token|请验证您是真人|请完成验证|人机验证|Verify you are human|Checking your browser/i;"
            + "var CH_ERR=/turnstile|captcha|安全验证|人机验证|请完成验证/i;"
            + "var LOAD_RE=/^(加载中|载入中|loading|正在加载|请稍候)[\\.…]*$/i;"
            + "var CL=/签到|领取|打卡|福利|补满|check[\\s-]?in|daily\\s?check|claim/i;"
            + "var ACT_EXACT=/^(立即签到|点击签到|马上签到|立即领取|领取额度|领取福利|补满额度|立即打卡|确认签到|claim\\s?now)$/i;"
            + "var EXACT=/^(签到|领取|打卡|立即领取|立即签到|点击签到|每日签到|马上签到|领取额度|领取福利|补满额度|每日打卡|check[\\s-]?in|claim|claim\\s?now)$/i;"
            + "var STRONG=/立即签到|点击签到|每日签到|马上签到|签到领|打卡签到|领取今日|领取奖励|立即领取|领取额度|每日打卡|check[\\s-]?in|claim\\s?now/i;"
            + "var AL=/已签到|已领取|已打卡|签到完成|已连续签到|明日再来|明天再来|今日已签|今日已领|已完成签到|已补满|额度已满|今日已满|无可领|无需领取|暂不可领|已领完|already.*check|claimed/i;"
            + "var OK=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|补满成功|已补满|补足成功|额度已发放|奖励已发放|发放成功|恭喜获得|check[\\s-]?in.*success|claimed.*success/i;"
            + "var BD=/退出|注销|删除|重置|logout|delete|说明|规则|记录|历史|日志|排行|新窗口|打开|加入|邀请|教程|文档|保存|修改|更新|编辑|取消|关闭|返回|设置/i;"
            + "var DEL_BD=/退出|注销|删除|logout|delete/i;"
            + "var SUB_P=/福利|活动|奖励|任务|积分|资产|钱包|余额|个人|账户|账号|中心|更多|菜单|功能|签到|其他|welfare|reward|bonus|activity|account|wallet|profile|more|menu/i;"
            + "var INTER_SEL='button,a,[role=button],[role=menuitem],[role=tab],[role=menuitemcheckbox],[role=menuitemradio],input[type=button],input[type=submit],.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,[class*=menu-item i],[class*=nav-item i],[class*=tab-item i]';"
            + "var PUB_SFX={'com.cn':1,'net.cn':1,'org.cn':1,'gov.cn':1,'edu.cn':1,'co.uk':1,'org.uk':1,'com.hk':1,'com.tw':1,'co.jp':1,'com.au':1,'pages.dev':1,'workers.dev':1,'vercel.app':1,'netlify.app':1,'github.io':1,'onrender.com':1,'zeabur.app':1,'hf.space':1,'fly.dev':1,'railway.app':1};"
            + "function regDom(h){h=String(h||'').toLowerCase().replace(/^\\[|\\]$/g,'');if(!h)return '';if(/^(\\d+\\.){3}\\d+$/.test(h)||h.indexOf(':')>=0)return h;var ps=h.split('.');if(ps.length<=2)return h;var t2=ps.slice(-2).join('.');return PUB_SFX[t2]?ps.slice(-3).join('.'):t2;}"
            + "function sameSiteHost(u){try{var pu=new URL(u,location.href);var h1=(location.hostname||'').toLowerCase(),h2=(pu.hostname||'').toLowerCase();if(!h1||!h2)return 0;if(h1===h2)return 1;return regDom(h1)===regDom(h2)?1:0;}catch(e){return 0;}}"
            + "function findFrameUrl(){var bad=/challenges\\.cloudflare|turnstile|hcaptcha|recaptcha|captcha|google\\.com|youtube|about:|javascript:/i;var ifs=D.querySelectorAll('iframe[src]');for(var i=0;i<ifs.length;i++){var src=String(ifs[i].src||ifs[i].getAttribute('src')||'').trim();if(/^https?:\\/\\//i.test(src)&&!bad.test(src)&&src!==location.href&&sameSiteHost(src)){var accessible=0;try{var cd=ifs[i].contentDocument;if(cd&&cd.body&&tx(cd.body).length>20)accessible=1;}catch(e){}if(!accessible)return src;}}var ls=D.querySelectorAll('a[href]');for(var j=0;j<ls.length;j++){var a=ls[j],at=tx(a),hr=String(a.href||'').trim();if(/^https?:\\/\\//i.test(hr)&&!bad.test(hr)&&hr!==location.href&&sameSiteHost(hr)&&/新窗口打开|在新窗口打开|open\\s+in\\s+new/i.test(at))return hr;}return '';}"
            + "function isLg(){if(/\\/(login|sign-?in|auth\\/)/i.test((location.pathname||'')+' '+(location.hash||'')))return 1;var pw=D.querySelector('input[type=password]');return !!(pw&&vs(pw));}"
            + "var chT0=0,chDone=0,chMs=0,chScr=0;"
            + "function cf(){var a=qaAll('input[name*=turnstile],textarea[name*=turnstile],input[name*=captcha-response],textarea[name*=captcha-response]');for(var i=0;i<a.length;i++)if(String(a[i].value||'').trim().length>=10)return 1;return 0;}"
            + "function chDom(){var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++)if(vs(c[i]))return 1;var dls=qaAll('[role=dialog],[class*=modal],[class*=dialog],[role=alert],[class*=toast],[class*=message]');for(var j=0;j<dls.length;j++){if(vs(dls[j])&&CH_RE.test(tx(dls[j])))return 1;}return 0;}"
            + "function scrollCh(){if(chScr)return;var c=qaAll(CH_SEL);for(var i=0;i<c.length;i++){if(vs(c[i])){chScr=1;try{c[i].scrollIntoView({block:'center',inline:'center'});}catch(e){}return;}}}"
            + "function ch(){var d=chDom(),tok=cf();if(d&&!chT0)chT0=Date.now();if(tok){if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}if(d){scrollCh();return 1;}if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}return 0;}"
            + "function inNav(e){if(!e)return 0;var r=String(e.getAttribute&&e.getAttribute('role')||'').toLowerCase();if(r==='menuitem'||r==='tab'||r==='menuitemcheckbox'||r==='menuitemradio')return 1;var cl=String(e.className||'');if(/menu-item|submenu-title|nav-item|navigation-item|navigation-sub-title|tab-item/i.test(cl))return 1;if(e.closest&&e.closest('nav,aside,header,[role=menu],[role=menubar],[role=tablist],.ant-menu,.el-menu,.n-menu,.semi-navigation,[class*=sidebar i],[class*=sidenav i],[class*=menu i],[class*=navbar i]'))return 1;try{var s0=tx(e).replace(/\\s+/g,'');if(!ACT_EXACT.test(s0)&&e.parentElement){var rc=e.getBoundingClientRect(),sibs=e.parentElement.children,sameRow=0;if(rc.top<240&&sibs&&sibs.length>=3&&sibs.length<=8){for(var si=0;si<sibs.length;si++){var sb=sibs[si];if(sb===e||!vs(sb))continue;var sr=sb.getBoundingClientRect();if(Math.abs(sr.top-rc.top)<14&&sr.width>24&&sr.height>18&&sr.height<68)sameRow++;}if(sameRow>=2)return 1;}}}catch(exN){}return 0;}"
            + "function elKey(e){if(!e)return '';return (e.tagName||'')+'|'+(e.id||'')+'|'+tx(e).slice(0,24)+'|'+(e.getAttribute&&e.getAttribute('href')||'');}"
            + "function normFuz(s){return String(s||'').toLowerCase().replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[\\s+\\-·•:：_]/g,'');}"
            + "function splitKw(s){return String(s||'').split(/[\\/|｜,，、\\n]+/).map(function(x){return x.trim();}).filter(Boolean);}"
            + "function elCtxText(e){if(!e||e.nodeType!==1)return '';var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var own=tx(e),cur=e.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var raw=tx(cur);if(own)raw=raw.split(own).join(' ').replace(/\\s+/g,' ').trim();if(raw&&raw.length>=2&&raw.length<=160)return raw.slice(0,90);cur=cur.parentElement;}return '';}"
            + "function ctxOverlap(a,b){var na=normFuz(a),nb=normFuz(b);if(!na||!nb)return 0;if(na.indexOf(nb)>=0||nb.indexOf(na)>=0)return 30;var hits=0,tot=0;for(var i=0;i+2<=nb.length&&tot<16;i+=2){tot++;if(na.indexOf(nb.substr(i,2))>=0)hits++;}return tot?(hits/tot>=0.45?22:(hits/tot>=0.25?12:0)):0;}"
            + "function posScore(e,pos){if(!e||!pos||typeof pos.rx!=='number'||typeof pos.ry!=='number')return {sc:0,dist:9};var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var docH=Math.max(vh,(e.ownerDocument&&e.ownerDocument.documentElement&&e.ownerDocument.documentElement.scrollHeight)||vh);var b=e.getBoundingClientRect();var ex=(b.left+b.width/2)/vw,ey=(b.top+b.height/2)/vh,epy=(b.top+b.height/2+(w.scrollY||0))/docH;var dy=pos.fix?Math.abs(ey-pos.ry):Math.min(Math.abs(ey-pos.ry),typeof pos.py==='number'?Math.abs(epy-pos.py):9);var dist=Math.sqrt(Math.pow(ex-pos.rx,2)+Math.pow(dy,2));var sc=dist<0.08?28:(dist<0.18?18:(dist<0.30?10:0));if(sc&&typeof pos.rw==='number'&&typeof pos.rh==='number'){if(Math.abs(b.width/vw-pos.rw)<0.12&&Math.abs(b.height/vh-pos.rh)<0.06)sc+=6;}return {sc:sc,dist:dist};}"
            + "function findByAnchor(anc,fallbackTxt,isStep){if(!anc&&!fallbackTxt)return null;var kws=splitKw((anc&&anc.kw)||'');if(!kws.length&&fallbackTxt)kws=splitKw(fallbackTxt);var wantCtx=(anc&&anc.ctx)||'';var wantPos=(anc&&anc.pos)||null;if(!kws.length&&!wantCtx&&!wantPos)return null;var cands=qaAll(INTER_SEL+',summary,li,div,span');var best=null,bestSc=0,bestBy='anchor',bestAl=null;for(var i=0;i<cands.length;i++){var e=cands[i];if(!vs(e))continue;var tag=e.tagName;if(tag==='DIV'||tag==='SPAN'||tag==='LI'){if(e.children.length>4)continue;var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var cur='';try{cur=w.getComputedStyle(e).cursor||'';}catch(ex){}if(cur!=='pointer'&&!e.querySelector('svg,i,img'))continue;}var t=tx(e);if(t.length>48)continue;if(DEL_BD.test(t.replace(/\\s+/g,'')))continue;var sc=0,hitKw=0,hitCtx=0;if(kws.length&&t){var nt=normFuz(t),tl=t.toLowerCase();for(var ki=0;ki<kws.length;ki++){var k=kws[ki],kl=k.toLowerCase(),nk=normFuz(k);if(tl===kl){sc=Math.max(sc,55);hitKw=1;}else if(tl.indexOf(kl)>=0){sc=Math.max(sc,44);hitKw=1;}else if(nk.length>=2&&nt.indexOf(nk)>=0){sc=Math.max(sc,36);hitKw=1;}}}if(wantCtx){var cs=ctxOverlap(elCtxText(e),wantCtx);if(cs){sc+=cs;hitCtx=1;}}var ps=wantPos?posScore(e,wantPos):{sc:0,dist:9};sc+=ps.sc;var ok=(hitKw&&sc>=36)||(hitCtx&&ps.sc>=18&&sc>=34)||(!kws.length&&ps.dist<=0.10&&ps.sc>=28);if(!ok)continue;if(!isStep&&(isDis(e)||AL.test(t.replace(/\\s+/g,'')))){if(!bestAl&&sc>=40)bestAl={e:e,t:t||'已签到'};continue;}if(sc>bestSc){bestSc=sc;best=e;bestBy=hitKw?(hitCtx||ps.sc>=18?'anchor':'kw'):(hitCtx?'anchor':'pos');}}if(best)return {e:best,t:tx(best)||(kws[0]||'anchor'),by:bestBy};if(bestAl)return {a:bestAl};if(!isStep&&wantPos&&!kws.length){try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800);var hit=D.elementFromPoint(wantPos.rx*vw,wantPos.ry*vh);if(hit&&hit.closest)hit=hit.closest('button,a,[role=button],[role=menuitem],[role=tab],input[type=button],input[type=submit]')||hit;if(hit&&vs(hit)&&!DEL_BD.test(tx(hit).replace(/\\s+/g,''))){var hcur='';try{hcur=window.getComputedStyle(hit).cursor||'';}catch(ex2){}if(hit.tagName==='BUTTON'||hit.tagName==='A'||hit.getAttribute('role')==='button'||hcur==='pointer'){if(isDis(hit)||AL.test(tx(hit).replace(/\\s+/g,'')))return {a:{e:hit,t:tx(hit)||'已签到'}};return {e:hit,t:tx(hit)||'pos-btn',by:'pos'};}}}catch(ex3){}}return null;}"
            + "function findStepEl(st){if(!st)return null;var ds=allDocs();if(st.sel){for(var i=0;i<ds.length;i++){try{var q=ds[i].querySelector(st.sel);if(q&&vs(q)){var qt=tx(q);var uniq=ds[i].querySelectorAll(st.sel).length===1;if(uniq||!st.text||!qt||qt.indexOf(st.text)>=0||st.text.indexOf(qt)>=0)return q;}}catch(e){}}}var mAnc=findByAnchor(st,st.text||'',1);if(mAnc&&mAnc.e)return mAnc.e;if(st.text){var best=null,bestL=999;var c1=qaAll(INTER_SEL+',summary,li');for(var j=0;j<c1.length;j++){var he=c1[j];if(!vs(he))continue;var ht=tx(he);if(!ht||ht.length>42)continue;if(ht===st.text||ht.indexOf(st.text)>=0){if(ht.length<bestL){bestL=ht.length;best=he;}}}if(best)return best;var c2=qaAll('div,span');for(var k=0;k<c2.length;k++){var de=c2[k];if(!vs(de)||de.children.length>3)continue;var dt=tx(de);if(dt&&dt.length<=32&&(dt===st.text||dt.indexOf(st.text)>=0)&&dt.length<bestL){bestL=dt.length;best=de;}}if(best)return best;}if(st.sel){for(var m=0;m<ds.length;m++){try{var q2=ds[m].querySelector(st.sel);if(q2&&vs(q2))return q2;}catch(e){}}}return null;}"
            + "var navd=0,clickedNavs={},expandedSubs={},subExpCnt=0,clickedDrawers={},drawerOpened=0;"
            + "function sc(){var ds=allDocs(),hasChNow=chDom()&&!cf();if(H&&H.sel){for(var di=0;di<ds.length;di++){try{var nl=ds[di].querySelectorAll(H.sel);var q=nl.length?nl[0]:null;if(q&&vs(q)){var qt=tx(q)||'';if(LOAD_RE.test(qt))return{c:null,a:null,loading:1};var qd=isDis(q);var normQt=qt.replace(/\\d+/g,'#'),normHt=String(H.text||'').replace(/\\d+/g,'#');var txtOk=(nl.length===1)||!H.text||!qt||qt.indexOf(H.text)>=0||normQt.indexOf(normHt)>=0||AL.test(qt);if(txtOk){if(AL.test(qt))return{c:null,a:{e:q,t:qt||H.text||'已签到'}};if(qd)return hasChNow?{c:null,a:null,waitCh:1}:{c:null,a:{e:q,t:qt||H.text||'已签到'}};if(!DEL_BD.test(qt.replace(/\\s+/g,'')))return{c:{e:q,t:qt||H.text||'custom',nav:0},a:null};}}}catch(e){}}}if(H&&H.text){var bH=null,bL=999,waitH=0;var c1=qaAll(INTER_SEL);for(var j=0;j<c1.length;j++){var he=c1[j];if(!vs(he))continue;var ht=tx(he);if(ht&&ht.length<=40&&ht.indexOf(H.text)>=0){if(AL.test(ht))return{c:null,a:{e:he,t:ht}};if(isDis(he)){if(hasChNow){waitH=1;continue;}return{c:null,a:{e:he,t:ht}};}if(ht.length<bL){bL=ht.length;bH={e:he,t:ht,nav:0};}}}if(bH)return{c:bH,a:null};if(waitH)return{c:null,a:null,waitCh:1};var c2=qaAll('div,span');for(var j2=0;j2<c2.length;j2++){var he2=c2[j2];if(!vs(he2)||he2.children.length>2)continue;var ht2=tx(he2);if(ht2&&ht2.length<=30&&ht2.indexOf(H.text)>=0&&!AL.test(ht2)&&!isDis(he2)&&ht2.length<bL){bL=ht2.length;bH={e:he2,t:ht2,nav:0};}}if(bH)return{c:bH,a:null};}if(H&&H.anchor){var ma=findByAnchor(H.anchor,H.text||'',0);if(ma&&ma.e)return{c:{e:ma.e,t:ma.t,nav:0},a:null};if(ma&&ma.a){if(hasChNow&&!AL.test(String(ma.a.t||'')))return{c:null,a:null,waitCh:1};return{c:null,a:ma.a};}}var es=qaAll(INTER_SEL),best=null,bestP=-1,a=null,waitAuto=0;for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e),s=t.replace(/\\s+/g,'');if(!s||s.length>36||BD.test(s))continue;var d=isDis(e);if(AL.test(s)){if(!a)a={e:e,t:t};continue;}if(d&&EXACT.test(s)){if(hasChNow){waitAuto=1;continue;}if(!a)a={e:e,t:t+'(已不可点)'};continue;}if(!d&&CL.test(s)){var hr=String(e.getAttribute&&e.getAttribute('href')||'');var isLink=(e.tagName==='A'&&hr&&hr!=='#'&&hr.indexOf('javascript:')!==0);var nav=(inNav(e)||isLink)?1:0;if(nav&&clickedNavs[elKey(e)])continue;var p=nav?20:(ACT_EXACT.test(s)?105:(EXACT.test(s)?90:(STRONG.test(s)?80:60)));if(p>bestP){bestP=p;best={e:e,t:t,nav:nav};}}}if(!best&&!a){var dvs=qaAll('div,span');for(var k=0;k<dvs.length;k++){var de=dvs[k];if(!vs(de)||de.children.length>2||inNav(de))continue;var dt=tx(de),w=dt.replace(/\\s+/g,'');if(!w||w.length>16||BD.test(w))continue;var dw=(de.ownerDocument&&de.ownerDocument.defaultView)||window;var cur='';try{cur=dw.getComputedStyle(de).cursor||'';}catch(ex){}if(cur!=='pointer'&&!EXACT.test(w))continue;if(AL.test(w)||isDis(de)){if(isDis(de)&&!AL.test(w)&&hasChNow){waitAuto=1;continue;}if(AL.test(w)||EXACT.test(w)){a={e:de,t:dt};break;}continue;}if(CL.test(w)){best={e:de,t:dt,nav:0};break;}}}return{c:best,a:a,waitCh:(!best&&!a&&waitAuto)?1:0};}"
            + "function tryExpandMenu(){if(subExpCnt<2){var subs=qaAll('[aria-expanded=false],[data-state=closed],.ant-menu-submenu-title,.el-sub-menu__title,.semi-navigation-sub-title,.n-submenu>.n-menu-item-content');for(var i=0;i<subs.length;i++){var se=subs[i];if(!vs(se))continue;var st=tx(se),ss=st.replace(/\\s+/g,'');if(!ss||ss.length>24||BD.test(ss)||!SUB_P.test(ss))continue;var sk=elKey(se);if(expandedSubs[sk])continue;expandedSubs[sk]=1;subExpCnt++;safeClick(se);return {kind:'sub',t:st};}}if(drawerOpened<2){var drs=qaAll('button[aria-label*=menu i],[role=button][aria-label*=menu i],button[aria-label*=菜单],[role=button][aria-label*=菜单],button[aria-label*=导航],[class*=hamburger i],[class*=menu-toggle i],[class*=menu-btn i],[class*=sidebar-toggle i],[class*=nav-toggle i],.semi-navigation-collapse-btn');for(var j=0;j<drs.length;j++){var de=drs[j];if(!vs(de)||isDis(de))continue;var dt=tx(de);if(dt&&BD.test(dt))continue;var dk='d:'+elKey(de)+':'+j;if(clickedDrawers[dk])continue;clickedDrawers[dk]=1;drawerOpened++;safeClick(de);return {kind:'drawer',t:dt||'菜单'};}var hBtns=qaAll('header button,header [role=button],header a,nav button,nav [role=button],[class*=header i] button,[class*=header i] [role=button],[class*=topbar i] button,[class*=navbar i] button,[class*=navbar i] [role=button]');for(var k=0;k<hBtns.length;k++){var hb=hBtns[k];if(!vs(hb)||isDis(hb))continue;var ht=tx(hb);if(ht&&!/^[☰≡]+$/.test(ht))continue;if(!ht&&!hb.querySelector('svg,i,img'))continue;var r=hb.getBoundingClientRect();var ww=((hb.ownerDocument&&hb.ownerDocument.defaultView)||window).innerWidth||390;if(r.width>=18&&r.width<=68&&r.height>=18&&r.height<=68&&r.top<100&&(r.left<140||r.right>ww-140)){var hk='h:'+Math.round(r.left)+':'+Math.round(r.top);if(clickedDrawers[hk])continue;clickedDrawers[hk]=1;drawerOpened++;safeClick(hb);return {kind:'drawer',t:'侧边菜单'};}}}return null;}"
            + "function pt(){var n=qaAll('[class*=toast],[class*=message],[class*=alert],[role=alert],[class*=notify],[class*=snack]'),o=[];for(var i=0;i<n.length;i++)if(vs(n[i])){var t=tx(n[i]);if(t)o.push(t);}return o.join(' · ');}"
            + "function mok(){var m=qaAll('[role=dialog] button,[class*=modal] button,[class*=dialog] button,[class*=popup] button');for(var i=0;i<m.length;i++){var b=m[i];if(!vs(b)||isDis(b))continue;if(/^(确认|确定|提交|继续|签到|立即签到|领取|验证|确认签到|confirm|submit|ok|verify)$/i.test(tx(b).replace(/\\s+/g,''))){safeClick(b);return 1;}}return 0;}"
            + "function snapAlKeys(){var m={},es=qaAll(INTER_SEL+',div,span');for(var i=0;i<es.length;i++){var e=es[i];if(!vs(e))continue;var t=tx(e);if(t&&t.length<=36&&AL.test(t.replace(/\\s+/g,'')))m[elKey(e)]=1;}return m;}"
            + "var clicked=0,clickAt=0,clicking=0,clickedEl=null,preAlKeys=null;"
            + "var net={ok:0,al:0,exp:0,err:'',chErr:0,hits:0,msg:'',amt:null,quota:null};"
            + "var IGN=/cdn-cgi\\/|sentry|analytics|collect|telemetry|heartbeat|ping|gtag|clarity/i;"
            + "var BADREQ=/\\/(logout|login|sign-?in|refresh|auth\\/|oauth|pay|order|delete|password|token|key|log|event|track|stat|profile|setting|upload|chat|completions|responses)/i;"
            + "var CKURL=/check[_-]?in|welfare|claim|reward|bonus|daily|clock|grant|qiandao|\\/sign(?:$|\\/|\\?|_in_reward)/i;"
            + "function pathQ(w,u){try{var pu=new URL(String(u||''),(w&&w.location&&w.location.href)||location.href);return (pu.pathname+pu.search).toLowerCase();}catch(e){return String(u||'').toLowerCase();}}"
            + "function eatNet(w,u,m,st,body){if(!clicked)return;var pq=pathQ(w,u),ml=String(m||'GET').toUpperCase();if(IGN.test(pq)||(BADREQ.test(pq)&&!CKURL.test(pq)))return;if(ml==='GET'&&!CKURL.test(pq))return;net.hits++;var j=null;try{j=JSON.parse(body||'');}catch(e){}var msg=(j&&(j.message||j.msg||(j.error&&j.error.message)))||'';var bStr=String(msg||body||'').slice(0,300);if(st===401||st===403){if(j||/unauth|login|登录|失效/i.test(bStr))net.exp=1;return;}if(st===409||/already|claimed|已签|已领|已补满|重复签到|明天再来|明日再来/i.test(bStr)){net.al=1;net.msg=msg;return;}if(CH_ERR.test(bStr)){net.chErr=1;return;}if(st>=200&&st<300){if(j&&(j.success===false||(typeof j.code==='number'&&j.code!==0))){net.err=msg||('错误码 '+j.code);return;}var d=(j&&j.data&&typeof j.data==='object')?j.data:(j||{});var hasAmt=false;var qk=['quota_awarded','quota'];for(var qi=0;qi<qk.length;qi++)if(d[qk[qi]]!=null&&isFinite(Number(d[qk[qi]]))){net.quota=Number(d[qk[qi]]);hasAmt=true;break;}if(net.quota==null){var ak=['amount','reward','bonus','granted','added','claimed_amount','credit'];for(var ai=0;ai<ak.length;ai++)if(d[ak[ai]]!=null&&isFinite(Number(d[ak[ai]]))){net.amt=Number(d[ak[ai]]);hasAmt=true;break;}}if(ml==='GET'&&!hasAmt&&!OK.test(bStr))return;if(CKURL.test(pq)||hasAmt||OK.test(bStr)){net.ok=1;net.msg=msg;}}}"
            + "function armWin(w){if(!w||w.__JZ_ACNET__)return;w.__JZ_ACNET__=1;try{var of=w.fetch;if(of)w.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'',m=(o&&o.method)||(i&&i.method)||'GET';return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){eatNet(w,u,m,r.status,t);});}catch(e){}return r;});};}catch(e){}try{var xo=w.XMLHttpRequest.prototype.open,xs=w.XMLHttpRequest.prototype.send;w.XMLHttpRequest.prototype.open=function(m,u){this.__am=m;this.__au=u;return xo.apply(this,arguments);};w.XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{eatNet(w,this.__au,this.__am,this.status,this.responseText||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}}"
            + "function armAll(){var ds=allDocs();for(var i=0;i<ds.length;i++){try{armWin(ds[i].defaultView);}catch(e){}}}"
            + "armAll();"
            + "var steps=(H&&Array.isArray(H.steps))?H.steps.slice(0,4):[];"
            + "var stKey='__jz_autock_st_'+__NONCE__,stepIdx=0,stepWait=0,stepTicks=0;"
            + "function readStepIdx(){var v=0;try{v=parseInt(sessionStorage.getItem(stKey)||'0',10)||0;}catch(e){}if(!v){try{var wn=String(window.name||'');if(wn.indexOf('__JZACST_:'+__NONCE__+':')===0)v=parseInt(wn.split(':')[2]||'0',10)||0;}catch(e){}}return v;}"
            + "function saveStepIdx(v){try{sessionStorage.setItem(stKey,String(v));}catch(e){}try{window.name='__JZACST_:'+__NONCE__+':'+v;}catch(e){}}"
            + "stepIdx=readStepIdx();"
            + "ban(steps.length?'正在按前置菜单步骤定位签到按钮…':'正在定位签到按钮并等待安全验证…',0);"
            + "var sc0=0,cfW=0,pc=0,preHits=0,ticks=0,chReadyTicks=0,chRetryClicks=0;"
            + "function loop(){if(dn)return;armAll();var t=pt(),h=clicked?OK.test(t):false,chPend=ch()||(CH_ERR.test(t)&&!cf()),tok=cf();"
            + "if(net.exp){ban('登录已失效，请重新登录',0);rp({needLogin:true,clicked:!!clicked,chPassed:!!chDone,chMs:chMs});return;}"
            + "if(!clicked&&!clicking&&hasSkeleton()&&ticks<8){ticks++;setTimeout(loop,650);return;}"
            + "if(!clicked&&!clicking&&stepIdx<steps.length&&stepTicks<28&&!chPend){stepTicks++;var curSt=steps[stepIdx],stEl=findStepEl(curSt);if(stEl){stepWait=0;stepIdx++;saveStepIdx(stepIdx);ban('正在展开菜单步骤 '+stepIdx+'/'+steps.length+(curSt.text?'「'+curSt.text+'」':'')+'…',0);safeClick(stEl);setTimeout(loop,900);return;}stepWait++;var sChk=sc();if(stepWait>=4&&((stepIdx+1<steps.length&&findStepEl(steps[stepIdx+1]))||(sChk.c&&!sChk.c.nav)||sChk.a)){stepIdx++;stepWait=0;saveStepIdx(stepIdx);setTimeout(loop,260);return;}if(stepWait<8){setTimeout(loop,600);return;}stepIdx++;stepWait=0;saveStepIdx(stepIdx);}"
            + "ticks++;"
            + "var s=sc();"
            + "var btnDis=!!(clicked&&clickedEl&&(!clickedEl.isConnected||isDis(clickedEl)));"
            + "var newAl=!!(s.a&&(!preAlKeys||!preAlKeys[elKey(s.a.e)]||btnDis));"
            + "if(clicked&&(net.ok||(h&&(Date.now()-clickAt>=650)))){var okTitle=chDone?'✓ 安全验证已通过 · 签到完成，即将自动返回核验余额…':'✓ 签到请求已提交成功 · 即将自动返回核验余额…';ban(okTitle,1);rp({ok:true,clicked:true,netOk:!!net.ok,successHint:!!h,btnDis:btnDis,netAmt:net.amt,netQuota:net.quota,chPassed:!!chDone,chMs:chMs,text:net.msg||t});return;}"
            + "if(net.al||(clicked&&newAl&&!chPend&&Date.now()-clickAt>=700)||(!clicked&&ticks>=6&&s.a&&!s.c&&!s.waitCh)){ban('✓ 页面显示今日已签 · 即将自动返回…',1);rp({ok:true,already:true,clicked:!!clicked,chPassed:!!chDone,chMs:chMs,text:net.msg||t||(s.a&&s.a.t)||''});return;}"
            + "if(clicked&&(net.chErr||CH_ERR.test(t))&&chRetryClicks<4&&Date.now()-clickAt>=1200){clicked=0;clicking=0;net.chErr=0;chReadyTicks=0;chRetryClicks++;ban('等待人机验证通过后自动重试签到…',0);setTimeout(loop,2400);return;}"
            + "if(clicked&&net.err&&!chPend&&!net.chErr){ban('签到返回提示：'+net.err+' · 可手动确认后点右上角返回',0);if(ticks<45){setTimeout(loop,1200);return;}}"
            + "if(chPend){if(!sc0){sc0=1;preHits=net.hits;}if(!clicked&&!clicking&&s.c&&!s.c.nav&&!s.waitCh){chReadyTicks++;if(chReadyTicks>=3){if(chT0&&!chDone){chDone=1;chMs=Date.now()-chT0;}chPend=0;}}if(chPend){ban(s.waitCh?'等待 Cloudflare 人机验证解锁签到按钮…':'正在等待安全验证自动通过，请稍候…',0);if(ticks<55)setTimeout(loop,1000);else ban('安全验证等待超时 · 可手动验证后点右上角「返回」',0);return;}}"
            + "if(!clicked&&!clicking&&s.waitCh){ban('等待人机验证解锁签到按钮…',0);if(ticks<55){setTimeout(loop,1000);return;}}"
            + "if(clicked&&(sc0||tok||net.chErr)){ban('✓ 安全验证已通过 · 正在提交签到…',1);cfW++;if(cfW>=2&&!pc&&net.hits<=preHits&&mok()){pc=1;}if(ticks<54){setTimeout(loop,1000);return;}}"
            + "if(clicked&&!pc&&Date.now()-clickAt>=1400&&net.hits<=preHits&&mok()){pc=1;setTimeout(loop,1000);return;}"
            + "if(!clicked&&!clicking&&s.c){if(s.c.nav&&navd<3){navd++;clickedNavs[elKey(s.c.e)]=1;ban('正在进入菜单「'+s.c.t+'」…',0);safeClick(s.c.e);setTimeout(loop,1250);return;}clicking=1;var targetEl=s.c.e,targetTxt=s.c.t;preAlKeys=snapAlKeys();ban('已定位「'+targetTxt+'」· 正在滚动并自动点击…',0);try{targetEl.scrollIntoView({behavior:'instant',block:'center',inline:'center'});}catch(e){try{targetEl.scrollIntoView(true);}catch(e2){}}setTimeout(function(){if(dn)return;net={ok:0,al:0,exp:0,err:'',chErr:0,hits:0,msg:'',amt:null,quota:null};clicked=1;clickAt=Date.now();clickedEl=targetEl;preHits=0;ban('已点击「'+targetTxt+'」· 等待签到响应与安全验证…',0);safeClick(targetEl);setTimeout(loop,950);},380);return;}"
            + "if(!clicked&&!clicking&&!s.c&&!s.a&&ticks>=2){var ex=tryExpandMenu();if(ex){ban(ex.kind==='drawer'?'正在展开侧边栏菜单…':'正在展开父菜单「'+ex.t+'」…',0);setTimeout(loop,850);return;}}"
            + "if(!clicked&&!clicking&&!s.c&&!s.a&&ticks>=4&&tryScrollScan()){ban('正在滚动扫描页面中的签到按钮…',0);setTimeout(loop,700);return;}"
            + "if(!clicked&&!clicking&&ticks>=2){var fu=findFrameUrl();var jk='__ac_j_'+__NONCE__;var jumped=0;try{jumped=sessionStorage.getItem(jk)==='1'?1:0;}catch(e){}if(fu&&!jumped){try{sessionStorage.setItem(jk,'1');}catch(e){}ban('检测到内嵌签到页，正在跳转…',0);location.href=fu;return;}}"
            + "if(!clicked&&isLg()&&ticks>=4){ban('检测到已跳转登录页，请先登录',0);rp({needLogin:true,clicked:false,chPassed:!!chDone,chMs:chMs});return;}"
            + "if(ticks<52){setTimeout(loop,950);return;}"
            + "ban('等待超时 · 可手动签到后点右上角「返回」',0);}setTimeout(loop,600);})";
    // ==AUTOCK-JS-END==

    private static final String STEP_REC_JS =
            "(function(__NONCE__){if(window.__jzStepRecOn)return;window.__jzStepRecOn=1;"
            + "window.__jzStepRec=window.__jzStepRec||[];window.__jzStepUrl=location.href;window.__jzLastClick=null;var learnedOnce=0;"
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
            + "function extractAnchor(el){var out={};if(!el||el.nodeType!==1)return out;var w=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var docH=Math.max(vh,(el.ownerDocument&&el.ownerDocument.documentElement&&el.ownerDocument.documentElement.scrollHeight)||vh);var b=el.getBoundingClientRect();var fix=0,p=el;while(p&&p.nodeType===1){try{var ps=w.getComputedStyle(p).position;if(ps==='fixed'||ps==='sticky'){fix=1;break;}}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}out.pos={rx:round3((b.left+b.width/2)/vw),ry:round3((b.top+b.height/2)/vh),rw:round3(b.width/vw),rh:round3(b.height/vh),py:round3((b.top+b.height/2+(w.scrollY||0))/docH),fix:fix};var own=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim();var kw=deriveKw(own);if(kw)out.kw=kw;var ctx='',cur=el.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var parts=[];var hds=cur.querySelectorAll('h1,h2,h3,h4,h5,h6,label,[class*=title i],[class*=head i],[class*=label i]');for(var hi=0;hi<hds.length&&parts.length<3;hi++){if(hds[hi]===el||el.contains(hds[hi]))continue;var ht=String(hds[hi].innerText||hds[hi].textContent||'').replace(/\\s+/g,' ').trim();if(ht&&ht!==own&&ht.length<=36&&parts.indexOf(ht)<0)parts.push(ht);}if(!parts.length){var rawC=String(cur.innerText||cur.textContent||'').replace(/\\s+/g,' ').trim();if(own)rawC=rawC.split(own).join(' ').replace(/\\s+/g,' ').trim();if(rawC&&rawC.length>=2&&rawC.length<=120)parts.push(rawC.slice(0,70));}if(parts.length){ctx=parts.join(' ').replace(/\\s+/g,' ').trim().slice(0,70);break;}cur=cur.parentElement;}if(ctx)out.ctx=ctx;return out;}"
            + "window.__jzExtractAnchor=extractAnchor;"
            + "function recClick(w,e){if(window.__ckPickOn)return;syncUrl();var el=findRecEl(w,e.target);if(!el)return;"
            + "var sel=buildSel(el);var txt=String(el.innerText||el.textContent||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim().slice(0,32);"
            + "var anc=extractAnchor(el);"
            + "if(!sel&&!txt&&!anc.pos)return;var now=Date.now(),arr=window.__jzStepRec;"
            + "var pre=[];for(var pi=0;pi<arr.length&&pre.length<4;pi++){var ps=arr[pi];if(ps&&ps.url===location.href&&now-(ps.ts||0)<=120000&&ps.sel!==sel)pre.push({sel:ps.sel||'',text:ps.text||'',ctx:ps.ctx||'',pos:ps.pos||null});}"
            + "window.__jzLastClick={sel:sel,text:txt,anc:anc,url:location.href,ts:now,preSteps:pre};"
            + "var last=arr.length?arr[arr.length-1]:null;"
            + "if(last&&last.sel===sel&&last.url===location.href){last.ts=now;if(txt&&!last.text)last.text=txt;if(anc.ctx)last.ctx=anc.ctx;if(anc.pos)last.pos=anc.pos;return;}"
            + "arr.push({sel:sel,text:txt,ctx:anc.ctx||'',pos:anc.pos||null,url:location.href,ts:now});if(arr.length>4)arr.shift();}"
            + "var L_BAD=/\\/(logout|login|sign-?in|refresh|auth\\/|oauth|pay|order|delete|password|token|key|log|event|track|stat|profile|setting|upload|chat|completions|responses)/i;"
            + "var L_CK=/check[_-]?in|welfare|claim|reward|bonus|daily|clock|grant|qiandao|\\/sign(?:$|\\/|\\?|_in_reward)/i;"
            + "var L_CAP=/turnstile|captcha|cf_token|g-recaptcha|h-captcha/i;"
            + "var L_OK=/签到成功|领取成功|打卡成功|成功签到|成功领取|已到账|补满成功|already|claimed|已签到|已领取/i;"
            + "function onBrowseNet(w,u,m,st,body,rb,ct){if(learnedOnce||window.__ckPickOn||!__NONCE__)return;var lc=window.__jzLastClick;if(!lc||Date.now()-lc.ts>8000)return;var ml=String(m||'GET').toUpperCase();if(ml==='GET')return;var au='',pq='';try{var pu=new URL(String(u||''),(w&&w.location&&w.location.href)||location.href);au=pu.href;pq=(pu.pathname+pu.search).toLowerCase();}catch(e){return;}if(!/^https?:\\/\\//i.test(au))return;if(L_BAD.test(pq)&&!L_CK.test(pq))return;var j=null;try{j=JSON.parse(body||'');}catch(e){}var msg=(j&&(j.message||j.msg||(j.error&&j.error.message)))||'';var bStr=String(msg||body||'').slice(0,300);var isHit=(st===409&&/already|claimed|已签|已领/i.test(bStr))||(st>=200&&st<300&&!(j&&(j.success===false||(typeof j.code==='number'&&j.code!==0)))&&(L_CK.test(pq)||L_OK.test(bStr)));if(!isHit)return;learnedOnce=1;var hasCap=!!document.querySelector(\"iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey]\");var bs=typeof rb==='string'?rb.slice(0,500):'';var apiStr=(!hasCap&&L_CK.test(pq)&&!L_CAP.test(pq)&&!L_CAP.test(bs))?JSON.stringify({url:au,method:ml,body:bs,ct:ct||''}):'';try{RelayPickSink.learnedCheckin(__NONCE__,lc.url,lc.sel,lc.text,lc.preSteps&&lc.preSteps.length?JSON.stringify(lc.preSteps):'',JSON.stringify(lc.anc||{}),apiStr);}catch(e){}}"
            + "function attachRec(w){if(!w||w.__jzRecAtt)return;w.__jzRecAtt=1;try{w.addEventListener('click',function(e){recClick(w,e);},true);}catch(e){}try{var of=w.fetch;if(of)w.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'',m=(o&&o.method)||(i&&i.method)||'GET',rb=(o&&typeof o.body==='string')?o.body:'',ct='';try{if(o&&o.headers){if(typeof o.headers.get==='function')ct=o.headers.get('content-type')||'';else ct=o.headers['Content-Type']||o.headers['content-type']||'';}}catch(e){}return of.apply(this,arguments).then(function(r){try{r.clone().text().then(function(t){onBrowseNet(w,u,m,r.status,t,rb,ct);});}catch(e){}return r;});};}catch(e){}try{var xo=w.XMLHttpRequest.prototype.open,xs=w.XMLHttpRequest.prototype.send,xh=w.XMLHttpRequest.prototype.setRequestHeader;w.XMLHttpRequest.prototype.open=function(m,u){this.__lm=m;this.__lu=u;this.__lct='';return xo.apply(this,arguments);};w.XMLHttpRequest.prototype.setRequestHeader=function(k,v){if(String(k||'').toLowerCase()==='content-type')this.__lct=String(v||'');return xh.apply(this,arguments);};w.XMLHttpRequest.prototype.send=function(b){var rb=typeof b==='string'?b:'';this.addEventListener('load',function(){try{onBrowseNet(w,this.__lu,this.__lm,this.status,this.responseText||'',rb,this.__lct);}catch(e){}});return xs.apply(this,arguments);};}catch(e){}}"
            + "attachRec(window);"
            + "try{var ifs=document.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow&&ifs[i].contentDocument)attachRec(ifs[i].contentWindow);}catch(e){}}}catch(e){}"
            + "})";

    private static final String PICK_ON_JS =
            "(function(__NONCE__,INIT){"
            + "var D=document,NUMS=['①','②','③','④'];"
            + "var steps=(INIT&&Array.isArray(INIT.steps))?INIT.steps.slice(0,4):[];"
            + "var subMode=(INIT&&(INIT.subMode==='step'||INIT.subMode==='final'))?INIT.subMode:'final';"
            + "var dockPos=(INIT&&INIT.dock==='top')?'top':'bottom';"
            + "if(steps.length>=4)subMode='final';"
            + "var lastPickTs=0,pendingFinal=null;"
            + "function rmBar(){try{var b=D.getElementById('__jz_pick_bar');if(b)b.remove();var b2=D.getElementById('__jz_pick_ban');if(b2)b2.remove();}catch(e){}}"
            + "function rmPickBox(){try{var bx=D.getElementById('__jz_pick_box');if(bx)bx.remove();}catch(e){}}"
            + "function showPickBox(el,color){try{rmPickBox();if(!el||el.nodeType!==1)return;var r=el.getBoundingClientRect();if(r.width<2||r.height<2)return;var bx=D.createElement('div');bx.id='__jz_pick_box';bx.style.cssText='position:fixed;pointer-events:none;z-index:2147483646;box-sizing:border-box;left:'+(r.left-3)+'px;top:'+(r.top-3)+'px;width:'+(r.width+6)+'px;height:'+(r.height+6)+'px;border:3px solid '+(color||'#10b981')+';border-radius:10px;background:rgba(16,185,129,.16);box-shadow:0 0 0 4px rgba(16,185,129,.35);';(D.body||D.documentElement).appendChild(bx);}catch(e){}}"
            + "function syncPickBox(){try{if(pendingFinal&&pendingFinal.el)showPickBox(pendingFinal.el,'#10b981');}catch(e){}}"
            + "function clrPendingHighlight(){rmPickBox();try{if(pendingFinal&&pendingFinal.el){pendingFinal.el.style.outline='';pendingFinal.el.style.outlineOffset='';pendingFinal.el.style.boxShadow='';}}catch(e){}}"
            + "function escAttr(v){return String(v||'').replace(/\\\\/g,'\\\\\\\\').replace(/\"/g,'\\\\\"');}"
            + "var DYN_ID=/^(el-id-|radix-|headlessui-|rc-|n-\\d|react-|ember|mui-|chakra-|downshift-|headless)|[0-9a-f]{8,}|\\d{4,}$/i;"
            + "function goodId(id){return !!(id&&/^[A-Za-z_][A-Za-z0-9_-]{0,60}$/.test(id)&&!DYN_ID.test(id));}"
            + "function buildSel(el){if(window.__jzBuildSel)return window.__jzBuildSel(el);if(!el||el.nodeType!==1)return '';var doc=el.ownerDocument||document;"
            + "if(goodId(el.id)){try{if(doc.querySelectorAll('#'+el.id).length===1)return '#'+el.id;}catch(e){}}"
            + "var tid=el.getAttribute&&el.getAttribute('data-testid');if(tid&&tid.length<=48&&!/[\\r\\n\"\\]]/.test(tid)){var s1='[data-testid=\"'+escAttr(tid)+'\"]';try{if(doc.querySelectorAll(s1).length===1)return s1;}catch(e){}}"
            + "var al=el.getAttribute&&el.getAttribute('aria-label');if(al&&al.length>=1&&al.length<=36&&!/[\\r\\n\"\\]]/.test(al)){var s2=el.tagName.toLowerCase()+'[aria-label=\"'+escAttr(al)+'\"]';try{if(doc.querySelectorAll(s2).length===1)return s2;}catch(e){}}"
            + "if(el.tagName==='A'){var hr=el.getAttribute&&el.getAttribute('href');if(hr&&hr.length>1&&hr.length<=80&&hr!=='#'&&hr.indexOf('javascript:')!==0&&!/[\\r\\n\"\\]]/.test(hr)){var s3='a[href=\"'+escAttr(hr)+'\"]';try{if(doc.querySelectorAll(s3).length===1)return s3;}catch(e){}}}"
            + "var p=[],c=el;for(var d=0;d<10&&c&&c.nodeType===1;d++){var tag=c.tagName.toLowerCase();if(d>0&&goodId(c.id)){try{if(doc.querySelectorAll('#'+c.id).length===1){p.unshift('#'+c.id);break;}}catch(e){}}"
            + "var ix=1,sib=c;while((sib=sib.previousElementSibling)){if(sib.tagName===c.tagName)ix++;}"
            + "p.unshift(tag+':nth-of-type('+ix+')');var cand=p.join('>');if(d>=2){try{if(doc.querySelectorAll(cand).length===1)return cand;}catch(e){}}"
            + "c=c.parentElement;if(!c||c.tagName==='BODY'||c.tagName==='HTML')break;}return p.join('>');}"
            + "function round3(n){return Math.round(Math.max(0,Math.min(1,n||0))*1000)/1000;}"
            + "function deriveKw(t){t=String(t||'').replace(/\\s+/g,' ').trim();if(!t)return '';var stripped=t.replace(/[\\(（\\[【][^\\)）\\]】]{0,20}[\\)）\\]】]/g,'').replace(/[$¥€£]?\\s*\\d+(?:\\.\\d+)?\\s*(?:天|次|元|刀|分|%|usd|cny|days?)?/gi,'').replace(/[+\\-·•:：]/g,' ').replace(/\\s+/g,' ').trim();if(stripped.length>=2&&stripped.length<=20)return stripped;return t.slice(0,20);}"
            + "function extractAnchor(el){if(window.__jzExtractAnchor)return window.__jzExtractAnchor(el);var out={};if(!el||el.nodeType!==1)return out;var w=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var vw=Math.max(1,w.innerWidth||390),vh=Math.max(1,w.innerHeight||800);var docH=Math.max(vh,(el.ownerDocument&&el.ownerDocument.documentElement&&el.ownerDocument.documentElement.scrollHeight)||vh);var b=el.getBoundingClientRect();var fix=0,p=el;while(p&&p.nodeType===1){try{var ps=w.getComputedStyle(p).position;if(ps==='fixed'||ps==='sticky'){fix=1;break;}}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}out.pos={rx:round3((b.left+b.width/2)/vw),ry:round3((b.top+b.height/2)/vh),rw:round3(b.width/vw),rh:round3(b.height/vh),py:round3((b.top+b.height/2+(w.scrollY||0))/docH),fix:fix};var own=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim();var kw=deriveKw(own);if(kw)out.kw=kw;var ctx='',cur=el.parentElement;for(var up=0;up<4&&cur&&cur.nodeType===1&&cur.tagName!=='BODY';up++){var cr=cur.getBoundingClientRect();if(cr.width*cr.height>vw*vh*0.5)break;var parts=[];var hds=cur.querySelectorAll('h1,h2,h3,h4,h5,h6,label,[class*=title i],[class*=head i],[class*=label i]');for(var hi=0;hi<hds.length&&parts.length<3;hi++){if(hds[hi]===el||el.contains(hds[hi]))continue;var ht=String(hds[hi].innerText||hds[hi].textContent||'').replace(/\\s+/g,' ').trim();if(ht&&ht!==own&&ht.length<=36&&parts.indexOf(ht)<0)parts.push(ht);}if(!parts.length){var rawC=String(cur.innerText||cur.textContent||'').replace(/\\s+/g,' ').trim();if(own)rawC=rawC.split(own).join(' ').replace(/\\s+/g,' ').trim();if(rawC&&rawC.length>=2&&rawC.length<=120)parts.push(rawC.slice(0,70));}if(parts.length){ctx=parts.join(' ').replace(/\\s+/g,' ').trim().slice(0,70);break;}cur=cur.parentElement;}if(ctx)out.ctx=ctx;return out;}"
            + "function stepLabel(it){return (it&&(it.text||it.kw||it.ctx||it.sel))||'菜单项';}"
            + "function renderBar(doneMsg){try{var bar=D.getElementById('__jz_pick_bar');"
            + "if(!bar){bar=D.createElement('div');bar.id='__jz_pick_bar';(D.body||D.documentElement).appendChild(bar);}"
            + "var posCss=dockPos==='top'?'top:8px;bottom:auto;':'bottom:10px;top:auto;';"
            + "bar.style.cssText='box-sizing:border-box;position:fixed;left:8px;right:8px;'+posCss+'z-index:2147483647;margin:0;width:auto;max-width:none;background:rgba(15,23,42,.96);color:#f8fafc;border-radius:14px;padding:8px 10px;box-shadow:0 8px 24px rgba(0,0,0,.45);font-family:system-ui,-apple-system,sans-serif;border:1px solid rgba(148,163,184,.3);backdrop-filter:blur(8px);text-align:left;line-height:1.35;';"
            + "if(doneMsg){bar.style.background='#059669';bar.innerHTML='<div style=\"box-sizing:border-box;margin:0;padding:2px 0;font-size:13px;font-weight:700;text-align:center;color:#fff;\">'+doneMsg.replace(/</g,'&lt;')+'</div>';return;}"
            + "bar.innerHTML='';"
            + "var head=D.createElement('div');head.style.cssText='box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 6px 0;padding:0;';"
            + "var info=D.createElement('div');info.style.cssText='box-sizing:border-box;flex:1 1 auto;min-width:0;margin:0;padding:0;font-size:11.5px;line-height:1.35;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';"
            + "var dkBtn=D.createElement('button');dkBtn.type='button';dkBtn.textContent=dockPos==='top'?'↓置底':'↑置顶';"
            + "dkBtn.style.cssText='box-sizing:border-box;flex:0 0 auto;margin:0;width:auto;min-width:0;height:24px;padding:0 7px;border-radius:7px;font-size:11px;font-weight:700;color:#cbd5e1;background:rgba(148,163,184,.2);border:1px solid rgba(148,163,184,.3);white-space:nowrap;cursor:pointer;';"
            + "dkBtn.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();dockPos=(dockPos==='top'?'bottom':'top');try{RelayPickSink.setDock(__NONCE__,dockPos);}catch(e){}renderBar();},false);"
            + "if(pendingFinal){"
            + "var pf=pendingFinal,pp=pf.anc&&pf.anc.pos;var posTag=pp?('位置('+Math.round(pp.rx*100)+'%,'+Math.round(pp.ry*100)+'%)'):'';"
            + "var chNote=pf.hasCh?' · 含人机验证(自动可见签到)':'';"
            + "info.textContent='已定位：'+(pf.txt?('「'+pf.txt.slice(0,10)+'」'):'图标钮')+(posTag?(' · '+posTag):'')+chNote;"
            + "head.appendChild(info);head.appendChild(dkBtn);bar.appendChild(head);"
            + "var kwIn=D.createElement('input');kwIn.id='__jz_kw_in';kwIn.type='text';kwIn.maxLength=48;kwIn.value=(pf.anc&&pf.anc.kw)||pf.txt||'';kwIn.placeholder='按钮文字/关键词（已签后可手改为「立即签到」）';"
            + "kwIn.style.cssText='box-sizing:border-box;display:block;width:100%;height:32px;margin:0 0 6px 0;padding:0 10px;border-radius:8px;border:1px solid rgba(148,163,184,.45);background:rgba(30,41,59,.95);color:#f8fafc;font-size:12px;outline:none;';"
            + "bar.appendChild(kwIn);"
            + "var optRow=D.createElement('div');optRow.style.cssText='box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:6px;margin:0 0 6px 0;padding:0;';"
            + "var txtOnlyBtn=D.createElement('button');txtOnlyBtn.type='button';"
            + "function syncTxtOnlyBtn(){txtOnlyBtn.textContent=(pf.textOnly?'✓ ':'○ ')+'仅按文字绑定（防选择器失效）';txtOnlyBtn.style.cssText='box-sizing:border-box;flex:1 1 auto;margin:0;height:26px;padding:0 8px;border-radius:7px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:'+(pf.textOnly?'#34d399':'#cbd5e1')+';background:'+(pf.textOnly?'rgba(16,185,129,.18)':'rgba(148,163,184,.14)')+';border:1px solid '+(pf.textOnly?'rgba(52,211,153,.55)':'rgba(148,163,184,.28)')+';';}"
            + "syncTxtOnlyBtn();"
            + "txtOnlyBtn.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();pf.textOnly=!pf.textOnly;syncTxtOnlyBtn();},false);"
            + "optRow.appendChild(txtOnlyBtn);bar.appendChild(optRow);"
            + "var cfRow=D.createElement('div');cfRow.style.cssText='box-sizing:border-box;display:flex;gap:6px;align-items:center;margin:0;padding:0;';"
            + "function mkCfBtn(txt,bg,grow,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='box-sizing:border-box;flex:'+(grow?'1.3 1 0':'0.8 1 0')+';margin:0;width:auto;min-width:0;height:34px;padding:0 8px;border-radius:9px;font-size:12px;font-weight:700;color:#fff;white-space:nowrap;cursor:pointer;border:1px solid rgba(255,255,255,.22);background:'+bg+';';b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();fn();},false);return b;}"
            + "cfRow.appendChild(mkCfBtn('重选','rgba(100,116,139,.7)',false,function(){clrPendingHighlight();pendingFinal=null;renderBar();}));"
            + "cfRow.appendChild(mkCfBtn('✓ 确认保存'+(pf.outSteps.length?('（含'+pf.outSteps.length+'步）'):''),'#059669',true,function(){var kwVal=(kwIn.value||'').trim().slice(0,48);var ancOut=Object.assign({},pf.anc||{});if(kwVal)ancOut.kw=kwVal;else delete ancOut.kw;if(pf.hasCh)ancOut.needVisible=1;var saveTxt=kwVal||pf.txt;var saveSel=(pf.textOnly&&saveTxt)?'':pf.sel;pendingFinal=null;offAll(true);renderBar('✓ 已保存：'+(saveTxt||saveSel||'签到按钮')+(pf.hasCh?'（安全验证）':'')+(pf.outSteps.length?'（含 '+pf.outSteps.length+' 步）':''));try{RelayPickSink.pickedFull(__NONCE__,pf.hitUrl,saveSel,saveTxt,pf.outSteps.length?JSON.stringify(pf.outSteps):'',JSON.stringify(ancOut));}catch(err){renderBar('回调异常：'+err);}}));"
            + "bar.appendChild(cfRow);return;}"
            + "var trail='';for(var i=0;i<steps.length;i++){trail+=(i?' → ':'')+NUMS[i]+stepLabel(steps[i]).slice(0,8);}"
            + "var nextN=steps.length+1;"
            + "var topTxt=trail?('路径：'+trail+(subMode==='step'&&steps.length<4?(' · 点第'+nextN+'步菜单'):' · 点最终签到钮'))"
            + ":(subMode==='step'?'请点网页上「第 1 步」菜单/汉堡图标（自动展开）':'直接点签到钮；多级菜单先点「+第1步」');"
            + "info.textContent=topTxt;head.appendChild(info);head.appendChild(dkBtn);bar.appendChild(head);"
            + "var row=D.createElement('div');row.style.cssText='box-sizing:border-box;display:flex;gap:5px;align-items:center;flex-wrap:nowrap;margin:0;padding:0;';"
            + "function mkBtn(txt,bg,active,dis,grow,fn){var b=D.createElement('button');b.type='button';b.textContent=txt;b.disabled=!!dis;"
            + "b.style.cssText='box-sizing:border-box;flex:'+(grow?'1 1 0':'0 0 auto')+';margin:0;width:auto;min-width:0;height:34px;padding:0 '+(grow?'6':'8')+'px;border-radius:9px;font-size:12px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border:'+(active?'2px solid #fff':'1px solid rgba(255,255,255,.22)')+';background:'+bg+';opacity:'+(dis?'.45':'1')+';';"
            + "b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();if(!dis)fn();},false);return b;}"
            + "var stepBtnTxt=steps.length>=4?'已满4步':'+第'+nextN+'步';"
            + "row.appendChild(mkBtn(stepBtnTxt,subMode==='step'?'#0071e3':'rgba(0,113,227,.45)',subMode==='step',steps.length>=4,true,function(){subMode='step';try{RelayPickSink.setSubMode(__NONCE__,'step');}catch(e){}renderBar();}));"
            + "row.appendChild(mkBtn('✓选签到钮',subMode==='final'?'#059669':'rgba(5,150,105,.45)',subMode==='final',false,true,function(){subMode='final';try{RelayPickSink.setSubMode(__NONCE__,'final');}catch(e){}renderBar();}));"
            + "if(steps.length>0){"
            + "row.appendChild(mkBtn('撤销','rgba(100,116,139,.65)',false,false,false,function(){steps.pop();try{RelayPickSink.undoStep(__NONCE__);}catch(e){}renderBar();}));"
            + "row.appendChild(mkBtn('清空','rgba(220,38,38,.7)',false,false,false,function(){steps=[];try{RelayPickSink.clearSteps(__NONCE__);}catch(e){}renderBar();}));"
            + "}"
            + "bar.appendChild(row);}catch(e){}}"
            + "function inBar(t){var n=(t&&t.nodeType===1)?t:(t&&t.parentElement?t.parentElement:null);return !!(n&&(n.id==='__jz_pick_bar'||(n.closest&&n.closest('#__jz_pick_bar'))));}"
            + "function collectInteractive(root,out){if(!root)return;try{var nl=root.querySelectorAll('button,a,[role=button],[role=menuitem],[role=tab],summary,.ant-btn,.el-button,.n-button,.semi-button,.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,input[type=button],input[type=submit]');for(var i=0;i<nl.length;i++)out.push(nl[i]);var all=root.querySelectorAll('*');for(var j=0;j<all.length;j++)if(all[j].shadowRoot)collectInteractive(all[j].shadowRoot,out);}catch(e){}}"
            + "function isBoxVis(e){if(!e||e.nodeType!==1||inBar(e))return 0;var w=(e.ownerDocument&&e.ownerDocument.defaultView)||window;var p=e;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return 0;try{var s=w.getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return 0;}catch(ex){}if(p.tagName==='BODY')break;p=p.parentElement;}return 1;}"
            + "function findHitBtn(d,x,y,raw){"
            + "var btn=null,bestArea=1e12;"
            + "try{var cands=[];collectInteractive(d,cands);"
            + "for(var i=0;i<cands.length;i++){var c=cands[i];if(!isBoxVis(c))continue;var r=c.getBoundingClientRect();"
            + "if(r.width>6&&r.height>6&&x>=r.left-8&&x<=r.right+8&&y>=r.top-8&&y<=r.bottom+8){"
            + "var area=r.width*r.height;if(area<bestArea){bestArea=area;btn=c;}}}}catch(e){}"
            + "if(btn)return btn;"
            + "try{var vw=Math.max(1,window.innerWidth||390),vh=Math.max(1,window.innerHeight||800),maxA=vw*vh*0.15;var pBest=null,pArea=1e12;"
            + "var roots=[d];var allN=d.querySelectorAll('*');for(var ri=0;ri<allN.length;ri++)if(allN[ri].shadowRoot)roots.push(allN[ri].shadowRoot);"
            + "for(var rj=0;rj<roots.length;rj++){var pels=roots[rj].querySelectorAll('div,span,li,p,label');"
            + "for(var pi=0;pi<pels.length;pi++){var pe=pels[pi];if(!isBoxVis(pe)||pe.children.length>3)continue;"
            + "var pr=pe.getBoundingClientRect();if(pr.width<16||pr.height<16||pr.width*pr.height>maxA)continue;"
            + "if(x<pr.left-6||x>pr.right+6||y<pr.top-6||y>pr.bottom+6)continue;"
            + "var pt=String(pe.innerText||pe.textContent||'').replace(/\\s+/g,' ').trim();"
            + "if(!pt||pt.length>28)continue;"
            + "var pcs=null;try{pcs=((pe.ownerDocument&&pe.ownerDocument.defaultView)||window).getComputedStyle(pe);}catch(eCs){}"
            + "var pcl=String((typeof pe.className==='string'?pe.className:'')||'');"
            + "if((pcs&&(pcs.pointerEvents==='none'||pcs.cursor==='pointer'||pcs.cursor==='not-allowed'))||/btn|button|disabled|check|sign|claim|pill|badge/i.test(pcl)){"
            + "var pa=pr.width*pr.height;if(pa<pArea){pArea=pa;pBest=pe;}}}}"
            + "if(pBest)return pBest;}catch(eP){}"
            + "var el=(raw&&raw.nodeType===1)?raw:(raw&&raw.parentElement?raw.parentElement:null);"
            + "try{var fp=d.elementFromPoint(x,y);if(fp&&fp.nodeType===1&&!inBar(fp))el=fp;"
            + "while(el&&el.shadowRoot&&el.shadowRoot.elementFromPoint){var sr=el.shadowRoot.elementFromPoint(x,y);if(!sr||sr===el)break;el=sr;}}catch(e){}"
            + "btn=(el&&el.closest)?el.closest('button,a,[role=button],[role=menuitem],[role=tab],summary,.ant-btn,.el-button,.n-button,.semi-button,.ant-menu-item,.ant-menu-submenu-title,.el-menu-item,.el-sub-menu__title,.n-menu-item,.n-menu-item-content,.semi-navigation-item,.semi-navigation-sub-title,input[type=button],input[type=submit]'):null;"
            + "if(!btn&&el&&el.closest)btn=el.closest('li,div,span')||el;return btn||el;}"
            + "function offAll(keepBar){window.__ckPickOn=false;rmPickBox();if(!keepBar)rmBar();"
            + "var ws=[window];try{var ifs=D.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow)ws.push(ifs[i].contentWindow);}catch(e){}}}catch(e){}"
            + "for(var j=0;j<ws.length;j++){try{var w=ws[j];w.__ckPickOn=false;"
            + "if(w.__ckTs)w.removeEventListener('touchstart',w.__ckTs,true);"
            + "if(w.__ckTe)w.removeEventListener('touchend',w.__ckTe,true);"
            + "if(w.__ckCk)w.removeEventListener('click',w.__ckCk,true);"
            + "if(w.__ckScr){w.removeEventListener('scroll',w.__ckScr,true);w.removeEventListener('resize',w.__ckScr,false);w.__ckScr=null;}}catch(e){}}}"
            + "window.__ckPickOff=offAll;"
            + "function triggerRealClick(el){window.__ckBypass=1;try{var vw=(el.ownerDocument&&el.ownerDocument.defaultView)||window;var cx=0,cy=0;try{var b=el.getBoundingClientRect();cx=b.left+b.width/2;cy=b.top+b.height/2;}catch(e0){}var needPtr=el.hasAttribute&&(el.hasAttribute('data-state')||el.hasAttribute('aria-haspopup')||/radix|headlessui/i.test(String(el.id||'')+' '+String(typeof el.className==='string'?el.className:'')));if(needPtr&&typeof vw.PointerEvent==='function'){el.dispatchEvent(new vw.PointerEvent('pointerdown',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:1,isPrimary:true,pointerType:'touch'}));el.dispatchEvent(new vw.PointerEvent('pointerup',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0,buttons:0,isPrimary:true,pointerType:'touch'}));}if(typeof el.click==='function')el.click();else el.dispatchEvent(new vw.MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:vw,clientX:cx,clientY:cy,button:0}));}catch(e){}setTimeout(function(){window.__ckBypass=0;},180);}"
            + "function pickElem(w,el){var now=Date.now();if(now-lastPickTs<320)return;lastPickTs=now;if(!el||el.nodeType!==1||inBar(el))return;"
            + "if(el.tagName==='IFRAME'){var src=String(el.src||el.getAttribute('src')||'').trim();"
            + "if(src.indexOf('http://')===0||src.indexOf('https://')===0){offAll(false);try{RelayPickSink.openFrame(__NONCE__,src);}catch(e){}return;}}"
            + "var txt=String(el.innerText||el.textContent||el.value||el.getAttribute('aria-label')||el.getAttribute('title')||'').replace(/\\s+/g,' ').trim().slice(0,40);"
            + "var sel=buildSel(el);var anc=extractAnchor(el);"
            + "var hitUrl=location.href;"
            + "if(subMode==='step'&&steps.length<4){"
            + "clrPendingHighlight();pendingFinal=null;"
            + "steps.push({sel:sel,text:txt,ctx:anc.ctx||'',pos:anc.pos||null});"
            + "if(steps.length>=4){subMode='final';try{RelayPickSink.setSubMode(__NONCE__,'final');}catch(e){}}"
            + "try{el.style.outline='3px solid #6366f1';el.style.outlineOffset='2px';setTimeout(function(){try{el.style.outline='';el.style.outlineOffset='';}catch(e){}},900);}catch(e){}"
            + "try{RelayPickSink.addStepEx(__NONCE__,hitUrl,sel,txt,JSON.stringify(anc));}catch(e){}"
            + "renderBar();"
            + "setTimeout(function(){triggerRealClick(el);},70);"
            + "return;}"
            + "var outSteps=steps.slice();"
            + "if(!outSteps.length&&Array.isArray(window.__jzStepRec)&&window.__jzStepRec.length){"
            + "var nowT=Date.now();for(var ri=0;ri<window.__jzStepRec.length&&outSteps.length<4;ri++){var sr=window.__jzStepRec[ri];if(!sr||sr.url!==location.href)continue;if(nowT-(sr.ts||0)>120000)continue;if(sr.sel&&sr.sel===sel)continue;outSteps.push({sel:sr.sel||'',text:sr.text||'',ctx:sr.ctx||'',pos:sr.pos||null});}}"
            + "clrPendingHighlight();"
            + "try{el.style.outline='3px solid #10b981';el.style.outlineOffset='2px';el.style.boxShadow='0 0 0 5px rgba(16,185,129,.35)';}catch(e){}"
            + "showPickBox(el,'#10b981');"
            + "var hasCh=!!(D.querySelector(\"iframe[src*='challenges.cloudflare.com'],iframe[src*='turnstile'],iframe[src*='hcaptcha'],iframe[src*='recaptcha'],.cf-turnstile,[data-sitekey]\")||/Cloudflare\\s*人机|人机校验|人机验证|安全验证/i.test(String((D.body&&D.body.innerText)||'').slice(0,2200)));"
            + "var fragSel=!!(sel&&sel.indexOf(':nth-of-type(')>=0);"
            + "pendingFinal={hitUrl:hitUrl,sel:sel,txt:txt,anc:anc,outSteps:outSteps,el:el,hasCh:hasCh,textOnly:!!(txt&&(hasCh||fragSel))};"
            + "renderBar();}"
            + "function attach(w){if(!w||!w.document)return;var d=w.document;"
            + "try{if(w.__ckTs)w.removeEventListener('touchstart',w.__ckTs,true);"
            + "if(w.__ckTe)w.removeEventListener('touchend',w.__ckTe,true);"
            + "if(w.__ckCk)w.removeEventListener('click',w.__ckCk,true);}catch(e){}"
            + "var sx=0,sy=0,st=0;w.__ckPickOn=true;"
            + "w.__ckTs=function(e){if(!window.__ckPickOn||window.__ckBypass||inBar(e.target)||!e.touches||e.touches.length!==1)return;sx=e.touches[0].clientX;sy=e.touches[0].clientY;st=Date.now();};"
            + "w.__ckTe=function(e){if(!window.__ckPickOn||window.__ckBypass||inBar(e.target)||!e.changedTouches||!e.changedTouches.length)return;"
            + "var t=e.changedTouches[0];if(Math.abs(t.clientX-sx)>24||Math.abs(t.clientY-sy)>24||Date.now()-st>1200)return;"
            + "e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();"
            + "var hit=findHitBtn(d,t.clientX,t.clientY,e.target);pickElem(w,hit);};"
            + "w.__ckCk=function(e){if(!window.__ckPickOn||window.__ckBypass||inBar(e.target))return;e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();"
            + "var hit=findHitBtn(d,e.clientX,e.clientY,e.target);pickElem(w,hit);};"
            + "if(!w.__ckScr){w.__ckScr=function(){syncPickBox();};w.addEventListener('scroll',w.__ckScr,true);w.addEventListener('resize',w.__ckScr,false);}"
            + "w.addEventListener('touchstart',w.__ckTs,true);w.addEventListener('touchend',w.__ckTe,true);w.addEventListener('click',w.__ckCk,true);}"
            + "window.__ckPickOn=true;window.__ckBypass=0;attach(window);"
            + "try{var ifs=D.querySelectorAll('iframe');for(var i=0;i<ifs.length;i++){try{if(ifs[i].contentWindow&&ifs[i].contentDocument)attach(ifs[i].contentWindow);}catch(e){}}}catch(e){}"
            + "renderBar();"
            + "})";

    private static final String PICK_OFF_JS =
            "(function(){try{if(window.__ckPickOff)window.__ckPickOff(false);else{window.__ckPickOn=false;var b=document.getElementById('__jz_pick_bar');if(b)b.remove();var b2=document.getElementById('__jz_pick_ban');if(b2)b2.remove();var bx=document.getElementById('__jz_pick_box');if(bx)bx.remove();}}catch(e){}})()";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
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
        int barBg = night ? 0xFF000000 : 0xFFF5F5F7;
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
            pickBtn.setText(pickingBtn ? "取消选" : "选按钮");
            styleSecondaryPillBtn(pickBtn, den, night, true);
            pickBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    pickingBtn = !pickingBtn;
                    pickBtn.setText(pickingBtn ? "取消选" : "选按钮");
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
        webView.setBackgroundColor(barBg);
        WebSettings s = webView.getSettings();
        configureWebSettingsCommon(s);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);
        if ("login".equals(mode)) {
            webView.addJavascriptInterface(new ProbeSink(), "MuseProbeSink");
        } else if ("browse".equals(mode)) {
            webView.addJavascriptInterface(new PickSink(), "RelayPickSink");
        } else if ("autock".equals(mode)) {
            webView.addJavascriptInterface(new AutoCkSink(), "RelayAutoCkSink");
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
                try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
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
                CookieManager.getInstance().flush();
                if ("keys".equals(mode) && !finished && MirrorNativeKit.isHttpOrHttpsUrl(u) && sameSiteHost(u)) {
                    try { webView.evaluateJavascript(KEYS_PASSIVE_JS + "(" + JSONObject.quote(sessionNonce) + ")", null); } catch (Exception ignored) {}
                }
                if ("browse".equals(mode) && !finished && MirrorNativeKit.isHttpOrHttpsUrl(u) && sameSiteHost(u)) {
                    handler.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (!finished && webView != null && MirrorNativeKit.isHttpOrHttpsUrl(webView.getUrl()) && sameSiteHost(webView.getUrl())) {
                                try { webView.evaluateJavascript(STEP_REC_JS + "(" + JSONObject.quote(sessionNonce) + ")", null); } catch (Exception ignored) {}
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
                                        AUTOCK_JS + "(" + JSONObject.quote(sessionNonce) + "," + hintArg + ")", null);
                            } catch (Exception ignored) {}
                        }
                    }, 900);
                }
                if ("login".equals(mode) && !finished && u != null && MirrorNativeKit.isHttpOrHttpsUrl(u)) {
                    String hO = MirrorNativeKit.hostOfUrl(u).toLowerCase(java.util.Locale.US);
                    if (hO.equals("github.com") || hO.endsWith(".github.com")) detectedOAuthProvider = "github";
                    else if (hO.equals("linux.do") || hO.endsWith(".linux.do")) detectedOAuthProvider = "linuxdo";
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
        if (!"login".equals(mode) && acctKey != null && acctKey.length() > 0 && startOrigin.length() > 0) {
            final android.content.Context appCtx = getApplicationContext();
            final String origCopy = startOrigin;
            final String akCopy = acctKey;
            new Thread(new Runnable() {
                @Override public void run() {
                    MainActivity.ensureOriginAcctActive(appCtx, origCopy, akCopy);
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (!finished && !isFinishing() && webView != null) {
                                webView.loadUrl(url);
                            }
                        }
                    });
                }
            }).start();
        } else {
            try { webView.clearCache(false); } catch (Exception ignored) {}
            webView.loadUrl(url);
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
            if (desktopUaMode) s.setUserAgentString(DESKTOP_CHROME_UA);
            else {
                String ua = s.getUserAgentString();
                if (ua != null) {
                    String clean = ua.replace("; wv", "").replaceAll("\\bVersion/\\d+\\.\\d+\\s*", "").replaceAll("\\s{2,}", " ").trim();
                    if (clean.length() > 0) s.setUserAgentString(clean);
                }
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
        popupWebView.setBackgroundColor(uiBarBg);
        configureWebSettingsCommon(popupWebView.getSettings());
        CookieManager cm = CookieManager.getInstance();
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
                try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
            }
            @Override
            public void onPageFinished(WebView view, String u) {
                try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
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
        int fill = night ? 0xFF0A84FF : 0xFF0071E3;
        int ripple = 0x33FFFFFF;
        b.setTextSize(13.5f);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(0xFFFFFFFF);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(0); b.setMinimumHeight(0);
        int ph = Math.round(14 * den);
        b.setPadding(ph, 0, ph, 0);
        b.setGravity(Gravity.CENTER);
        b.setBackground(makePillBg(fill, 0, 0, 17 * den, ripple));
        if (Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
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
        oauthHelpMsg.setText("检测到第三方授权异常（invalid_request），可先预登 Linux.do、清理缓存或使用外部浏览器登录");
        oauthHelpBar.addView(oauthHelpMsg);
        HorizontalScrollView hsv = new HorizontalScrollView(this); hsv.setHorizontalScrollBarEnabled(false);
        LinearLayout row = new LinearLayout(this); row.setOrientation(LinearLayout.HORIZONTAL); row.setPadding(0, Math.round(6 * den), 0, 0);
        row.addView(makeOAuthChip("预登 Linux.do", den, night, new View.OnClickListener() { @Override public void onClick(View v) { startLinuxDoPreLogin(); } }));
        row.addView(makeOAuthChip("清理缓存", den, night, new View.OnClickListener() { @Override public void onClick(View v) { clearOAuthAndReloadRoot(); } }));
        row.addView(makeOAuthChip("切换桌面版", den, night, new View.OnClickListener() { @Override public void onClick(View v) { toggleDesktopUaAndReload(); } }));
        row.addView(makeOAuthChip("外部浏览器", den, night, new View.OnClickListener() { @Override public void onClick(View v) { openInExternalChrome(); } }));
        row.addView(makeOAuthChip("粘贴导入凭据", den, night, new View.OnClickListener() { @Override public void onClick(View v) { showSmartCredentialImportDialog(); } }));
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
                    + "function notifyBan(raw){if(!raw||!BAN_RE.test(raw))return false;if(window.MuseProbeSink&&MuseProbeSink.accountBanned){MuseProbeSink.accountBanned(N,pickReason(raw));return true;}return false;}"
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
                + "\n建议点「预登 Linux.do」或「清理缓存」；也可在「外部浏览器」登录后粘贴导入令牌或密钥");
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
        try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
        if (backOriginBtn != null) backOriginBtn.setVisibility(View.GONE);
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        if (webView != null) {
            if (clearCacheFirst) { try { webView.clearCache(true); } catch (Exception ignored) {} }
            String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
            try { webView.loadUrl(dst); } catch (Exception ignored) {}
            showToast("已返回原站，请重新点击登录", Toast.LENGTH_SHORT);
        }
    }
    private void dismissActiveSheetDialog() {
        if (activeSheetDialog != null) {
            try { activeSheetDialog.dismiss(); } catch (Exception ignored) {}
            activeSheetDialog = null;
        }
    }
    private void styleDangerPillBtn(Button b, float den, boolean night) {
        int fill = night ? 0x26FF453A : 0x16D70015;
        int stroke = night ? 0x42FF453A : 0x2CD70015;
        int tx = night ? 0xFFFF453A : 0xFFD70015;
        int ripple = night ? 0x33FF453A : 0x22D70015;
        b.setTextSize(13.5f);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(tx);
        b.setMinWidth(0); b.setMinimumWidth(0);
        b.setMinHeight(0); b.setMinimumHeight(0);
        int ph = Math.round(14 * den);
        b.setPadding(ph, 0, ph, 0);
        b.setGravity(Gravity.CENTER);
        b.setBackground(makePillBg(fill, stroke, Math.max(1, Math.round(den * 0.75f)), 14 * den, ripple));
        if (Build.VERSION.SDK_INT >= 21) b.setStateListAnimator(null);
    }
    private Dialog createUnifiedSheetDialog(String title, String subtitle, boolean allowSoftInput, LinearLayout[] bodyOut) {
        dismissActiveSheetDialog();
        float den = getResources().getDisplayMetrics().density;
        boolean night = uiNight;
        int sheetBg = night ? 0xFF141416 : 0xFFF5F5F7;
        int handleCol = night ? 0x38FFFFFF : 0x24000000;
        int ink = night ? 0xFFF5F5F7 : 0xFF1D1D1F;
        int subCol = night ? 0xFFA1A1A6 : 0xFF6E6E73;
        int border = night ? 0x20FFFFFF : 0x12000000;

        final Dialog dlg = new Dialog(this);
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dlg.setCanceledOnTouchOutside(true);

        LinearLayout shell = new LinearLayout(this);
        shell.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(sheetBg);
        float rTop = 22f * den;
        bg.setCornerRadii(new float[]{rTop, rTop, rTop, rTop, 0f, 0f, 0f, 0f});
        bg.setStroke(Math.max(1, Math.round(den * 0.75f)), border);
        shell.setBackground(bg);

        View handle = new View(this);
        GradientDrawable hd = new GradientDrawable();
        hd.setColor(handleCol);
        hd.setCornerRadius(3f * den);
        handle.setBackground(hd);
        LinearLayout.LayoutParams hLp = new LinearLayout.LayoutParams(Math.round(36 * den), Math.round(4 * den));
        hLp.gravity = Gravity.CENTER_HORIZONTAL;
        hLp.topMargin = Math.round(10 * den);
        hLp.bottomMargin = Math.round(6 * den);
        shell.addView(handle, hLp);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(Math.round(18 * den), Math.round(6 * den), Math.round(14 * den), Math.round(10 * den));

        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);
        TextView tvTitle = new TextView(this);
        tvTitle.setText(title);
        tvTitle.setTextSize(17f);
        tvTitle.setTypeface(Typeface.DEFAULT_BOLD);
        tvTitle.setTextColor(ink);
        titleCol.addView(tvTitle);
        if (subtitle != null && subtitle.length() > 0) {
            TextView tvSub = new TextView(this);
            tvSub.setText(subtitle);
            tvSub.setTextSize(12f);
            tvSub.setTextColor(subCol);
            tvSub.setSingleLine(true);
            tvSub.setEllipsize(TextUtils.TruncateAt.END);
            LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            subLp.topMargin = Math.round(2 * den);
            titleCol.addView(tvSub, subLp);
        }
        header.addView(titleCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button closeBtn = new Button(this);
        closeBtn.setText("✕");
        styleIconPillBtn(closeBtn, den, night);
        closeBtn.setTextSize(14f);
        closeBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { dlg.dismiss(); }
        });
        int closeSz = Math.round(32 * den);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(closeSz, closeSz);
        clp.leftMargin = Math.round(10 * den);
        header.addView(closeBtn, clp);
        shell.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        ScrollView sc = new ScrollView(this);
        sc.setVerticalScrollBarEnabled(false);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(Math.round(14 * den), Math.round(2 * den), Math.round(14 * den), Math.round(18 * den));
        sc.addView(body, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        shell.addView(sc, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        dlg.setContentView(shell);
        Window w = dlg.getWindow();
        if (w != null) {
            w.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            int screenW = getResources().getDisplayMetrics().widthPixels;
            int maxW = Math.round(440 * den);
            int targetW = screenW > maxW ? maxW : ViewGroup.LayoutParams.MATCH_PARENT;
            w.setLayout(targetW, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setGravity(Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
            w.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            w.setDimAmount(night ? 0.62f : 0.40f);
            if (allowSoftInput) {
                w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                        | WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE);
            }
        }
        bodyOut[0] = body;
        activeSheetDialog = dlg;
        return dlg;
    }
    private LinearLayout addSheetGroupCard(LinearLayout parent, String sectionLabel, float den, boolean night) {
        if (sectionLabel != null && sectionLabel.length() > 0) {
            TextView lbl = new TextView(this);
            lbl.setText(sectionLabel);
            lbl.setTextSize(11.5f);
            lbl.setTypeface(Typeface.DEFAULT_BOLD);
            lbl.setTextColor(night ? 0xFF98989D : 0xFF6E6E73);
            LinearLayout.LayoutParams lLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lLp.leftMargin = Math.round(6 * den);
            lLp.topMargin = parent.getChildCount() == 0 ? Math.round(2 * den) : Math.round(12 * den);
            lLp.bottomMargin = Math.round(6 * den);
            parent.addView(lbl, lLp);
        }
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable cd = new GradientDrawable();
        cd.setColor(night ? 0xFF1C1C1E : 0xFFFFFFFF);
        cd.setCornerRadius(16f * den);
        cd.setStroke(Math.max(1, Math.round(den * 0.75f)), night ? 0x1EFFFFFF : 0x12000000);
        card.setBackground(cd);
        if (Build.VERSION.SDK_INT >= 21) card.setClipToOutline(true);
        LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        parent.addView(card, cLp);
        return card;
    }
    private void addSheetActionRow(LinearLayout card, String title, String subtitle, String badgeText,
                                   boolean badgeAccent, boolean danger, boolean showDividerTop,
                                   float den, boolean night, final Runnable onTap) {
        if (showDividerTop) {
            View div = new View(this);
            div.setBackgroundColor(night ? 0x1AFFFFFF : 0x12000000);
            LinearLayout.LayoutParams dLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Math.round(den * 0.75f)));
            dLp.leftMargin = Math.round(14 * den);
            dLp.rightMargin = Math.round(14 * den);
            card.addView(div, dLp);
        }
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setClickable(true);
        row.setFocusable(true);
        int padH = Math.round(14 * den);
        int padV = Math.round(12 * den);
        row.setPadding(padH, padV, padH, padV);
        row.setMinimumHeight(Math.round(54 * den));
        int ripple = night ? 0x22FFFFFF : 0x14000000;
        row.setBackground(makePillBg(Color.TRANSPARENT, 0, 0, 0f, ripple));

        LinearLayout textCol = new LinearLayout(this);
        textCol.setOrientation(LinearLayout.VERTICAL);
        TextView tvT = new TextView(this);
        tvT.setText(title);
        tvT.setTextSize(14.5f);
        tvT.setTypeface(Typeface.DEFAULT_BOLD);
        tvT.setTextColor(danger ? (night ? 0xFFFF453A : 0xFFD70015) : (night ? 0xFFF5F5F7 : 0xFF1D1D1F));
        textCol.addView(tvT);

        if (subtitle != null && subtitle.length() > 0) {
            TextView tvS = new TextView(this);
            tvS.setText(subtitle);
            tvS.setTextSize(12f);
            tvS.setTextColor(night ? 0xFFA1A1A6 : 0xFF6E6E73);
            tvS.setLineSpacing(Math.round(2 * den), 1.0f);
            LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            sLp.topMargin = Math.round(2 * den);
            textCol.addView(tvS, sLp);
        }
        row.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (badgeText != null && badgeText.length() > 0) {
            TextView badge = new TextView(this);
            badge.setText(badgeText);
            badge.setTextSize(11f);
            badge.setTypeface(Typeface.DEFAULT_BOLD);
            int bFill = badgeAccent ? (night ? 0x240A84FF : 0x160071E3) : (night ? 0xFF2C2C2E : 0xFFEBEBF0);
            int bTx = badgeAccent ? (night ? 0xFF0A84FF : 0xFF0071E3) : (night ? 0xFFA1A1A6 : 0xFF515154);
            GradientDrawable bd = new GradientDrawable();
            bd.setColor(bFill);
            bd.setCornerRadius(999f);
            badge.setBackground(bd);
            badge.setTextColor(bTx);
            badge.setPadding(Math.round(8 * den), Math.round(3 * den), Math.round(8 * den), Math.round(3 * den));
            LinearLayout.LayoutParams bLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            bLp.leftMargin = Math.round(8 * den);
            row.addView(badge, bLp);
        }

        TextView chevron = new TextView(this);
        chevron.setText("›");
        chevron.setTextSize(18f);
        chevron.setTextColor(night ? 0x66FFFFFF : 0x44000000);
        LinearLayout.LayoutParams chLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        chLp.leftMargin = Math.round(8 * den);
        row.addView(chevron, chLp);

        row.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                dismissActiveSheetDialog();
                if (onTap != null) onTap.run();
            }
        });
        card.addView(row, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }
    private void clearOAuthAndReloadRoot() {
        if (finished) return;
        try {
            float den = getResources().getDisplayMetrics().density;
            boolean night = uiNight;
            LinearLayout[] bodyRef = new LinearLayout[1];
            final Dialog dlg = createUnifiedSheetDialog("清理站点与授权缓存", "不影响其他中转站已隔离的账号登录态", false, bodyRef);
            LinearLayout body = bodyRef[0];

            LinearLayout infoCard = addSheetGroupCard(body, null, den, night);
            TextView msg = new TextView(this);
            msg.setText("• 仅清当前站：清除当前站点及 Connect 授权缓存并重载首页（推荐，保留其他站的 GitHub / L 站会话）。\n• 同时清除全部第三方授权：额外清除应用内 Linux.do、GitHub、Google 的授权 Cookie，用于彻底换号或修复授权死循环。");
            msg.setTextSize(12.5f);
            msg.setTextColor(night ? 0xFFA1A1A6 : 0xFF515154);
            msg.setLineSpacing(Math.round(3 * den), 1.0f);
            msg.setPadding(Math.round(14 * den), Math.round(12 * den), Math.round(14 * den), Math.round(12 * den));
            infoCard.addView(msg);

            int btnH = Math.round(44 * den);
            Button btnCur = new Button(this);
            btnCur.setText("仅清当前站并重载首页（推荐）");
            stylePrimaryPillBtn(btnCur, den, night);
            btnCur.setBackground(makePillBg(night ? 0xFF0A84FF : 0xFF0071E3, 0, 0, 14 * den, 0x33FFFFFF));
            btnCur.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    dlg.dismiss();
                    doClearOAuthAndReloadRoot(false);
                }
            });
            LinearLayout.LayoutParams b1Lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, btnH);
            b1Lp.topMargin = Math.round(12 * den);
            body.addView(btnCur, b1Lp);

            Button btnAll = new Button(this);
            btnAll.setText("同时清除全部第三方授权 Cookie");
            styleDangerPillBtn(btnAll, den, night);
            btnAll.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    dlg.dismiss();
                    doClearOAuthAndReloadRoot(true);
                }
            });
            LinearLayout.LayoutParams b2Lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, btnH);
            b2Lp.topMargin = Math.round(8 * den);
            body.addView(btnAll, b2Lp);

            Button btnCancel = new Button(this);
            btnCancel.setText("取消");
            styleSecondaryPillBtn(btnCancel, den, night, false);
            btnCancel.setBackground(makePillBg(night ? 0xFF1C1C1E : 0xFFFFFFFF, night ? 0x24FFFFFF : 0x16000000, Math.max(1, Math.round(den * 0.75f)), 14 * den, night ? 0x22FFFFFF : 0x14000000));
            btnCancel.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { dlg.dismiss(); }
            });
            LinearLayout.LayoutParams b3Lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, btnH);
            b3Lp.topMargin = Math.round(8 * den);
            body.addView(btnCancel, b3Lp);

            dlg.show();
        } catch (Exception e) {
            doClearOAuthAndReloadRoot(false);
        }
    }
    private void doClearOAuthAndReloadRoot(boolean includeGlobalOAuth) {
        closePopupWindow(); linuxDoPreLoginActive = false;
        String[] targets = includeGlobalOAuth
                ? new String[]{"https://connect.linux.do", "https://linux.do", "https://github.com", "https://accounts.google.com", startOrigin}
                : new String[]{"https://connect.linux.do", startOrigin};
        for (String u : targets) {
            if (u != null && u.length() > 0) { try { MainActivity.clearCookiesForUrlStatic(u); } catch (Exception ignored) {} }
        }
        try { CookieManager.getInstance().flush(); } catch (Exception ignored) {}
        if (webView != null) { try { webView.clearCache(true); } catch (Exception ignored) {} }
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        if (backOriginBtn != null) backOriginBtn.setVisibility(View.GONE);
        String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
        if (webView != null && dst != null && dst.length() > 0) { try { webView.loadUrl(dst); } catch (Exception ignored) {} }
        showToast(includeGlobalOAuth ? "已清除全部 OAuth 缓存并重载首页" : "已清除当前站授权缓存并重载首页", Toast.LENGTH_SHORT);
    }
    private void toggleDesktopUaAndReload() {
        desktopUaMode = !desktopUaMode;
        if (webView != null) {
            configureWebSettingsCommon(webView.getSettings());
            try { webView.clearCache(false); } catch (Exception ignored) {}
            String dst = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
            try { webView.loadUrl(dst); } catch (Exception ignored) {}
        }
        if (oauthHelpBar != null) oauthHelpBar.setVisibility(View.GONE);
        showToast(desktopUaMode ? "已切换为桌面版网页视图并重载" : "已切回手机版网页视图并重载", Toast.LENGTH_SHORT);
    }
    private void openInExternalChrome() {
        String target = (startOrigin != null && startOrigin.length() > 0) ? (startOrigin + "/") : initialLoginUrl;
        if (target == null || !MirrorNativeKit.isHttpOrHttpsUrl(target)) return;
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
        if (launched) showToast("已在外部浏览器打开 · 登录后可复制令牌或密钥回镜站导入", Toast.LENGTH_LONG);
    }
    private void showLoginToolsMenu() {
        if (finished) return;
        try {
            float den = getResources().getDisplayMetrics().density;
            boolean night = uiNight;
            String hostSub = MirrorNativeKit.hostOfUrl(startOrigin != null && startOrigin.length() > 0 ? startOrigin : initialLoginUrl);
            String sub = (hostSub != null && hostSub.length() > 0) ? ("当前站点 · " + hostSub) : "页面操作、授权排错与外部浏览器登录";
            LinearLayout[] bodyRef = new LinearLayout[1];
            Dialog dlg = createUnifiedSheetDialog("登录工具", sub, false, bodyRef);
            LinearLayout body = bodyRef[0];

            LinearLayout pageCard = addSheetGroupCard(body, "页面操作", den, night);
            addSheetActionRow(pageCard,
                    "刷新当前页面",
                    "重新加载当前网页，不清除已登录状态",
                    null, false, false, false, den, night,
                    new Runnable() {
                        @Override public void run() {
                            if (webView != null) { try { webView.reload(); } catch (Exception ignored) {} }
                        }
                    });
            addSheetActionRow(pageCard,
                    desktopUaMode ? "切回手机版网页视图" : "切换为桌面版网页视图",
                    "遇移动端拦截或页面排版异常时切换桌面 Chrome 标识并重载",
                    desktopUaMode ? "当前桌面版" : "当前手机版",
                    desktopUaMode, false, true, den, night,
                    new Runnable() {
                        @Override public void run() { toggleDesktopUaAndReload(); }
                    });

            LinearLayout authCard = addSheetGroupCard(body, "授权排错", den, night);
            addSheetActionRow(authCard,
                    "清理当前站与授权缓存",
                    "解决登录死循环或白屏，可选仅清当前站或清除全部第三方授权",
                    null, false, false, false, den, night,
                    new Runnable() {
                        @Override public void run() { clearOAuthAndReloadRoot(); }
                    });
            addSheetActionRow(authCard,
                    "预登录 Linux.do（L 站）",
                    "仅限 L 站 Connect 授权报错时先在此完成登录，完成后点顶栏「回原站」",
                    null, false, false, true, den, night,
                    new Runnable() {
                        @Override public void run() { startLinuxDoPreLogin(); }
                    });

            LinearLayout extCard = addSheetGroupCard(body, "外部浏览器与凭据导入", den, night);
            addSheetActionRow(extCard,
                    "在外部浏览器中打开",
                    "调用手机 Chrome / 系统浏览器登录，适合人机验证或授权受阻时",
                    null, false, false, false, den, night,
                    new Runnable() {
                        @Override public void run() { openInExternalChrome(); }
                    });
            addSheetActionRow(extCard,
                    "粘贴导入令牌 / 密钥 / Cookie",
                    "自动识别访问令牌、JWT、API 密钥（sk-…）、JSON 或 Cookie 并写入当前站",
                    null, false, false, true, den, night,
                    new Runnable() {
                        @Override public void run() { showSmartCredentialImportDialog(); }
                    });

            dlg.show();
        } catch (Exception ignored) {}
    }
    private void showSmartCredentialImportDialog() {
        if (finished) return;
        try {
            float den = getResources().getDisplayMetrics().density;
            boolean night = uiNight;
            LinearLayout[] bodyRef = new LinearLayout[1];
            final Dialog dlg = createUnifiedSheetDialog("粘贴导入登录凭据", "支持外部浏览器或电脑端复制的令牌、密钥与 Cookie", true, bodyRef);
            LinearLayout body = bodyRef[0];

            LinearLayout tipCard = addSheetGroupCard(body, "支持自动识别的格式", den, night);
            TextView hint = new TextView(this);
            hint.setText("• 系统访问令牌 / JWT（如 Bearer … 或 eyJ…，手机端推荐在个人设置页复制）\n• API 密钥（如 sk-…，导入后直接用于调用与拉取模型）\n• JSON 对象（{\"token\":\"…\",\"userId\":\"…\"} 或 {\"cookie\":\"…\"}）\n• 站点 Cookie（如 session=…; …，可从电脑浏览器开发者工具复制）");
            hint.setTextSize(12f);
            hint.setTextColor(night ? 0xFFA1A1A6 : 0xFF515154);
            hint.setLineSpacing(Math.round(3 * den), 1.0f);
            hint.setPadding(Math.round(14 * den), Math.round(10 * den), Math.round(14 * den), Math.round(10 * den));
            tipCard.addView(hint);

            final EditText input = new EditText(this);
            input.setHint("在此粘贴令牌、API 密钥、JSON 或 Cookie…");
            input.setTextSize(13.5f);
            input.setTextColor(night ? 0xFFF5F5F7 : 0xFF1D1D1F);
            input.setHintTextColor(night ? 0xFF7C7C82 : 0xFF8E8E93);
            input.setGravity(Gravity.TOP | Gravity.START);
            input.setMinLines(3);
            input.setMaxLines(6);
            input.setPadding(Math.round(12 * den), Math.round(10 * den), Math.round(12 * den), Math.round(10 * den));
            GradientDrawable inBg = new GradientDrawable();
            inBg.setColor(night ? 0xFF1C1C1E : 0xFFFFFFFF);
            inBg.setCornerRadius(14f * den);
            inBg.setStroke(Math.max(1, Math.round(den)), night ? 0x26FFFFFF : 0x1A000000);
            input.setBackground(inBg);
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
            LinearLayout.LayoutParams inLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            inLp.topMargin = Math.round(10 * den);
            body.addView(input, inLp);

            LinearLayout btnRow = new LinearLayout(this);
            btnRow.setOrientation(LinearLayout.HORIZONTAL);
            int btnH = Math.round(44 * den);
            Button cancelBtn = new Button(this);
            cancelBtn.setText("取消");
            styleSecondaryPillBtn(cancelBtn, den, night, false);
            cancelBtn.setBackground(makePillBg(night ? 0xFF1C1C1E : 0xFFFFFFFF, night ? 0x24FFFFFF : 0x16000000, Math.max(1, Math.round(den * 0.75f)), 14 * den, night ? 0x22FFFFFF : 0x14000000));
            cancelBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) { dlg.dismiss(); }
            });
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(0, btnH, 1f);
            cLp.rightMargin = Math.round(8 * den);
            btnRow.addView(cancelBtn, cLp);

            Button okBtn = new Button(this);
            okBtn.setText("识别并导入");
            stylePrimaryPillBtn(okBtn, den, night);
            okBtn.setBackground(makePillBg(night ? 0xFF0A84FF : 0xFF0071E3, 0, 0, 14 * den, 0x33FFFFFF));
            okBtn.setOnClickListener(new View.OnClickListener() {
                @Override public void onClick(View v) {
                    String raw = input.getText() == null ? "" : input.getText().toString().trim();
                    dlg.dismiss();
                    applyImportedBrowserCredential(raw);
                }
            });
            btnRow.addView(okBtn, new LinearLayout.LayoutParams(0, btnH, 1.35f));

            LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rowLp.topMargin = Math.round(12 * den);
            body.addView(btnRow, rowLp);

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
            CookieManager cm = CookieManager.getInstance(); cm.setAcceptCookie(true);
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

    private boolean isBareHomePath(String u) {
        if (u == null) return false;
        try {
            Uri parsed = Uri.parse(u);
            String path = parsed.getPath();
            String frag = parsed.getFragment();
            boolean rootPath = (path == null || path.length() == 0 || "/".equals(path));
            boolean rootFrag = (frag == null || frag.length() == 0 || "/".equals(frag));
            return rootPath && rootFrag;
        } catch (Exception ignored) {
            return false;
        }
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
    private void captureAndFinish() {
        if (finished || probeStarted || autoCkDone) return;
        if ("keys".equals(mode)) {
            captureKeysStorageAndFinish(RESULT_OK);
            return;
        }
        if (!"login".equals(mode) || webView == null) {
            saveAcctCookiesIfNeeded();
            finished = true;
            Intent out = new Intent();
            if ("browse".equals(mode) && learnedCkUrl != null) {
                out.putExtra(RESULT_CK_URL, learnedCkUrl);
                if (learnedCkSel != null) out.putExtra(RESULT_CK_BTN_SEL, learnedCkSel);
                if (learnedCkTxt != null) out.putExtra(RESULT_CK_BTN_TEXT, learnedCkTxt);
                if (learnedCkSteps != null) out.putExtra(RESULT_CK_STEPS, learnedCkSteps);
                if (learnedCkAnchor != null) out.putExtra(RESULT_CK_ANCHOR, learnedCkAnchor);
                if (learnedCkApi != null) out.putExtra(RESULT_CK_API, learnedCkApi);
            }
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
        if (!"login".equals(mode)) {
            saveAcctCookiesIfNeeded();
        }
        Intent cancelOut = new Intent();
        if (detectedBanned) {
            cancelOut.putExtra(RESULT_BANNED, true);
            if (detectedBanReason != null && detectedBanReason.length() > 0) {
                cancelOut.putExtra(RESULT_BAN_REASON, detectedBanReason);
            }
        }
        if ("browse".equals(mode) && learnedCkUrl != null) {
            cancelOut.putExtra(RESULT_CK_URL, learnedCkUrl);
            if (learnedCkSel != null) cancelOut.putExtra(RESULT_CK_BTN_SEL, learnedCkSel);
            if (learnedCkTxt != null) cancelOut.putExtra(RESULT_CK_BTN_TEXT, learnedCkTxt);
            if (learnedCkSteps != null) cancelOut.putExtra(RESULT_CK_STEPS, learnedCkSteps);
            if (learnedCkAnchor != null) cancelOut.putExtra(RESULT_CK_ANCHOR, learnedCkAnchor);
            if (learnedCkApi != null) cancelOut.putExtra(RESULT_CK_API, learnedCkApi);
            setResult(RESULT_OK, cancelOut);
        } else {
            setResult(RESULT_CANCELED, cancelOut);
        }
        finish();
    }

    @Override
    public void onBackPressed() {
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
    protected void onResume() {
        super.onResume();
        if (popupWebView != null) {
            try { popupWebView.onResume(); } catch (Exception ignored) {}
        }
        if (webView != null) {
            try { webView.onResume(); } catch (Exception ignored) {}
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
        if (!"login".equals(mode)) {
            saveAcctCookiesAsync();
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
        if (activeInstance == this) activeInstance = null;
        if (activeToast != null) { try { activeToast.cancel(); } catch (Exception ignored) {} activeToast = null; }
        handler.removeCallbacksAndMessages(null);
        dismissActiveSheetDialog();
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
