package com.adcc.relaypreview;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.ProxyInfo;
import android.os.Build;
import org.json.JSONObject;

/**
 * MirrorStation (镜站) Rust+Web Mobile Core JNI Bridge (Phase 4 Full Closure).
 * Loads libmirror_core.so and routes all business HTTP/TLS, APK Update Download,
 * Async SSE Streaming, Tavily/Bing/Wikimedia Search & Web Reader, WebDAV Sync,
 * Cross-Platform Protocol Core, Local Workspace FS/Regex/ZIP, and AES-256-GCM
 * Backup Crypto through Rust.
 */
public final class RustCoreBridge {

    public interface StreamCallback {
        void onEvent(String streamId, String payloadJson);
    }

    public interface ProgressCallback {
        void onProgress(String progressJson);
    }

    public interface TokenPersistCallback {
        boolean onPersist(String patchJson);
    }

    private static final boolean AVAILABLE;
    private static final String LOAD_ERROR;

    static {
        boolean ok = false;
        String err = "";
        try {
            System.loadLibrary("mirror_core");
            ok = true;
        } catch (Throwable t) {
            err = t.getMessage() != null ? t.getMessage() : String.valueOf(t);
        }
        AVAILABLE = ok;
        LOAD_ERROR = err;
    }

    private RustCoreBridge() {}

    public static boolean isAvailable() {
        return AVAILABLE;
    }

    public static String getLoadError() {
        return LOAD_ERROR;
    }

    public static String engineInfoJson() {
        if (AVAILABLE) {
            try {
                String res = nativeEngineInfo();
                if (res != null && res.length() > 2) return res;
            } catch (Throwable ignored) {}
        }
        try {
            JSONObject o = new JSONObject();
            o.put("engine", "java-fallback");
            o.put("phase", 8);
            o.put("version", "4.2.2");
            o.put("available", false);
            if (LOAD_ERROR.length() > 0) o.put("reason", LOAD_ERROR);
            return o.toString();
        } catch (Exception e) {
            return "{\"engine\":\"java-fallback\",\"version\":\"4.2.2\"}";
        }
    }

