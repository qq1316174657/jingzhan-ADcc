package com.adcc.relaypreview;

import android.content.Context;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 重登型后台静默重登执行器：Job 线程调用、主线程建离屏 WebView，
 * 复用前台 LOGIN_JS / LOGIN_PW_JS 协议与会话切槽/OAuth 快照口径，
 * 执行完即销毁。首次手动登录/签到后，后续每日后台真执行，不调起前台。
 *
 * 约束与兜底：
 *  - App 前台 resumed / LoginActivity 活跃时跳过，不切槽打断用户；
 *  - interact（GitHub 密码/2FA/设备验证、Linux.do 密码）与人机真过不了
 *    一律回 human，调用方 pending 通知明示未签，绝不假报、绝不弹前台；
 *  - 密码只从本机加密库按 vault 键名读，绑定源校验与前台同口径，
 *    跨站跳转拦截，密码不进日志/结果；
 *  - 只打开本站同源登录页；OAuth 域只走站点自身跳转链；
 *  - 超时强制销毁，迟到回调按 finished 标志丢弃。
 * 调用方须已持有 refresh+checkin 锁并写好防重守卫（write-ahead），
 * 证据判定（checked_in/delta/流水）由调用方做，本类只回报登录结果。
 */
final class BgReloginExecutor {
    private BgReloginExecutor() {}

    private static final Object EXEC_LOCK = new Object();
    private static final java.util.Set<String> EXECUTING_ORIGINS =
            java.util.Collections.newSetFromMap(new java.util.concurrent.ConcurrentHashMap<String, Boolean>());
    private static final long MAX_BUDGET_MS = 150000L;
    private static final long MIN_BUDGET_MS = 20000L;
    private static final long RESERVE_MS = 8000L;

    static boolean isOriginExecuting(String origin) {
        if (origin == null || origin.length() == 0) return false;
        String norm = MirrorNativeKit.originOfUrl(origin);
        return norm.length() > 0 && EXECUTING_ORIGINS.contains(norm);
    }

    private static JSONObject skipped(String reason) {
        JSONObject o = new JSONObject();
        try { o.put("skipped", reason); } catch (Exception ignored) {}
        return o;
    }

    private static JSONObject human(String reason) {
        JSONObject o = new JSONObject();
        try {
            o.put("stage", "human");
            o.put("reason", reason == null || reason.length() == 0 ? "unknown" : reason);
        } catch (Exception ignored) {}
        return o;
    }

    private static boolean hasStationProxy(Context ctx, String siteOrigin) {
        try {
            String raw = MirrorNativeKit.getProxyMapJson(ctx);
            if (raw == null || raw.length() <= 2) return false;
            JSONObject map = new JSONObject(raw);
            JSONObject cfg = map.optJSONObject(siteOrigin);
            if (cfg == null) cfg = map.optJSONObject("_default_");
            if (cfg == null) return false;
            String mode = cfg.optString("mode", "system");
            return ("http".equals(mode) || "socks".equals(mode))
                    && cfg.optString("host", "").trim().length() > 0
                    && cfg.optInt("port", 0) > 0;
        } catch (Exception e) {
            return false;
        }
    }

    public static final class Sink {
        String nonce;
        String cbId;
        String fSiteOrigin;
        String fOriginHost;
        String fName;
        long gen;
        boolean pwMode;
        String pwUser;
        String pwPass;
        String oauthPref;
        String ghUserHint;
        Context appCtx;
        String acctKey;
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicBoolean finished = new AtomicBoolean(false);
        final AtomicInteger acted = new AtomicInteger(0);
        final AtomicInteger waitCount = new AtomicInteger(0);
        final AtomicInteger challengeCount = new AtomicInteger(0);
        final JSONObject[] resultRef = new JSONObject[1];
        final WebView[] wvRef = new WebView[1];
        final String[] lastWaitUrl = new String[1];
        final Handler mainHandler = new Handler(Looper.getMainLooper());
        Runnable evalTask;

