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

import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * R52/J-37 后台页面模式签到真执行器：Job 线程调用、主线程建离屏 WebView、
 * 复用前台 ACT_JS 与会话切槽/LS 同步口径，执行完即销毁。
 *
 * 约束与兜底（真机未验项见报告）：
 *  - 无窗口 attach：measure/layout + VISIBLE + onResume 缓解可见性判定；
 *    Turnstile 若仍过不了，ACT_JS 报 challenge 回落前台通知，绝不假标。
 *  - 全局串行（EXEC_LOCK），同源多账号靠切槽 + LS 同步隔离；
 *    LoginActivity 前台活跃时跳过（不打断用户手动登录/签到）。
 *  - 站级代理 WebView 走不了：降级 pending 明示，不直连冒险。
 *  - 只打开本站同源签到页；ACT_JS 只注入同源页面；跨源跳转判需重登/不符。
 *  - 超时强制 stopLoading + destroy，迟到回调按 finished 标志丢弃，防迟到点击。
 * 调用方须已持有 refresh+checkin 锁并写好防重守卫（write-ahead）。
 */
final class BgPageActExecutor {
    private BgPageActExecutor() {}

    private static final Object EXEC_LOCK = new Object();
    private static final java.util.Set<String> EXECUTING_ORIGINS =
            java.util.Collections.synchronizedSet(new java.util.HashSet<String>());

    /** 前台切槽/webAct 据此避让：后台执行中的 origin 不许切会话槽。 */
    static boolean isOriginExecuting(String origin) {
        String norm = MirrorNativeKit.originOfUrl(origin == null ? "" : origin);
        return norm.length() > 0 && EXECUTING_ORIGINS.contains(norm);
    }
    private static final long MAX_BUDGET_MS = 60000L;
    private static final long MIN_BUDGET_MS = 8000L;
    private static final long RESERVE_MS = 5000L;

    private static JSONObject skipped(String reason) {
        JSONObject o = new JSONObject();
        try { o.put("skipped", reason); } catch (Exception ignored) {}
        return o;
    }

    private static JSONObject errorResult(String error) {
        JSONObject o = new JSONObject();
        try { o.put("error", error); } catch (Exception ignored) {}
        return o;
    }

    /** 明确未注入/未点击的错误：清守卫回落，不按 ambiguous 堵全天。 */
    private static JSONObject preClickError(String msg) {
        JSONObject o = errorResult(msg);
        try { o.put("preClick", true); } catch (Exception ignored) {}
        return o;
    }

    /** LS 快照/回收 userRaw 里的 uid（id/user_id/uid），无则空。 */
    private static String lsUserIdOf(String userRaw) {
        if (userRaw == null || userRaw.trim().length() == 0) return "";
        try {
            JSONObject u = new JSONObject(userRaw);
            String id = u.optString("id", "");
            if (id.length() == 0 && u.has("id") && !u.isNull("id")) id = String.valueOf(u.optLong("id", 0L));
            if (id.length() == 0 || "0".equals(id)) id = u.optString("user_id", u.optString("uid", ""));
            return id.trim();
        } catch (Exception e) {
            return "";
        }
    }

    private static String credUidOf(JSONObject cred) {
        if (cred == null) return "";
        String uid = cred.optString("webUserId", cred.optString("userId", "")).trim();
        if (uid.length() == 0) uid = lsUserIdOf(cred.optString("webUserRaw", ""));
        return uid;
    }

    /** R3：LS 令牌快照 uid 校验——快照 auth_user uid 与账号 cred uid
     * 都已知且不一致 = 他人令牌，绝不注入/落盘防串号。 */
    private static boolean lsSnapUidMismatch(String snapUserRaw, JSONObject cred) {
        String snapUid = lsUserIdOf(snapUserRaw);
        String credUid = credUidOf(cred);
        return snapUid.length() > 0 && credUid.length() > 0 && !snapUid.equals(credUid);
    }