    /** Resolve effective proxy URL for Rust reqwest ("direct", "http://h:p", "socks5h://h:p"). */
    public static String resolveProxySpec(Context ctx, String rawUrl) {
        if (ctx == null || rawUrl == null) return "direct";
        try {
            String origin = MirrorNativeKit.originOfUrl(rawUrl);
            String raw = MirrorNativeKit.getProxyMapJson(ctx);
            JSONObject cfg = null;
            if (raw != null && raw.length() > 2) {
                JSONObject map = new JSONObject(raw);
                cfg = map.optJSONObject(origin);
                if (cfg == null) cfg = map.optJSONObject("_default_");
            }
            if (cfg != null) {
                String mode = cfg.optString("mode", "system");
                if ("direct".equals(mode)) {
                    return "direct";
                } else if ("http".equals(mode) || "socks".equals(mode)) {
                    String host = cfg.optString("host", "").trim();
                    int port = cfg.optInt("port", 0);
                    if (host.length() > 0 && !host.matches(".*[\\s/@].*") && port > 0 && port <= 65535) {
                        return ("socks".equals(mode) ? "socks5h://" : "http://") + formatProxyHost(host) + ":" + port;
                    }
                    // Fail-closed: configured http/socks proxy with invalid host/port must never silently fall through to direct/system.
                    return "invalid://proxy-config";
                }
            }
            if (Build.VERSION.SDK_INT >= 23) {
                ConnectivityManager cm = (ConnectivityManager)
                        ctx.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    ProxyInfo dp = cm.getDefaultProxy();
                    if (dp != null && dp.getHost() != null && dp.getHost().trim().length() > 0 && dp.getPort() > 0) {
                        return "http://" + formatProxyHost(dp.getHost().trim()) + ":" + dp.getPort();
                    }
                }
            }
        } catch (Throwable ignored) {}
        return "direct";
    }

    private static String formatProxyHost(String host) {
        if (host == null) return "";
        String h = host.trim();
        if (h.contains(":") && !(h.startsWith("[") && h.endsWith("]"))) {
            return "[" + h + "]";
        }
        return h;
    }

    private static JSONObject safeJsonObj(String raw, String fallback) throws Exception {
        if (raw == null || raw.length() < 2) return new JSONObject(fallback);
        return sanitizeRustError(new JSONObject(raw));
    }

    /** J-48/R33: Rust panic payloads must not reach JS verbatim. Any
     *  error/message field containing panic markers is replaced with the
     *  generic code "rust_panic" (aligned with the Rust-side generic code). */
    static JSONObject sanitizeRustError(JSONObject o) {
        if (o == null) return o;
        try {
            String[] fields = new String[]{"error", "message", "reason"};
            for (String f : fields) {
                String v = o.optString(f, "");
                String low = v.toLowerCase(java.util.Locale.US);
                if (low.contains("panic") || low.contains("thread '") && low.contains("panicked")
                        || low.contains("rust_backtrace") || low.contains("stack backtrace")) {
                    o.put(f, "rust_panic");
                    o.put("errorCode", "rust_panic");
                }
            }
        } catch (Exception ignored) {}
        return o;
    }

    static String sanitizeRustErrorJson(String raw) {
        if (raw == null || raw.length() < 2) return raw;
        String low = raw.toLowerCase(java.util.Locale.US);
        if (!low.contains("panic") && !low.contains("stack backtrace")) return raw;
        try { return sanitizeRustError(new JSONObject(raw)).toString(); }
        catch (Exception e) { return "{\"ok\":false,\"error\":\"rust_panic\",\"errorCode\":\"rust_panic\"}"; }
    }

    /** R51/J-03: propagate app-lock state into the Rust gateway guard.
     *  JNI symbol provided by the Rust side; old .so without it is a no-op. */
    public static void setAppLocked(boolean locked) {
        if (!AVAILABLE) return;
        try { nativeSetAppLocked(locked); } catch (Throwable ignored) {}
    }

    public static JSONObject httpFetch(Context ctx, String reqId, String url, String method,
                                       JSONObject headers, String body, int timeoutMs,
                                       boolean withSession, boolean allowPrivateFirstHop,
                                       String batchId, String defaultUa) throws Exception {
        return httpFetchEx(ctx, reqId, url, method, headers, body, timeoutMs,
                4 * 1024 * 1024, 4, withSession, false, false,
                allowPrivateFirstHop, batchId, defaultUa);
    }

    public static JSONObject httpFetchEx(Context ctx, String reqId, String url, String method,
                                         JSONObject headers, String body, int timeoutMs,
                                         int maxBytes, int maxRedirects,
                                         boolean withSession, boolean strictSameOriginRedirect,
                                         boolean forbidCrossOrigin307308, boolean allowPrivateFirstHop,
                                         String batchId, String defaultUa) throws Exception {
        JSONObject req = new JSONObject();
        req.put("reqId", reqId == null ? "" : reqId);
        req.put("url", url == null ? "" : url);
        req.put("method", method == null ? "GET" : method);
        req.put("headers", headers != null ? headers : new JSONObject());
        if (body != null) req.put("body", body);
        req.put("timeoutMs", timeoutMs);
        req.put("maxBytes", maxBytes);
        req.put("maxRedirects", maxRedirects);
        req.put("withSession", withSession);
        req.put("strictSameOriginRedirect", strictSameOriginRedirect);
        req.put("forbidCrossOrigin307308", forbidCrossOrigin307308);
        req.put("allowPrivateFirstHop", allowPrivateFirstHop);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        req.put("batchId", batchId == null ? "" : batchId);
        req.put("defaultUa", defaultUa == null ? "" : defaultUa);
        String respStr = nativeHttpFetch(req.toString());
        return new JSONObject(respStr != null ? respStr : "{\"status\":0,\"error\":\"empty rust response\"}");
    }

    /** Phase2 站型包代注：spec + 原生取值只进 Rust，响应由 Rust 脱敏。 */
    public static JSONObject httpFetchSp(Context ctx, String reqId, String url, String method,
                                         JSONObject headers, String body, int timeoutMs,
                                         boolean withSession, boolean allowPrivateFirstHop,
                                         String batchId, String defaultUa,
                                         JSONObject stationpack, JSONObject stationpackAuth)
            throws Exception {
        JSONObject req = new JSONObject();
        req.put("reqId", reqId == null ? "" : reqId);
        req.put("url", url == null ? "" : url);
        req.put("method", method == null ? "GET" : method);
        req.put("headers", headers != null ? headers : new JSONObject());
        if (body != null) req.put("body", body);
        req.put("timeoutMs", timeoutMs);
        req.put("maxBytes", 4 * 1024 * 1024);
        req.put("maxRedirects", 4);
        req.put("withSession", withSession);
        req.put("strictSameOriginRedirect", false);
        req.put("forbidCrossOrigin307308", true);
        req.put("allowPrivateFirstHop", allowPrivateFirstHop);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        req.put("batchId", batchId == null ? "" : batchId);
        req.put("defaultUa", defaultUa == null ? "" : defaultUa);
        if (stationpack != null) req.put("stationpack", stationpack);
        if (stationpackAuth != null) req.put("stationpackAuth", stationpackAuth);
        String respStr = nativeHttpFetch(req.toString());
        return new JSONObject(respStr != null ? respStr
                : "{\"status\":0,\"error\":\"empty rust response\"}");
    }

    public static void httpCancelAll() {
        if (AVAILABLE) {
            try { nativeHttpCancelAll(); } catch (Throwable ignored) {}
        }
    }

    public static void httpCancelBatch(String batchId) {
        if (AVAILABLE && batchId != null && batchId.length() > 0) {
            try { nativeHttpCancelBatch(batchId); } catch (Throwable ignored) {}
        }
    }

    public static void httpCancelReq(String reqId) {
        if (AVAILABLE && reqId != null && reqId.length() > 0) {
            try { nativeHttpCancelReq(reqId); } catch (Throwable ignored) {}
        }
    }

    public static JSONObject downloadToFile(Context ctx, String url, String destPath,
                                            String ua, String referer, long maxBytes,
                                            int timeoutMs, String expectedSha256) throws Exception {
        JSONObject req = new JSONObject();
        req.put("url", url == null ? "" : url);
        req.put("destPath", destPath == null ? "" : destPath);
        req.put("ua", ua == null ? "" : ua);
        req.put("referer", referer == null ? "" : referer);
        req.put("maxBytes", maxBytes);
        req.put("timeoutMs", timeoutMs);
        req.put("expectedSha256", expectedSha256 == null ? "" : expectedSha256);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        return safeJsonObj(nativeDownloadToFile(req.toString()), "{\"ok\":false,\"httpStatus\":0,\"error\":\"empty rust response\"}");
    }

    public static JSONObject downloadApkWithProgress(Context ctx, String dlId, String url,
                                                     String destPath, String ua, long maxBytes,
                                                     ProgressCallback callback) throws Exception {
        JSONObject req = new JSONObject();
        req.put("dlId", dlId == null ? "apk" : dlId);
        req.put("url", url == null ? "" : url);
        req.put("destPath", destPath == null ? "" : destPath);
        req.put("ua", ua == null ? "" : ua);
        req.put("maxBytes", maxBytes);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        return safeJsonObj(nativeApkDownload(req.toString(), callback), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static void cancelApkDownload(String dlId) {
        if (AVAILABLE) {
            try { nativeApkDownloadCancel(dlId == null ? "" : dlId); } catch (Throwable ignored) {}
        }
    }

    public static boolean startHttpStream(Context ctx, String streamId, String url, String method,
                                          JSONObject headers, String body, int timeoutMs,
                                          boolean allowPrivateFirstHop, String defaultUa,
                                          StreamCallback callback) {
        if (!AVAILABLE || callback == null) return false;
        try {
            JSONObject req = new JSONObject();
            req.put("streamId", streamId == null ? "" : streamId);
            req.put("url", url == null ? "" : url);
            req.put("method", method == null ? "POST" : method);
            req.put("headers", headers != null ? headers : new JSONObject());
            if (body != null) req.put("body", body);
            req.put("timeoutMs", timeoutMs);
            req.put("allowPrivateFirstHop", allowPrivateFirstHop);
            req.put("proxySpec", resolveProxySpec(ctx, url));
            req.put("defaultUa", defaultUa == null ? "" : defaultUa);
            return nativeStreamStart(req.toString(), callback);
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static void cancelHttpStream(String streamId) {
        if (AVAILABLE && streamId != null && streamId.length() > 0) {
            try { nativeStreamCancel(streamId); } catch (Throwable ignored) {}
        }
    }

    public static JSONObject webdavTest(Context ctx, String url, String user, String pass) throws Exception {
        return webdavTest(ctx, url, user, pass, false);
    }

    public static JSONObject webdavTest(Context ctx, String url, String user, String pass, boolean allowPrivateHost) throws Exception {
        JSONObject req = new JSONObject();
        req.put("url", url == null ? "" : url);
        req.put("user", user == null ? "" : user);
        req.put("pass", pass == null ? "" : pass);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        req.put("allowPrivateHost", allowPrivateHost);
        return safeJsonObj(nativeWebDavTest(req.toString()), "{\"ok\":false,\"status\":0,\"message\":\"empty rust response\"}");
    }

    public static JSONObject webdavUpload(Context ctx, String baseUrl, String remoteFile,
                                          String user, String pass, String encPass, String content,
                                          boolean allowPrivateHost) throws Exception {
        JSONObject req = new JSONObject();
        req.put("url", baseUrl == null ? "" : baseUrl);
        req.put("remoteFile", remoteFile == null ? "" : remoteFile);
        req.put("user", user == null ? "" : user);
        req.put("pass", pass == null ? "" : pass);
        req.put("encPass", encPass == null ? "" : encPass);
        req.put("content", content == null ? "" : content);
        req.put("proxySpec", resolveProxySpec(ctx, baseUrl));
        // J-18: never hardcode; caller passes the native opt-in gate result.
        req.put("allowPrivateHost", allowPrivateHost);
        return safeJsonObj(nativeWebDavUpload(req.toString()), "{\"ok\":false,\"status\":0,\"message\":\"empty rust response\"}");
    }

    public static JSONObject webdavDownload(Context ctx, String baseUrl, String remoteFile,
                                            String user, String pass, String encPass,
                                            boolean allowPrivateHost) throws Exception {
        JSONObject req = new JSONObject();
        req.put("url", baseUrl == null ? "" : baseUrl);
        req.put("remoteFile", remoteFile == null ? "" : remoteFile);
        req.put("user", user == null ? "" : user);
        req.put("pass", pass == null ? "" : pass);
        req.put("encPass", encPass == null ? "" : encPass);
        req.put("proxySpec", resolveProxySpec(ctx, baseUrl));
        // J-18: never hardcode; caller passes the native opt-in gate result.
        req.put("allowPrivateHost", allowPrivateHost);
        return safeJsonObj(nativeWebDavDownload(req.toString()), "{\"ok\":false,\"status\":0,\"message\":\"empty rust response\"}");
    }

    public static JSONObject fetchWebPage(Context ctx, String url, int maxChars, String ua) throws Exception {
        JSONObject req = new JSONObject();
        req.put("url", url == null ? "" : url);
        req.put("maxChars", maxChars);
        req.put("ua", ua == null ? "" : ua);
        req.put("proxySpec", resolveProxySpec(ctx, url));
        return safeJsonObj(nativeFetchWebPage(req.toString()), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject searchImages(Context ctx, String query, int count, boolean intl) throws Exception {
        JSONObject req = new JSONObject();
        req.put("query", query == null ? "" : query);
        req.put("count", count);
        req.put("intl", intl);
        req.put("proxySpec", resolveProxySpec(ctx, intl ? "https://www.bing.com" : "https://cn.bing.com"));
        return safeJsonObj(nativeSearchImages(req.toString()), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject tavilySearch(Context ctx, String apiKey, String query, int maxResults, String freshness) throws Exception {
        JSONObject req = new JSONObject();
        req.put("apiKey", apiKey == null ? "" : apiKey);
        req.put("query", query == null ? "" : query);
        req.put("maxResults", maxResults);
        req.put("freshness", freshness == null ? "" : freshness);
        req.put("proxySpec", resolveProxySpec(ctx, "https://api.tavily.com/search"));
        return safeJsonObj(nativeTavilySearch(req.toString()), "{\"ok\":false,\"status\":0,\"error\":\"empty rust response\"}");
    }

    public static String buildClientHeaders(String ua, String shape, String sessionId, boolean stripBeta) {
        return buildClientHeadersEx(ua, shape, sessionId, stripBeta, "", false);
    }

    public static String buildClientHeadersEx(String ua, String shape, String sessionId,
                                              boolean stripBeta, String uid, boolean veloera) {
        if (!AVAILABLE) return "{\"ok\":false,\"error\":\"rust_unavailable\"}";
        try {
            JSONObject req = new JSONObject();
            req.put("ua", ua == null ? "" : ua);
            req.put("shape", shape == null ? "" : shape);
            req.put("sessionId", sessionId == null ? "" : sessionId);
            req.put("stripBeta", stripBeta);
            req.put("uid", uid == null ? "" : uid);
            req.put("veloera", veloera);
            return nativeBuildClientHeaders(req.toString());
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"rust_call_failed\"}";
        }
    }

    public static String parseModelsCatalog(String rawBody) {
        if (!AVAILABLE) return "{\"ok\":false,\"models\":[]}";
        try {
            return nativeParseModelsCatalog(rawBody == null ? "" : rawBody);
        } catch (Throwable t) {
            return "{\"ok\":false,\"models\":[]}";
        }
    }

    public static String invoke(String cmd, String payloadJson) {
        if (!AVAILABLE) return "{\"ok\":false,\"error\":\"rust_unavailable\"}";
        try {
            return sanitizeRustErrorJson(nativeInvoke(cmd == null ? "" : cmd, payloadJson == null ? "{}" : payloadJson));
        } catch (Throwable t) {
            return "{\"ok\":false,\"error\":\"rust_invoke_failed\"}";
        }
    }

    public static String parseStationSnapshot(String family, String rawBody, double quotaPerUnit) {
        if (!AVAILABLE) return "{\"ok\":false}";
        try {
            return nativeParseStationSnapshot(family == null ? "" : family, rawBody == null ? "" : rawBody, quotaPerUnit);
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }

    public static JSONObject bgSyncAccount(JSONObject req) throws Exception {
        return bgSyncAccount(req, null);
    }

    public static JSONObject bgSyncAccount(JSONObject req, TokenPersistCallback persistCb) throws Exception {
        if (!AVAILABLE) return new JSONObject("{\"ok\":false,\"error\":\"rust_unavailable\"}");
        String payload = req == null ? "{}" : req.toString();
        if (persistCb != null) {
            try {
                return safeJsonObj(nativeBgSyncAccountEx(payload, persistCb),
                        "{\"ok\":false,\"error\":\"empty rust response\"}");
            } catch (UnsatisfiedLinkError ignoredOldSo) {
                // Backward compatibility if an older libmirror_core.so is packaged
            }
        }
        return safeJsonObj(nativeBgSyncAccount(payload),
                "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static void bgCancelRun(String runId) {
        if (!AVAILABLE || runId == null || runId.length() == 0) return;
        try {
            nativeBgCancelRun(runId);
        } catch (Throwable ignored) {}
    }

    public static JSONObject bgBuildWidgetSnapshot(JSONObject req) throws Exception {
        if (!AVAILABLE) return new JSONObject("{\"ok\":false,\"error\":\"rust_unavailable\"}");
        return safeJsonObj(nativeBgBuildWidgetSnapshot(req == null ? "{}" : req.toString()),
                "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static String parseCheckinResponse(String family, int httpStatus, String rawBody) {
        if (!AVAILABLE) return "{\"kind\":\"fail\",\"status\":" + httpStatus + "}";
        try {
            return nativeParseCheckinResponse(family == null ? "" : family, httpStatus, rawBody == null ? "" : rawBody);
        } catch (Throwable t) {
            return "{\"kind\":\"fail\",\"status\":" + httpStatus + "}";
        }
    }

    public static JSONObject wsListFiles(String rootDir, String subPath, int maxEntries) throws Exception {
        return safeJsonObj(nativeWsListFiles(rootDir, subPath == null ? "" : subPath, maxEntries), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsGlobFiles(String rootDir, String pattern, int maxEntries) throws Exception {
        return safeJsonObj(nativeWsGlobFiles(rootDir, pattern == null ? "*" : pattern, maxEntries), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsSearchText(String rootDir, String query, boolean isRegex, int maxHits) throws Exception {
        return safeJsonObj(nativeWsSearchText(rootDir, query == null ? "" : query, isRegex, maxHits), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsReadFileLines(String rootDir, String relPath, int startLine, int endLine) throws Exception {
        return safeJsonObj(nativeWsReadFileLines(rootDir, relPath == null ? "" : relPath, startLine, endLine), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsReadRawFile(String rootDir, String relPath) throws Exception {
        return safeJsonObj(nativeWsReadRawFile(rootDir, relPath == null ? "" : relPath), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsReadBundle(String rootDir, int maxFiles, int maxChars) throws Exception {
        return safeJsonObj(nativeWsReadBundle(rootDir, maxFiles, maxChars), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsWriteFile(String rootDir, String relPath, String content) throws Exception {
        return safeJsonObj(nativeWsWriteFile(rootDir, relPath == null ? "" : relPath, content == null ? "" : content), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsPatchFile(String rootDir, String relPath, String searchStr, String replaceStr, boolean replaceAll) throws Exception {
        return safeJsonObj(nativeWsPatchFile(rootDir, relPath == null ? "" : relPath,
                searchStr == null ? "" : searchStr, replaceStr == null ? "" : replaceStr, replaceAll), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsDeleteFile(String rootDir, String relPath) throws Exception {
        return safeJsonObj(nativeWsDeleteFile(rootDir, relPath == null ? "" : relPath), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsZipExtract(String zipPath, String targetDir, int maxFiles, long maxBytes) throws Exception {
        return safeJsonObj(nativeWsZipExtract(zipPath, targetDir, maxFiles, maxBytes), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static JSONObject wsZipPack(String rootDir, String outZipPath) throws Exception {
        return safeJsonObj(nativeWsZipPack(rootDir, outZipPath), "{\"ok\":false,\"error\":\"empty rust response\"}");
    }

    public static String encryptBackup(String plaintext, String password) throws Exception {
        JSONObject r = safeJsonObj(nativeEncryptBackup(plaintext == null ? "" : plaintext, password == null ? "" : password), "{\"ok\":false,\"error\":\"empty rust response\"}");
        if (!r.optBoolean("ok", false)) {
            throw new Exception(r.optString("error", "Rust 加密失败"));
        }
        return r.getString("data");
    }

    public static String decryptBackup(String envelopeJson, String password) throws Exception {
        JSONObject r = safeJsonObj(nativeDecryptBackup(envelopeJson == null ? "" : envelopeJson, password == null ? "" : password), "{\"ok\":false,\"error\":\"empty rust response\"}");
        if (!r.optBoolean("ok", false)) {
            throw new Exception(r.optString("error", "Rust 解密失败"));
        }
        return r.getString("data");
    }

    private static native String nativeInvoke(String cmd, String payloadJson);
    private static native void nativeSetAppLocked(boolean locked);
    private static native String nativeEngineInfo();
    private static native String nativeHttpFetch(String reqJson);
    private static native void nativeHttpCancelAll();
    private static native void nativeHttpCancelBatch(String batchId);
    private static native void nativeHttpCancelReq(String reqId);
    private static native String nativeDownloadToFile(String reqJson);
    private static native String nativeApkDownload(String reqJson, ProgressCallback callback);
    private static native void nativeApkDownloadCancel(String dlId);
    private static native boolean nativeStreamStart(String reqJson, StreamCallback callback);
    private static native void nativeStreamCancel(String streamId);
    private static native String nativeWebDavTest(String reqJson);
    private static native String nativeWebDavUpload(String reqJson);
    private static native String nativeWebDavDownload(String reqJson);
    private static native String nativeFetchWebPage(String reqJson);
    private static native String nativeSearchImages(String reqJson);
    private static native String nativeTavilySearch(String reqJson);
    private static native String nativeBuildClientHeaders(String reqJson);
    private static native String nativeParseModelsCatalog(String rawBody);
    private static native String nativeParseStationSnapshot(String family, String rawBody, double quotaPerUnit);
    private static native String nativeBgSyncAccount(String reqJson);
    private static native String nativeBgSyncAccountEx(String reqJson, TokenPersistCallback persistCb);
    private static native void nativeBgCancelRun(String runId);
    private static native String nativeBgBuildWidgetSnapshot(String reqJson);
    private static native String nativeParseCheckinResponse(String family, int httpStatus, String rawBody);
    private static native String nativeWsListFiles(String rootDir, String subPath, int maxEntries);
    private static native String nativeWsGlobFiles(String rootDir, String pattern, int maxEntries);
    private static native String nativeWsSearchText(String rootDir, String query, boolean isRegex, int maxHits);
    private static native String nativeWsReadFileLines(String rootDir, String relPath, int startLine, int endLine);
    private static native String nativeWsReadRawFile(String rootDir, String relPath);
    private static native String nativeWsReadBundle(String rootDir, int maxFiles, int maxChars);
    private static native String nativeWsWriteFile(String rootDir, String relPath, String content);
    private static native String nativeWsPatchFile(String rootDir, String relPath, String searchStr, String replaceStr, boolean replaceAll);
    private static native String nativeWsDeleteFile(String rootDir, String relPath);
    private static native String nativeWsZipExtract(String zipPath, String targetDir, int maxFiles, long maxBytes);
    private static native String nativeWsZipPack(String rootDir, String outZipPath);
    private static native String nativeEncryptBackup(String plaintext, String password);
    private static native String nativeDecryptBackup(String envelopeJson, String password);
}