        @JavascriptInterface
        public void report(final String n, final String cb, final String payload) {
            if (n == null || !nonce.equals(n) || cb == null || !cbId.equals(cb)) return;
            mainHandler.post(new Runnable() {
                @Override public void run() {
                    if (finished.get()) return;
                    if (MainActivity.originSessionGeneration(fSiteOrigin) != gen) {
                        finish(human("session_switched"));
                        return;
                    }
                    JSONObject parsed = null;
                    String stage = "";
                    try {
                        parsed = new JSONObject(payload == null ? "{}" : payload);
                        stage = parsed.optString("stage", "");
                    } catch (Exception ignored) {}
                    if ("done".equals(stage) || "human".equals(stage)) {
                        finish(parsed != null ? parsed : human("unknown"));
                        return;
                    }
                    if ("interact".equals(stage)) {
                        // 密码/2FA/设备验证需本人：后台不弹前台，pending 明示。
                        String rsn = parsed != null ? parsed.optString("reason", "") : "";
                        finish(human(rsn.length() > 0 ? rsn : "interact"));
                        return;
                    }
                    if ("acted".equals(stage)) {
                        waitCount.set(0);
                        if (acted.incrementAndGet() >= 24) {
                            finish(human("stuck"));
                            return;
                        }
                        scheduleEval(320L);
                        return;
                    }
                    if ("challenge".equals(stage)) {
                        waitCount.set(0);
                        // 人机信号轮询等待 token 自出，上限约 33 秒后明确
                        // 回 human/challenge，不烧满 150 秒预算与当日尝试。
                        if (challengeCount.incrementAndGet() >= 60) {
                            finish(human("challenge"));
                            return;
                        }
                        scheduleEval(550L);
                        return;
                    }
                    String now = wvRef[0] != null ? wvRef[0].getUrl() : null;
                    if (now != null && now.equals(lastWaitUrl[0])) {
                        if (waitCount.incrementAndGet() >= 150) {
                            finish(human("timeout"));
                            return;
                        }
                    } else {
                        lastWaitUrl[0] = now;
                        waitCount.set(1);
                    }
                    scheduleEval(320L);
                }
            });
        }

        void scheduleEval(long delayMs) {
            if (evalTask != null) mainHandler.removeCallbacks(evalTask);
            evalTask = new Runnable() {
                @Override public void run() {
                    if (finished.get() || wvRef[0] == null) return;
                    if (MainActivity.originSessionGeneration(fSiteOrigin) != gen) {
                        finish(human("session_switched"));
                        return;
                    }
                    try {
                        String curUrl = wvRef[0].getUrl();
                        if (pwMode) {
                            String curOrigin = MirrorNativeKit.originOfUrl(curUrl);
                            if (!MirrorNativeKit.isHttpOrHttpsUrl(curUrl)
                                    || !MainActivity.isExactOriginForPw(fSiteOrigin, curUrl)) {
                                MirrorNativeKit.appendDiagLogEx(appCtx, "WARN", "bg-relogin", fOriginHost, 0,
                                        "已拦截密码后台重登非精确源跳转至 " + curOrigin, false);
                                finish(human("redirect"));
                                return;
                            }
                            wvRef[0].evaluateJavascript(MainActivity.loginPwJs() + "("
                                    + JSONObject.quote(nonce) + ","
                                    + JSONObject.quote(cbId) + ","
                                    + JSONObject.quote(fSiteOrigin) + ","
                                    + JSONObject.quote(pwUser) + ","
                                    + JSONObject.quote(pwPass) + ")", null);
                        } else {
                            wvRef[0].evaluateJavascript(MainActivity.loginJs() + "("
                                    + JSONObject.quote(nonce) + ","
                                    + JSONObject.quote(cbId) + ","
                                    + JSONObject.quote(fOriginHost) + ","
                                    + JSONObject.quote(oauthPref) + ",0,"
                                    + JSONObject.quote(ghUserHint == null ? "" : ghUserHint) + ")", null);
                        }
                    } catch (Exception e) {
                        finish(human("unknown"));
                    }
                }
            };
            mainHandler.postDelayed(evalTask, delayMs);
        }

        void finish(JSONObject r) {
            if (!finished.compareAndSet(false, true)) return;
            resultRef[0] = r != null ? r : human("unknown");
            if (evalTask != null) mainHandler.removeCallbacks(evalTask);
            destroyView();
            latch.countDown();
        }

        void destroyView() {
            WebView wv = wvRef[0];
            wvRef[0] = null;
            if (wv == null) return;
            try { wv.stopLoading(); } catch (Exception ignored) {}
            try { wv.loadUrl("about:blank"); } catch (Exception ignored) {}
            try { wv.removeJavascriptInterface("MuseWebLoginSink"); } catch (Exception ignored) {}
            try { wv.onPause(); } catch (Exception ignored) {}
            try { wv.destroy(); } catch (Exception ignored) {}
        }
    }