    /** LS 同步 pairs（前台 syncAcctWebStorage 同口径）；null = 本站无需同步。 */
    private static JSONObject buildLsPairs(Context ctx, JSONObject st, JSONObject cred,
                                           String siteOrigin, String acctKey, boolean hasPeer) {
        try {
            String fam = st.optString("adapterResolved", "");
            if (fam.length() == 0) fam = "webview".equals(st.optString("type", "")) ? "sub2" : "newapi";
            JSONObject nativeSnap = null;
            String snapRaw = MirrorNativeKit.getAcctLs(ctx, siteOrigin, acctKey);
            if (snapRaw != null && snapRaw.length() > 2) {
                try { nativeSnap = new JSONObject(snapRaw); } catch (Exception ignored) {}
            }
            if (nativeSnap != null && lsSnapUidMismatch(
                    nativeSnap.optString("auth_user", nativeSnap.optString("user", "")), cred)) {
                // 他人 LS 快照整份丢弃，只用本账号 cred 令牌同步。
                nativeSnap = null;
            }
            boolean hasCustomSnap = nativeSnap != null && nativeSnap.length() > 0;
            String webToken = cred != null ? cred.optString("webToken", "") : "";
            String webRefresh = cred != null ? cred.optString("webRefresh", "") : "";
            String webAccess = cred != null ? cred.optString("webAccessToken", "") : "";
            String webUserRaw = cred != null ? cred.optString("webUserRaw", "") : "";
            boolean hasAnyAuth = webToken.length() > 0 || webRefresh.length() > 0
                    || webAccess.length() > 0 || webUserRaw.length() > 0 || hasCustomSnap;
            boolean needSync = hasPeer || (hasAnyAuth && ("sub2".equals(fam) || "voapi".equals(fam) || hasCustomSnap));
            if (!needSync) return null;
            JSONObject pairs = new JSONObject();
            if (hasPeer) {
                pairs.put("auth_token", "");
                pairs.put("refresh_token", "");
                pairs.put("access_token", "");
                pairs.put("token", "");
                pairs.put("auth_user", "");
                pairs.put("user", "");
                pairs.put("__clearSess", "1");
                pairs.put("__clearLsOnly", "1");
            }
            if (nativeSnap != null) {
                java.util.Iterator<String> it = nativeSnap.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    pairs.put(k, nativeSnap.opt(k));
                }
            }
            if (webToken.length() > 0) {
                pairs.put("auth_token", webToken);
                pairs.put("token", webToken);
            }
            if (webAccess.length() > 0) pairs.put("access_token", webAccess);
            else if (webToken.length() > 0) pairs.put("access_token", webToken);
            if (webRefresh.length() > 0) pairs.put("refresh_token", webRefresh);
            else if (hasPeer) pairs.put("refresh_token", "");
            if (webUserRaw.length() > 0) {
                pairs.put("auth_user", webUserRaw);
                pairs.put("user", webUserRaw);
            } else if ("newapi".equals(fam) && pairs.optString("user", "").length() == 0 && cred != null) {
                String uid = cred.optString("webUserId", cred.optString("userId", ""));
                if (uid.length() > 0) {
                    JSONObject synth = new JSONObject();
                    try { synth.put("id", Long.parseLong(uid)); }
                    catch (Exception e) { synth.put("id", uid); }
                    pairs.put("user", synth.toString());
                }
            }
            return pairs;
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * 同步执行一次后台页面签到（阻塞调用线程，预算内返回）。
     * 返回 ACT_JS 原始结果 JSON，或 {skipped:reason}（未执行，调用方回落 pending），
     * 或 {timeout:true}/{error:...}（结果未知，调用方按 ambiguous 处理）。
     * 附带 _lsCapture（页面 LS 轮换令牌回收，调用方 CAS 落 cred）。
     */
    public static final class Sink {
        String nonce;
        String cbId;
        String lsToken;
        String fUrl;
        String fSiteOrigin;
        String fName;
        long gen;
        JSONObject lsPairs;
        JSONObject hint;
        Context appCtx;
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicBoolean finished = new AtomicBoolean(false);
        /** 超时/中断取消标记：置位后所有迟到回调（report/needVisible/
         *  onPageFinished/延迟注入 ACT_JS/LS 写/loadPage/gen 看门狗）
         *  一律自废，不再注入、不再点击、不再回报成功。finish() 本身
         *  仍可执行（销毁 WebView + 放 latch），且与各回调同在主线程
         *  串行，finished CAS 保证只终局一次。 */
        final AtomicBoolean cancelled = new AtomicBoolean(false);

        boolean isDead() {
            return finished.get() || cancelled.get();
        }

        /** 调用线程超时时置取消标记，并把销毁排到主线程队列最前，
         *  抢在已排队的延迟注入/开页 runnable 之前执行。 */
        void cancel(final JSONObject timeoutResult) {
            if (!cancelled.compareAndSet(false, true)) return;
            mainHandler.postAtFrontOfQueue(new Runnable() {
                @Override public void run() { finish(timeoutResult); }
            });
        }
        final AtomicBoolean promoted = new AtomicBoolean(false);
        final AtomicBoolean pageLoaded = new AtomicBoolean(false);
        final AtomicBoolean actReported = new AtomicBoolean(false);
        final AtomicBoolean actInjected = new AtomicBoolean(false);
        final JSONObject[] resultRef = new JSONObject[1];
        final WebView[] wvRef = new WebView[1];
        final Handler mainHandler = new Handler(Looper.getMainLooper());
        @JavascriptInterface
        public void report(final String n, final String cb, final String payload) {
            if (n == null || !nonce.equals(n) || cb == null) return;
            mainHandler.post(new Runnable() {
                @Override public void run() {
                    if (isDead()) return;
                    if (MainActivity.originSessionGeneration(fSiteOrigin) != gen) {
                        finish(errorResult("session switched"));
                        return;
                    }
                    JSONObject parsed = null;
                    try { parsed = new JSONObject(payload == null ? "{}" : payload); }
                    catch (Exception ignored) {}
                    if ((cbId + "-ls").equals(cb)) {
                        // LS 同步完成（成败都继续开页，与前台 4s 竞速后继续同口径）
                        loadPage();
                        return;
                    }
                    if ((cbId + "-cap").equals(cb)) {
                        if (resultRef[0] != null && parsed != null) {
                            try { resultRef[0].put("_lsCapture", parsed); } catch (Exception ignored) {}
                        }
                        finish(resultRef[0]);
                        return;
                    }
                    if (!cbId.equals(cb)) return;
                    if (!actReported.compareAndSet(false, true)) return;
                    resultRef[0] = parsed != null ? parsed : errorResult("act parse failed");
                    String capUrl = wvRef[0] != null ? wvRef[0].getUrl() : null;
                    if (lsPairs != null && wvRef[0] != null && capUrl != null
                            && fSiteOrigin.equals(MirrorNativeKit.originOfUrl(capUrl))
                            && !resultRef[0].optBoolean("needLogin", false)) {
                        // 回收页面轮换后的 LS 令牌，防下次同步用陈旧 refresh 触发令牌族吊销。
                        try {
                            wvRef[0].evaluateJavascript(MainActivity.LS_CAPTURE_JS + "("
                                    + JSONObject.quote(nonce) + "," + JSONObject.quote(cbId + "-cap") + ")", null);
                            mainHandler.postDelayed(new Runnable() {
                                @Override public void run() { if (!isDead()) finish(resultRef[0]); }
                            }, 3000L);
                            return;
                        } catch (Exception ignored) {}
                    }
                    finish(resultRef[0]);
                }
            });
        }

        @JavascriptInterface
        public void needVisible(final String n, final String cb, final boolean want) {
            if (n == null || !nonce.equals(n) || !cbId.equals(cb)) return;
            mainHandler.post(new Runnable() {
                @Override public void run() {
                    if (isDead() || wvRef[0] == null) return;
                    promoted.set(want);
                    try {
                        wvRef[0].setVisibility(View.VISIBLE);
                        wvRef[0].getSettings().setBlockNetworkImage(!want);
                        wvRef[0].onResume();
                        try { wvRef[0].resumeTimers(); } catch (Exception ignoredTimers) {}
                    } catch (Exception ignored) {}
                }
            });
        }

        void loadPage() {
            if (isDead() || wvRef[0] == null) return;
            if (!pageLoaded.compareAndSet(false, true)) return;
            try { wvRef[0].loadUrl(fUrl); }
            catch (Exception e) { finish(errorResult("act load failed")); }
        }

        void finish(JSONObject r) {
            if (!finished.compareAndSet(false, true)) return;
            resultRef[0] = r != null ? r : errorResult("empty result");
            destroyView();
            latch.countDown();
        }

        void destroyView() {
            WebView wv = wvRef[0];
            wvRef[0] = null;
            if (wv == null) return;
            try { wv.stopLoading(); } catch (Exception ignored) {}
            try { wv.loadUrl("about:blank"); } catch (Exception ignored) {}
            try { wv.removeJavascriptInterface("MuseWebActSink"); } catch (Exception ignored) {}
            try { wv.removeJavascriptInterface("MuseWebLsSink"); } catch (Exception ignored) {}
            try { wv.onPause(); } catch (Exception ignored) {}
            try { wv.destroy(); } catch (Exception ignored) {}
        }
    }

    /** 仅站级配置代理才降级：direct 与系统代理 WebView 本就能走。 */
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

    static JSONObject execute(Context ctx, JSONObject st, JSONObject cred, String acctKey,
                              boolean hasSameOriginPeer, long deadlineMs) {
        synchronized (EXEC_LOCK) {
            return executeLocked(ctx, st, cred, acctKey, hasSameOriginPeer, deadlineMs);
        }
    }

    private static JSONObject executeLocked(Context ctx, JSONObject st, JSONObject cred,
                                            String acctKey, boolean hasPeer, long deadlineMs) {
        if (ctx == null || st == null || acctKey == null || acctKey.length() == 0) {
            return skipped("page_exec_mismatch");
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            // 主线程调用会死等 latch；后台链恒在 Job 线程，此为防御。
            return skipped("page_exec_mismatch");
        }
        final long execStartMs = System.currentTimeMillis();
        long budget = MAX_BUDGET_MS;
        if (deadlineMs > 0L) {
            budget = Math.min(budget, deadlineMs - execStartMs - RESERVE_MS);
        }
        if (budget < MIN_BUDGET_MS) return skipped("page_exec_timeout");
        // 共享总 deadline：执行等待 + 超时销毁确认共用同一个上限
        // （调用方 deadline，或无 deadline 时 start+60s 预算+5s 销毁
        // 预留），不再是 60s 执行 + 另加 60s 销毁。
        final long sharedDeadlineMs = deadlineMs > 0L
                ? deadlineMs : execStartMs + MAX_BUDGET_MS + RESERVE_MS;
        // TierA bgAllowed 判断源统一原生同步表（覆盖 bgMeta JS 自报）。
        StationPackNative.applyNativeBgState(ctx, st);
        String url = BgPageExecLogic.resolvePageUrl(st);
        if (url == null || !MirrorNativeKit.isHttpOrHttpsUrl(url)) {
            return skipped("page_exec_mismatch");
        }
        String siteOrigin = MirrorNativeKit.originOfUrl(st.optString("siteUrl", st.optString("url", "")));
        String pageOrigin = MirrorNativeKit.originOfUrl(url);
        if (siteOrigin.length() == 0 || !siteOrigin.equals(pageOrigin)) {
            return skipped("page_exec_mismatch");
        }
        if (MainActivity.isMainResumed()) {
            // App 在前台时不切会话槽打断用户，前台自动签到/手动处理兜底。
            MirrorNativeKit.appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                    "App 在前台，后台页面签到跳过留 pending，不切会话槽打断用户");
            return skipped("page_exec_human");
        }
        if (LoginActivity.isActive()) {
            MirrorNativeKit.appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                    "前台登录页活跃，后台页面签到跳过留 pending，不打断用户");
            return skipped("page_exec_human");
        }
        String siteUrl = st.optString("siteUrl", st.optString("url", ""));
        if (hasStationProxy(ctx, siteOrigin)) {
            MirrorNativeKit.appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                    "本站配了站级代理，离屏 WebView 无法走代理，降级 pending 前台处理");
            return skipped("page_exec_proxy");
        }
        Uri uri = Uri.parse(url);
        if (WorkspaceKit.isDisallowedHostLiteral(uri.getHost())
                && !WorkspaceKit.isUserConfiguredStationUrl(ctx, siteUrl)) {
            return skipped("page_exec_mismatch");
        }
        if (!WorkspaceKit.isUserConfiguredStationUrl(ctx, siteUrl)) {
            try {
                WorkspaceKit.validatePublicUrl(ctx, url);
            } catch (Exception e) {
                MirrorNativeKit.appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                        "签到页域名安全校验未过，降级 pending：" + MirrorNativeKit.formatThrowableBrief(e));
                return skipped("page_exec_mismatch");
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
        for (String org : origins) {
            boolean okSwitch = false;
            try { okSwitch = MainActivity.ensureOriginAcctActive(ctx, org, acctKey); }
            catch (Throwable ignored) {}
            if (!okSwitch) {
                MirrorNativeKit.appendDiagLog(ctx, "bg-page", st.optString("name", ""), 0,
                        "账号会话切槽未确认（" + org + "），降级 pending 防串号");
                return skipped("page_exec_session");
            }
        }
        final long gen = MainActivity.originSessionGeneration(siteOrigin);
        final java.util.Map<String, Long> originGens = new java.util.HashMap<String, Long>();
        for (String org : origins) originGens.put(org, MainActivity.originSessionGeneration(org));
        EXECUTING_ORIGINS.addAll(origins);
        try {
        final JSONObject lsPairs = buildLsPairs(ctx, st, cred, siteOrigin, acctKey, hasPeer);
        final JSONObject hint = BgPageExecLogic.buildHint(st);
        final String nonce = UUID.randomUUID().toString();
        final String cbId = "bgpage-" + UUID.randomUUID().toString().substring(0, 8);
        final String lsToken = UUID.randomUUID().toString().substring(0, 12);
        final Context appCtx = ctx.getApplicationContext();
        final String fUrl = url;
        final String fSiteOrigin = siteOrigin;
        final String fName = st.optString("name", "");

        final Sink sink = new Sink();
        sink.nonce = nonce;
        sink.cbId = cbId;
        sink.lsToken = lsToken;
        sink.fUrl = fUrl;
        sink.fSiteOrigin = fSiteOrigin;
        sink.fName = fName;
        sink.gen = gen;
        sink.lsPairs = lsPairs;
        sink.hint = hint;
        sink.appCtx = appCtx;

        sink.mainHandler.post(new Runnable() {
            @Override public void run() {
                if (sink.isDead()) return;
                try {
                    WebView wv = new WebView(appCtx);
                    CookieManager cm = CookieManager.getInstance();
                    try {
                        Class<?> pCls = Class.forName("com.adcc.relaypreview.WebViewProfileBridge");
                        java.lang.reflect.Method pM = pCls.getMethod("attachProfileAndGetCookieManager", WebView.class, String.class);
                        Object pCm = pM.invoke(null, wv, acctKey);
                        if (pCm instanceof CookieManager) cm = (CookieManager) pCm;
                    } catch (Throwable ignoredProfileFallback) {}
                    sink.wvRef[0] = wv;
                    WebSettings s = wv.getSettings();
                    MainActivity.hardenRemoteWebSettings(s);
                    s.setBlockNetworkImage(true);
                    s.setUseWideViewPort(true);
                    s.setLoadWithOverviewMode(true);
                    s.setJavaScriptCanOpenWindowsAutomatically(false);
                    if (Build.VERSION.SDK_INT >= 21) {
                        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                    }
                    String ua = MirrorNativeKit.getWebUaForOrigin(appCtx, fSiteOrigin);
                    if (ua != null && ua.length() > 0) s.setUserAgentString(ua);
                    cm.setAcceptCookie(true);
                    cm.setAcceptThirdPartyCookies(wv, true);
                    wv.addJavascriptInterface(sink, "MuseWebActSink");
                    wv.addJavascriptInterface(sink, "MuseWebLsSink");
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
                    });
                    wv.setWebViewClient(new WebViewClient() {
                        @Override
                        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                            try {
                                if (req != null && req.isForMainFrame() && req.getUrl() != null) {
                                    String uStr = req.getUrl().toString();
                                    if (uStr.startsWith(fSiteOrigin + "/__muse_ls_sandbox")
                                            && uStr.contains("r=" + lsToken)) {
                                        Map<String, String> hdrs = new HashMap<String, String>();
                                        hdrs.put("Cache-Control", "no-store, no-cache, must-revalidate");
                                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", hdrs,
                                                new ByteArrayInputStream(
                                                        "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>"
                                                                .getBytes("UTF-8")));
                                    }
                                }
                            } catch (Exception ignored) {}
                            WebResourceResponse blocked =
                                    MainActivity.maybeBlockOffscreenResource(req, sink.promoted.get());
                            return blocked != null ? blocked : super.shouldInterceptRequest(v, req);
                        }

                        @Override
                        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                            Uri u = req != null ? req.getUrl() : null;
                            return sink.isDead() || u == null || !MirrorNativeKit.isHttpOrHttpsUrl(u.toString())
                                    || WorkspaceKit.isDisallowedHostLiteral(u.getHost());
                        }

                        @Override
                        public void onPageFinished(WebView v, final String u) {
                            if (sink.isDead() || u == null || u.startsWith("about:")) return;
                            if (u.contains("/__muse_ls_sandbox")) {
                                if (!u.contains("r=" + lsToken)) return;
                                if (lsPairs == null) { sink.loadPage(); return; }
                                sink.mainHandler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (sink.isDead() || sink.wvRef[0] == null) return;
                                        try {
                                            sink.wvRef[0].evaluateJavascript(MainActivity.LS_WRITE_JS + "("
                                                    + JSONObject.quote(nonce) + ","
                                                    + JSONObject.quote(cbId + "-ls") + ","
                                                    + JSONObject.quote(lsPairs.toString()) + ")", null);
                                        } catch (Exception e) {
                                            sink.loadPage();
                                        }
                                    }
                                }, 50L);
                                // LS 写回执丢失兜底：4s 后直接开页（前台同口径竞速）。
                                sink.mainHandler.postDelayed(new Runnable() {
                                    @Override public void run() {
                                        if (!sink.isDead() && sink.wvRef[0] != null
                                                && sink.wvRef[0].getUrl() != null
                                                && sink.wvRef[0].getUrl().contains("/__muse_ls_sandbox")) {
                                            sink.loadPage();
                                        }
                                    }
                                }, 4000L);
                                return;
                            }
                            String landedOrigin = MirrorNativeKit.originOfUrl(u);
                            if (!fSiteOrigin.equals(landedOrigin)) {
                                // 跨源落页（OAuth/登录跳转）：ACT_JS 不注入跨源页。
                                String low = u.toLowerCase(java.util.Locale.US);
                                if (low.contains("login") || low.contains("sign-in") || low.contains("auth")) {
                                    JSONObject o = new JSONObject();
                                    try {
                                        o.put("needLogin", true);
                                        o.put("clicked", false);
                                        o.put("url", u);
                                    } catch (Exception ignored) {}
                                    sink.finish(o);
                                } else {
                                    sink.finish(preClickError("cross origin landing"));
                                }
                                return;
                            }
                            sink.mainHandler.postDelayed(new Runnable() {
                                @Override public void run() {
                                    if (sink.isDead() || sink.actReported.get() || sink.wvRef[0] == null) return;
                                    if (MainActivity.originSessionGeneration(fSiteOrigin) != gen) {
                                        sink.finish(preClickError("session switched"));
                                        return;
                                    }
                                    String curUrl = sink.wvRef[0].getUrl();
                                    if (curUrl == null || !fSiteOrigin.equals(MirrorNativeKit.originOfUrl(curUrl))) {
                                        sink.finish(preClickError("cross origin before act"));
                                        return;
                                    }
                                    sink.actInjected.set(true);
                                    try {
                                        String hintArg = hint != null ? hint.toString() : "null";
                                        sink.wvRef[0].evaluateJavascript(MainActivity.actJs() + "("
                                                + JSONObject.quote(nonce) + ","
                                                + JSONObject.quote(cbId) + "," + hintArg + ")", null);
                                    } catch (Exception e) {
                                        sink.finish(errorResult("act eval failed"));
                                    }
                                }
                            }, 220L);
                        }

                        private void mainError() {
                            if (sink.isDead()) return;
                            sink.finish(sink.actInjected.get()
                                    ? errorResult("load failed") : preClickError("load failed"));
                        }

                        @Override
                        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                            boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
                            MirrorNativeKit.appendDiagLogEx(appCtx, "CRASH", "webview-crash", "bgpage", 0,
                                    "后台签到离屏 WebView 渲染进程退出 didCrash=" + crashed, true);
                            sink.finish(sink.actInjected.get()
                                    ? errorResult("render process gone") : preClickError("render process gone"));
                            return true;
                        }

                        @Override
                        public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                            if (req != null && !req.isForMainFrame()) return;
                            String desc = (Build.VERSION.SDK_INT >= 23 && err != null && err.getDescription() != null)
                                    ? err.getDescription().toString() : "";
                            if (desc != null && desc.contains("ERR_ABORTED")) return;
                            mainError();
                        }

                        @Override
                        public void onReceivedError(WebView v, int code, String desc, String failUrl) {
                            if (Build.VERSION.SDK_INT >= 23) return;
                            if (desc != null && desc.contains("ERR_ABORTED")) return;
                            mainError();
                        }

                        @Override
                        public void onReceivedSslError(WebView v, SslErrorHandler handler, SslError error) {
                            if (handler != null) handler.cancel();
                            mainError();
                        }
                    });
                    // 无 attach 缓解：按设备真实屏幕像素尺寸布局，保证响应式断点与圈选比例与前台 LoginActivity 一致。
                    android.util.DisplayMetrics dm = appCtx.getResources().getDisplayMetrics();
                    int vpW = (dm != null && dm.widthPixels > 0) ? dm.widthPixels : 1080;
                    int vpH = (dm != null && dm.heightPixels > 0) ? dm.heightPixels : 1920;
                    int wSpec = View.MeasureSpec.makeMeasureSpec(vpW, View.MeasureSpec.EXACTLY);
                    int hSpec = View.MeasureSpec.makeMeasureSpec(vpH, View.MeasureSpec.EXACTLY);
                    wv.measure(wSpec, hSpec);
                    wv.layout(0, 0, vpW, vpH);
                    wv.setVisibility(View.VISIBLE);
                    wv.onResume();
                    // App 隐藏时离屏真执行：全局 timers 可能被前台
                    // onPause 冻结，显式 resumeTimers 防 ACT/Turnstile
                    // 轮询不跑（ckNeedVisible 隐藏不执行残余）。
                    try { wv.resumeTimers(); } catch (Exception ignoredTimers) {}
                    if (lsPairs != null) {
                        wv.loadUrl(fSiteOrigin + "/__muse_ls_sandbox?r=" + lsToken);
                    } else {
                        sink.pageLoaded.set(true);
                        wv.loadUrl(fUrl);
                    }
                } catch (Throwable t) {
                    MirrorNativeKit.appendDiagLogEx(appCtx, "ERR", "bg-page", fName, 0,
                            "后台页面签到 WebView 创建失败：" + MirrorNativeKit.formatThrowableBrief(t), false);
                    sink.finish(preClickError("webview create failed"));
                }
            }
        });

        // gen 看门狗：会话被切走立即销毁，拦串号点击（不只在回报时判 error）。
        final Runnable genWatchdog = new Runnable() {
            @Override public void run() {
                if (sink.isDead()) return;
                if (MainActivity.originSessionGeneration(fSiteOrigin) != gen) {
                    sink.finish(sink.actInjected.get()
                            ? errorResult("session switched") : preClickError("session switched"));
                    return;
                }
                sink.mainHandler.postDelayed(this, 1000L);
            }
        };
        sink.mainHandler.postDelayed(genWatchdog, 1000L);
        // 执行等待也扣掉已花掉的准备时间（切槽/校验），与销毁确认
        // 共享 sharedDeadlineMs：await 上限 = deadline-预留-now。
        long awaitMs = Math.min(budget,
                sharedDeadlineMs - RESERVE_MS - System.currentTimeMillis());
        boolean completed = false;
        boolean interruptedWait = false;
        if (awaitMs > 0L) {
            try {
                completed = sink.latch.await(awaitMs, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ie) {
                completed = false;
                interruptedWait = true;
            }
        }
        JSONObject timeoutResult = null;
        if (!completed) {
            // 超时强制回收：先置 cancelled 使一切迟到回调/延迟注入
            // 自废，再把销毁排到主线程最前；销毁确认只等到共享
            // deadline 为止（预留窗口），不再另加 60s。即使主线程
            // 堵死销毁未确认，cancelled 已保证迟到注入/回报不生效，
            // 已注入页面的 ACT_JS 点击只能靠销毁本身拦（见报告）。
            timeoutResult = new JSONObject();
            try {
                timeoutResult.put("timeout", true);
                timeoutResult.put("aborted", true);
                if (!sink.actInjected.get()) timeoutResult.put("preClick", true);
            } catch (Exception ignored) {}
            sink.cancel(timeoutResult);
            long destroyDeadline = sharedDeadlineMs;
            while (sink.latch.getCount() > 0) {
                long remainMs = destroyDeadline - System.currentTimeMillis();
                if (remainMs <= 0L) break;
                try {
                    sink.latch.await(Math.min(remainMs, 5000L), TimeUnit.MILLISECONDS);
                } catch (InterruptedException ie) {
                    interruptedWait = true;
                }
            }
        }
        if (interruptedWait) Thread.currentThread().interrupt();
        sink.mainHandler.removeCallbacks(genWatchdog);
        // 销毁未确认（latch 未放）时 resultRef 可能还是未终局的中间
        // 结果，必须以 timeout 为准，不能把中间结果当终局回报。
        JSONObject result = (!completed && sink.latch.getCount() > 0)
                ? timeoutResult
                : (sink.resultRef[0] != null ? sink.resultRef[0] : errorResult("empty result"));
        // 回收轮换 Cookie 到该账号快照（先过同步屏障再拍快照，gen 已变则快照层拒绝，防串号）。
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
        } catch (Throwable ignored) {}
        // LS 轮换回收落快照（cred 字段由调用方 CAS 合并）。
        JSONObject cap = result.optJSONObject("_lsCapture");
        if (cap != null && lsSnapUidMismatch(cap.optString("userRaw", ""), cred)
                || (cap != null && cap.optString("userId", "").trim().length() > 0
                    && credUidOf(cred).length() > 0
                    && !cap.optString("userId", "").trim().equals(credUidOf(cred)))) {
            // 回收令牌身份与账号不一致：不落 LS 快照防串号。
            cap = null;
        }
        if (cap != null) {
            try {
                JSONObject snap = new JSONObject();
                String tok = cap.optString("token", "");
                String ref = cap.optString("refresh", "");
                String bearer = cap.optString("bearer", "");
                String userRaw = cap.optString("userRaw", "");
                if (tok.length() > 0) snap.put("auth_token", tok);
                if (ref.length() > 0) snap.put("refresh_token", ref);
                if (bearer.length() > 0) snap.put("access_token", bearer);
                if (userRaw.length() > 0) { snap.put("auth_user", userRaw); snap.put("user", userRaw); }
                if (snap.length() > 0) {
                    JSONObject mergedSnap = new JSONObject();
                    try {
                        String existing = MirrorNativeKit.getAcctLs(ctx, siteOrigin, acctKey);
                        if (existing != null && existing.length() > 2) mergedSnap = new JSONObject(existing);
                        if (lsSnapUidMismatch(mergedSnap.optString("auth_user",
                                mergedSnap.optString("user", "")), cred)) {
                            mergedSnap = new JSONObject();
                        }
                    } catch (Exception ignored) {}
                    java.util.Iterator<String> sk = snap.keys();
                    while (sk.hasNext()) { String k = sk.next(); mergedSnap.put(k, snap.opt(k)); }
                    MirrorNativeKit.saveAcctLs(ctx, siteOrigin, acctKey, mergedSnap.toString());
                }
            } catch (Exception ignored) {}
        }
        return result;
        } finally {
            // 任何异常/提前返回都清 origin 占用，防前台切槽永久避让。
            EXECUTING_ORIGINS.removeAll(origins);
        }
    }
}