    static JSONObject execute(Context ctx, JSONObject st, String acctKey, String aid,
                              long deadlineMs) {
        return execute(ctx, st, acctKey, aid, deadlineMs, "");
    }

    /** expectedUid=账号已绑定 userId；身份核实（done+uid 一致）前
     * 绝不存 origin/OAuth 快照，不一致回滚会话槽防串号。 */
    static JSONObject execute(Context ctx, JSONObject st, String acctKey, String aid,
                              long deadlineMs, String expectedUid) {
        synchronized (EXEC_LOCK) {
            return executeLocked(ctx, st, acctKey, aid, deadlineMs,
                    expectedUid != null ? expectedUid.trim() : "");
        }
    }

    private static JSONObject executeLocked(Context ctx, JSONObject st, String acctKey,
                                            String aid, long deadlineMs, String expectedUid) {
        if (ctx == null || st == null || acctKey == null || acctKey.length() == 0) {
            return skipped("relogin_bg_mismatch");
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return skipped("relogin_bg_mismatch");
        }
        long budget = MAX_BUDGET_MS;
        if (deadlineMs > 0L) {
            budget = Math.min(budget, deadlineMs - System.currentTimeMillis() - RESERVE_MS);
        }
        if (budget < MIN_BUDGET_MS) return skipped("relogin_bg_timeout");
        String siteOrigin = MirrorNativeKit.originOfUrl(st.optString("siteUrl", st.optString("url", "")));
        String loginUrl = st.optString("loginUrl", "").trim();
        if (loginUrl.length() == 0 && siteOrigin.length() > 0) loginUrl = siteOrigin + "/login";
        if (siteOrigin.length() == 0 || !MirrorNativeKit.isHttpOrHttpsUrl(loginUrl)
                || !siteOrigin.equals(MirrorNativeKit.originOfUrl(loginUrl))) {
            return skipped("relogin_bg_mismatch");
        }
        if (MainActivity.isMainResumed()) {
            MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                    "App 在前台，后台重登跳过留 pending，不切会话槽打断用户");
            return skipped("relogin_bg_human");
        }
        if (LoginActivity.isActive()) {
            MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                    "前台登录页活跃，后台重登跳过留 pending，不打断用户");
            return skipped("relogin_bg_human");
        }
        String siteUrl = st.optString("siteUrl", st.optString("url", ""));
        if (hasStationProxy(ctx, siteOrigin)) {
            MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                    "本站配了站级代理，离屏 WebView 无法走代理，降级 pending 前台处理");
            return skipped("relogin_bg_proxy");
        }
        Uri uri = Uri.parse(loginUrl);
        if (WorkspaceKit.isDisallowedHostLiteral(uri.getHost())
                && !WorkspaceKit.isUserConfiguredStationUrl(ctx, siteUrl)) {
            return skipped("relogin_bg_mismatch");
        }
        if (!WorkspaceKit.isUserConfiguredStationUrl(ctx, siteUrl)) {
            try {
                WorkspaceKit.validatePublicUrl(ctx, loginUrl);
            } catch (Exception e) {
                MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                        "登录页域名安全校验未过，降级 pending：" + MirrorNativeKit.formatThrowableBrief(e));
                return skipped("relogin_bg_mismatch");
            }
        }
        String mode = st.optString("reloginMode", "").trim().toLowerCase(Locale.US);
        // pwMode 不覆盖 OAuth 模式：github/linuxdo 明确模式永远走 OAuth，
        // 即使存过密码；仅 password 或模式未定+hasPw 才走账号密码。
        boolean pwMode = "password".equals(mode) || (mode.length() == 0 && st.optBoolean("hasPw", false));
        String pwUser = null, pwPass = null;
        String originHost = MirrorNativeKit.hostOfUrl(loginUrl);
        if (pwMode) {
            String stId = st.optString("id", "");
            String vaultKey = (aid == null || aid.length() == 0 || "default".equals(aid))
                    ? ("pw:" + stId) : ("pw:" + stId + "__" + aid);
            if (!vaultKey.matches("^pw:[A-Za-z0-9_\\-]+$")) return human("vault_missing");
            String ent = MirrorNativeKit.vaultRead(ctx, vaultKey);
            if (ent == null || ent.length() == 0) return human("vault_missing");
            String boundOrigin = "", boundHost = "";
            try {
                JSONObject o = new JSONObject(ent);
                pwUser = o.optString("u", "");
                pwPass = o.optString("p", "");
                boundOrigin = MirrorNativeKit.originOfUrl(o.optString("origin", ""));
                boundHost = o.optString("host", "").trim().toLowerCase(Locale.US);
            } catch (Exception ignored) {}
            if (pwUser == null || pwUser.length() == 0 || pwPass == null || pwPass.length() == 0) {
                return human("vault_missing");
            }
            if (boundOrigin.length() > 0 && !MainActivity.isExactOriginForPw(boundOrigin, siteOrigin)) {
                MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "bg-relogin", originHost, 0,
                        "安全拦截：密码凭据绑定源与目标源不一致", false);
                return human("origin_mismatch");
            }
            if (boundOrigin.length() == 0 && boundHost.length() > 0
                    && (!boundHost.equalsIgnoreCase(originHost) || !MainActivity.isExactOriginForPw(siteOrigin, siteOrigin))) {
                MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "bg-relogin", originHost, 0,
                        "安全拦截：密码凭据绑定主机与目标不一致", false);
                return human("origin_mismatch");
            }
        }
        // 会话切槽：site/api/web 各 origin 与前台 switchNativeAcctSession 同口径。
        LinkedHashSet<String> origins = new LinkedHashSet<String>();
        origins.add(siteOrigin);
        String apiHostOrig = MirrorNativeKit.originOfUrl(st.optString("apiHost", ""));
        if (apiHostOrig.length() > 0) origins.add(apiHostOrig);
        String apiBaseOrig = MirrorNativeKit.originOfUrl(st.optString("apiBase", ""));
        if (apiBaseOrig.length() > 0) origins.add(apiBaseOrig);
        String webOrig = MirrorNativeKit.originOfUrl(st.optString("webUrl", ""));
        if (webOrig.length() > 0) origins.add(webOrig);
        final java.util.Map<String, String> prevActive = new java.util.HashMap<String, String>();
        for (String org : origins) prevActive.put(org, MainActivity.activeAcctForOrigin(ctx, org));
        for (String org : origins) {
            boolean okSwitch = false;
            try { okSwitch = MainActivity.ensureOriginAcctActive(ctx, org, acctKey); }
            catch (Throwable ignored) {}
            if (!okSwitch) {
                MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                        "账号会话切槽未确认（" + org + "），降级 pending 防串号");
                return skipped("relogin_bg_session");
            }
        }
        EXECUTING_ORIGINS.addAll(origins);
        boolean needRollback = false;
        boolean needClearOAuthLive = false;
        String rollbackStage = "";
        JSONObject result = human("unknown");
        try {
        // freegg 等登录算签到：后台也必须真退出重登——先清空本站
        // live 会话（快照保留回滚），只恢复 OAuth 会话走完整登录
        // 回调才发首登额；带着已登录会话开登录页不算重登。
        final boolean isReloginCk = st.optBoolean("reloginCk", false);
        if (isReloginCk) {
            for (String org : origins) {
                try { MainActivity.prepareBlankOriginForAcct(ctx, org, acctKey); }
                catch (Throwable ignored) {}
            }
        }
        final long gen = MainActivity.originSessionGeneration(siteOrigin);
        final java.util.Map<String, Long> originGens = new java.util.HashMap<String, Long>();
        for (String org : origins) originGens.put(org, MainActivity.originSessionGeneration(org));
        if (!pwMode) {
            try { MainActivity.restoreOAuthCookieSnapshot(ctx, acctKey); }
            catch (Throwable eOAuthR) {
                MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "bg-relogin", "oauth-restore", 0,
                        MirrorNativeKit.formatThrowableBrief(eOAuthR), false);
            }
        }
        final Context appCtx = ctx.getApplicationContext();
        final String fLoginUrl = loginUrl;
        final Sink sink = new Sink();
        sink.nonce = UUID.randomUUID().toString();
        sink.cbId = "bgrelogin-" + UUID.randomUUID().toString().substring(0, 8);
        sink.fSiteOrigin = siteOrigin;
        sink.fOriginHost = originHost;
        sink.fName = st.optString("name", "");
        sink.gen = gen;
        sink.pwMode = pwMode;
        sink.pwUser = pwUser;
        sink.pwPass = pwPass;
        sink.oauthPref = "linuxdo".equals(mode) ? "linuxdo" : ("github".equals(mode) ? "github" : "auto");
        sink.ghUserHint = pwMode ? "" : MainActivity.getSavedGithubLoginUser(ctx, acctKey);
        sink.appCtx = appCtx;
        sink.acctKey = acctKey;

        sink.mainHandler.post(new Runnable() {
            @Override public void run() {
                if (sink.finished.get()) return;
                try {
                    WebView wv = new WebView(appCtx);
                    CookieManager cm = CookieManager.getInstance();
                    try {
                        Class<?> pCls = Class.forName("com.adcc.relaypreview.WebViewProfileBridge");
                        java.lang.reflect.Method pM = pCls.getMethod("attachProfileAndGetCookieManager", WebView.class, String.class);
                        Object pCm = pM.invoke(null, wv, sink.acctKey);
                        if (pCm instanceof CookieManager) cm = (CookieManager) pCm;
                    } catch (Throwable ignoredProfileFallback) {}
                    final CookieManager activeCm = cm;
                    sink.wvRef[0] = wv;
                    WebSettings s = wv.getSettings();
                    MainActivity.hardenRemoteWebSettings(s);
                    // Turnstile/GitHub/Linux.do 不因 blockNetworkImage 判机器人（前台同口径）。
                    s.setBlockNetworkImage(false);
                    s.setUseWideViewPort(true);
                    s.setLoadWithOverviewMode(true);
                    s.setSupportMultipleWindows(true);
                    s.setJavaScriptCanOpenWindowsAutomatically(true);
                    if (Build.VERSION.SDK_INT >= 21) {
                        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                    }
                    String ua = MirrorNativeKit.getWebUaForOrigin(appCtx, sink.fSiteOrigin);
                    if (ua != null && ua.length() > 0) s.setUserAgentString(ua);
                    cm.setAcceptCookie(true);
                    cm.setAcceptThirdPartyCookies(wv, true);
                    wv.addJavascriptInterface(sink, "MuseWebLoginSink");
                    wv.setDownloadListener(new android.webkit.DownloadListener() {
                        @Override public void onDownloadStart(String url, String ua2, String cd,
                                                              String mt, long len) {
                            MirrorNativeKit.appendDiagLogEx(appCtx, "WARN", "bg-relogin-dl",
                                    sink.fOriginHost, 0, "已拦截后台重登页发起的异常下载请求", false);
                        }
                    });
                    wv.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public boolean onJsAlert(WebView view, String u, String msg, JsResult result) {
                            if (result != null) result.confirm();
                            return true;
                        }
                        @Override
                        public boolean onJsConfirm(WebView view, String u, String msg, JsResult result) {
                            if (result != null) result.confirm();
                            return true;
                        }
                        @Override
                        public boolean onCreateWindow(WebView view, boolean isDialog,
                                                      boolean isUserGesture, android.os.Message resultMsg) {
                            if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) return false;
                            final WebView tmp = new WebView(appCtx);
                            try {
                                Class<?> pCls2 = Class.forName("com.adcc.relaypreview.WebViewProfileBridge");
                                java.lang.reflect.Method pM2 = pCls2.getMethod("attachProfileIfSupported", WebView.class, String.class);
                                pM2.invoke(null, tmp, sink.acctKey);
                            } catch (Throwable ignoredProfileTmp) {}
                            tmp.setWebViewClient(new WebViewClient() {
                                private boolean redirected = false;
                                private boolean redirectToMain(String targetUrl) {
                                    if (redirected) return true;
                                    redirected = true;
                                    try { tmp.stopLoading(); tmp.destroy(); } catch (Exception ignored) {}
                                    if (targetUrl != null && MirrorNativeKit.isHttpOrHttpsUrl(targetUrl)
                                            && !WorkspaceKit.isDisallowedHostLiteral(MirrorNativeKit.hostOfUrl(targetUrl))
                                            && sink.wvRef[0] != null && !sink.finished.get()) {
                                        if (!sink.pwMode || MainActivity.isExactOriginForPw(
                                                sink.fSiteOrigin, targetUrl)) {
                                            sink.wvRef[0].loadUrl(targetUrl);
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
                    wv.setWebViewClient(new WebViewClient() {
                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                            WebResourceResponse blocked =
                                    MainActivity.maybeBlockOffscreenResource(req, true);
                            return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
                        }
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                            Uri u = req != null ? req.getUrl() : null;
                            if (u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                                    || WorkspaceKit.isDisallowedHostLiteral(u.getHost())) return true;
                            if (sink.pwMode && !MainActivity.isExactOriginForPw(
                                    sink.fSiteOrigin, u.toString())) {
                                return true;
                            }
                            return false;
                        }
                        @Override
                        public void onPageFinished(WebView v, String u) {
                            if (sink.finished.get() || u == null || u.startsWith("about:") || u.contains("/__muse_ls_sandbox")) return;
                            String hostU = MirrorNativeKit.hostOfUrl(u);
                            // 身份核实前不存 OAuth 快照：登录中途可能是
                            // 错误账号，提前落槽会串号。核实后统一保存。
                            if ("github.com".equalsIgnoreCase(hostU) || hostU.endsWith(".github.com")
                                    || "connect.linux.do".equalsIgnoreCase(hostU)
                                    || "linux.do".equalsIgnoreCase(hostU)) {
                                try {
                                    activeCm.flush();
                                    if (activeCm != CookieManager.getInstance()) CookieManager.getInstance().flush();
                                } catch (Exception ignoredFl) {}
                            }
                            sink.scheduleEval(120L);
                        }
                        @Override
                        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                            boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                            MirrorNativeKit.appendDiagLogEx(appCtx, "CRASH", "webview-crash", "bgrelogin", 0,
                                    "后台重登离屏 WebView 渲染进程退出 didCrash=" + crashed, true);
                            sink.finish(human("unknown"));
                            return true;
                        }
                        @Override
                        public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                            if (req != null && !req.isForMainFrame()) return;
                            String desc = (Build.VERSION.SDK_INT >= 23 && err != null
                                    && err.getDescription() != null)
                                    ? err.getDescription().toString() : "network_error";
                            if (desc != null && desc.contains("ERR_ABORTED")) return;
                            if (!sink.finished.get()) sink.finish(human("net-error"));
                        }
                        @Override
                        public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                            if (handler != null) handler.cancel();
                            if (!sink.finished.get()) sink.finish(human("net-error"));
                        }
                    });
                    android.util.DisplayMetrics dm = appCtx.getResources().getDisplayMetrics();
                    int vpW = (dm != null && dm.widthPixels > 0) ? dm.widthPixels : 1080;
                    int vpH = (dm != null && dm.heightPixels > 0) ? dm.heightPixels : 1920;
                    int wSpec = View.MeasureSpec.makeMeasureSpec(vpW, View.MeasureSpec.EXACTLY);
                    int hSpec = View.MeasureSpec.makeMeasureSpec(vpH, View.MeasureSpec.EXACTLY);
                    wv.measure(wSpec, hSpec);
                    wv.layout(0, 0, vpW, vpH);
                    wv.setVisibility(View.VISIBLE);
                    wv.onResume();
                    try { wv.resumeTimers(); } catch (Exception ignoredTimers) {}
                    if (isReloginCk) {
                        // 清空本站 WebView localStorage/sessionStorage，防止 LS 令牌站不退出直接回跳首页假算重登。
                        wv.loadDataWithBaseURL(sink.fSiteOrigin + "/__muse_ls_sandbox",
                                "<!doctype html><script>try{localStorage.clear();sessionStorage.clear();}catch(e){}</script>",
                                "text/html", "UTF-8", null);
                        sink.mainHandler.postDelayed(new Runnable() {
                            @Override public void run() {
                                if (!sink.finished.get() && sink.wvRef[0] != null) {
                                    try { sink.wvRef[0].loadUrl(fLoginUrl); } catch (Exception ignoredLoad) {}
                                }
                            }
                        }, 160L);
                    } else {
                        wv.loadUrl(fLoginUrl);
                    }
                } catch (Throwable t) {
                    MirrorNativeKit.appendDiagLogEx(appCtx, "ERR", "bg-relogin", sink.fName, 0,
                            "后台重登 WebView 创建失败：" + MirrorNativeKit.formatThrowableBrief(t), false);
                    sink.finish(human("unknown"));
                }
            }
        });

        final Runnable genWatchdog = new Runnable() {
            @Override public void run() {
                if (sink.finished.get()) return;
                if (MainActivity.originSessionGeneration(siteOrigin) != gen) {
                    sink.finish(human("session_switched"));
                    return;
                }
                /* 前台一键签到同样需要后台重登完成，不因 MainActivity resumed 自杀回滚 */
                sink.mainHandler.postDelayed(this, 1000L);
            }
        };
        sink.mainHandler.postDelayed(genWatchdog, 1000L);
        boolean completed;
        boolean interruptedWait = false;
        try {
            completed = sink.latch.await(budget, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ie) {
            completed = false;
            interruptedWait = true;
        }
        if (!completed) {
            sink.mainHandler.post(new Runnable() {
                @Override public void run() { sink.finish(human("timeout")); }
            });
            long destroyDeadline = System.currentTimeMillis() + 30000L;
            while (sink.latch.getCount() > 0 && System.currentTimeMillis() < destroyDeadline) {
                try { sink.latch.await(5L, TimeUnit.SECONDS); }
                catch (InterruptedException ie) { interruptedWait = true; }
            }
        }
        if (interruptedWait) Thread.currentThread().interrupt();
        sink.mainHandler.removeCallbacks(genWatchdog);
        result = sink.resultRef[0] != null ? sink.resultRef[0] : human("unknown");
        String execUid = result.optString("userId", "").trim();
        String resultStage = result.optString("stage", "");
        // identityBindable: 本账号从未绑定 uid 时，本次重登用的是该账号
        // 自己的 OAuth 快照/密码库，执行 uid 可首次绑定；双空/不一致仍拒。
        boolean identityBindable = "done".equals(resultStage)
                && execUid.length() > 0 && expectedUid.length() == 0;
        boolean identityVerified = "done".equals(resultStage)
                && execUid.length() > 0
                && (identityBindable || execUid.equals(expectedUid));
        try { result.put("identityBindable", identityBindable); } catch (Exception ignored) {}
        try { result.put("identityVerified", identityVerified); } catch (Exception ignored) {}
        if (identityVerified) {
            try {
                CookieManager cmSave = CookieManager.getInstance();
                CookieManager profileCmSave = MainActivity.resolveAccountProfileCookieManager(acctKey, false);
                for (String org : origins) {
                    MainActivity.awaitCookieManagerBarrier(cmSave, org);
                    if (profileCmSave != null) {
                        MainActivity.awaitCookieManagerBarrier(profileCmSave, org);
                    }
                    Long og = originGens.get(org);
                    MainActivity.saveOriginCookieSnapshotChecked(ctx, org, acctKey,
                            og != null ? og.longValue() : gen);
                }
                // 密码模式未使用 OAuth，不回写 live OAuth Cookie 覆盖或串号他账号槽位。
                if (!pwMode && profileCmSave != null) profileCmSave.flush();
                if (!pwMode) MainActivity.saveOAuthCookieSnapshot(ctx, acctKey);
            } catch (Throwable ignored) {}
        } else {
            // 延迟到 finally 释放 EXECUTING_ORIGINS 后再执行回滚，
            // 避免 rollbackOriginAcct -> ensureOriginAcctActive 被本类的 isOriginExecuting 自锁拒绝！
            needRollback = true;
            rollbackStage = resultStage;
            // R3 精准收口：仅在 OAuth 已完成登录却身份不符/未核实（可能留下他人 OAuth 会话）时
            // 清理 OAuth live；超时/人机盾/网络失败绝不连坐清空全 App 的 GitHub/Linux.do 会话。
            needClearOAuthLive = !pwMode && ("done".equals(resultStage) || sink.acted.get() > 0); /* 已点过登录/authorize 后超时也清错号残留并恢复 prev 快照；未 acted 纯超时保留健康会话 */
        }
        } finally {
            for (String org : origins) EXECUTING_ORIGINS.remove(org);
        }
        if (needRollback) {
            for (String org : origins) {
                try {
                    MainActivity.rollbackOriginAcct(ctx, org, prevActive.get(org), acctKey);
                } catch (Throwable ignoredRb) {}
            }
            if (needClearOAuthLive) {
                try {
                    MainActivity.clearOAuthLiveCookies(ctx, prevActive.get(siteOrigin));
                } catch (Throwable ignoredOAuthRb) {}
            }
            MirrorNativeKit.appendDiagLog(ctx, "bg-relogin", st.optString("name", ""), 0,
                    "后台重登身份未核实（stage=" + rollbackStage
                            + "，clearOAuthLive=" + needClearOAuthLive
                            + "），未存快照并已释放执行锁后回滚会话槽防串号");
        }
        return result;
    }
}
