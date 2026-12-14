package com.adcc.relaypreview;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;
import android.os.Environment;
import android.provider.MediaStore;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.StringReader;
import android.util.Xml;
import org.xmlpull.v1.XmlPullParser;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * v4.0.35 Native AI Workstation, Streaming SSE, Built-in Web Search & Page Fetch,
 * Built-in Image Search, Default Auto-Workspace, Multi-Platform Connectors,
 * Task File Attachments, and Shell Engine.
 * Zero AndroidX dependencies; compiles directly with Java 1.8 + android.jar (API 24-34).
 */
public final class WorkspaceKit {

    private static final String KEY_WS_INDEX = "ws_index_json";
    private static final String DEFAULT_WS_ID = "ws_workstation";
    private static final String SNAPSHOT_DIR_NAME = ".jz_snapshots";
    private static final long MAX_ZIP_IMPORT_BYTES = 256L * 1024L * 1024L;
    private static final int MAX_ZIP_IMPORT_FILES = 5000;
    private static final long MAX_READ_FILE_BYTES = 4L * 1024L * 1024L;
    private static final long MAX_ATTACH_FILE_BYTES = 512L * 1024L;
    private static final int MAX_SHELL_OUTPUT_BYTES = 256 * 1024;
    private static final int MAX_WEB_PAGE_BYTES = 2 * 1024 * 1024;
    private static final Object WS_LOCK = new Object();

    private static final Set<String> IGNORED_DIRS = new HashSet<String>(Arrays.asList(
            ".git", "node_modules", ".gradle", "build", "dist", ".next", "__pycache__",
            ".idea", ".vscode", ".jz_snapshots", "target", ".dart_tool", ".cache"
    ));

    private static final Set<String> BINARY_EXTS = new HashSet<String>(Arrays.asList(
            ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
            ".mp4", ".webm", ".mp3", ".wav", ".ogg", ".zip", ".gz", ".tar", ".7z", ".rar",
            ".apk", ".dex", ".jar", ".class", ".so", ".dll", ".exe", ".pdf", ".ttf", ".otf", ".woff", ".woff2"
    ));

    private static final ExecutorService STREAM_POOL = Executors.newCachedThreadPool();
    private static final ConcurrentHashMap<String, StreamHandle> ACTIVE_STREAMS = new ConcurrentHashMap<String, StreamHandle>();
    private static final ConcurrentHashMap<String, ShellHandle> ACTIVE_SHELLS = new ConcurrentHashMap<String, ShellHandle>();

    public interface StreamEventSink {
        void emit(String streamId, JSONObject payload);
    }

    private static final class StreamHandle {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection conn;
    }

    private static final class ShellHandle {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile Process proc;
    }

    private WorkspaceKit() {}

    // =========================================================================
    // 1. True Streaming HTTP SSE Engine (isolated from probe pool, no 64KB cap)
    // =========================================================================

    public static void startHttpStream(final Context ctx, final String url, final String method,
                                       final String headersJson, final String body,
                                       final int timeoutMs, final String webUa,
                                       final String streamId, final StreamEventSink sink) {
        if (streamId == null || streamId.length() == 0 || sink == null) return;
        cancelHttpStream(streamId);
        if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) {
            emitSimple(sink, streamId, "error", 0, "无效的请求地址");
            return;
        }
        final StreamHandle handle = new StreamHandle();
        ACTIVE_STREAMS.put(streamId, handle);
        STREAM_POOL.execute(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection conn = null;
                InputStream is = null;
                try {
                    String curUrl = url.trim();
                    String origOrigin = MirrorNativeKit.originOfUrl(curUrl);
                    String curMethod = (method == null || method.trim().length() == 0)
                            ? "POST" : method.trim().toUpperCase(Locale.US);
                    String curBody = body;
                    int effReadTimeout = (timeoutMs >= 5000 && timeoutMs <= 300000) ? timeoutMs : 180000;
                    JSONObject parsedHeaders = (headersJson != null && headersJson.length() > 1)
                            ? new JSONObject(headersJson) : null;
                    int status = 0;
                    for (int hop = 0; hop < 4; hop++) {
                        if (handle.cancelled.get()) {
                            emitSimple(sink, streamId, "cancelled", 0, "cancelled");
                            return;
                        }
                        conn = MirrorNativeKit.openConnection(ctx, curUrl);
                        handle.conn = conn;
                        conn.setInstanceFollowRedirects(false);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(effReadTimeout);
                        conn.setRequestMethod(curMethod);
                        boolean sameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(curUrl));
                        if (parsedHeaders != null) {
                            Iterator<String> keys = parsedHeaders.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                String kl = k.toLowerCase(Locale.US);
                                if (!sameOrig && ("authorization".equals(kl) || "cookie".equals(kl) || "x-api-key".equals(kl) || "x-goog-api-key".equals(kl) || "api-key".equals(kl))) continue;
                                conn.setRequestProperty(k, parsedHeaders.optString(k, ""));
                            }
                        }
                        if (webUa != null && webUa.length() > 0 && conn.getRequestProperty("User-Agent") == null) {
                            conn.setRequestProperty("User-Agent", webUa);
                        }
                        if (curBody != null && curBody.length() > 0 && !"GET".equals(curMethod) && !"HEAD".equals(curMethod)) {
                            conn.setDoOutput(true);
                            byte[] bytes = curBody.getBytes("UTF-8");
                            OutputStream os = conn.getOutputStream();
                            try { os.write(bytes); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                        }
                        status = conn.getResponseCode();
                        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                            String loc = conn.getHeaderField("Location");
                            try { conn.disconnect(); } catch (Exception ignored) {}
                            conn = null;
                            if (loc == null || loc.length() == 0) break;
                            String nextUrl = new URL(new URL(curUrl), loc).toString();
                            if (!MirrorNativeKit.isHttpOrHttpsUrl(nextUrl)) throw new Exception("非法重定向协议");
                            curUrl = nextUrl;
                            if (status == 303 || ((status == 301 || status == 302) && "POST".equals(curMethod))) {
                                curMethod = "GET";
                                curBody = null;
                            }
                            continue;
                        }
                        break;
                    }
                    if (conn == null) throw new Exception("重定向次数过多");
                    if (handle.cancelled.get()) {
                        emitSimple(sink, streamId, "cancelled", status, "cancelled");
                        return;
                    }
                    String ct = conn.getHeaderField("Content-Type");
                    String ra = conn.getHeaderField("Retry-After");
                    JSONObject openEv = new JSONObject();
                    openEv.put("type", "open");
                    openEv.put("status", status);
                    openEv.put("contentType", ct == null ? "" : ct);
                    if (ra != null && ra.trim().length() > 0) openEv.put("retryAfter", ra.trim());
                    sink.emit(streamId, openEv);

                    is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (is != null) {
                        BufferedInputStream bis = new BufferedInputStream(is, 4096);
                        byte[] buf = new byte[2048];
                        ByteArrayOutputStream carry = new ByteArrayOutputStream();
                        int n;
                        long lastFlushAt = System.currentTimeMillis();
                        while (!handle.cancelled.get() && (n = bis.read(buf)) != -1) {
                            carry.write(buf, 0, n);
                            byte[] raw = carry.toByteArray();
                            int validLen = utf8SafeBoundary(raw);
                            long now = System.currentTimeMillis();
                            if (validLen > 0 && (validLen >= 512 || now - lastFlushAt >= 32L || hasNewline(raw, validLen))) {
                                String chunkStr = new String(raw, 0, validLen, "UTF-8");
                                carry.reset();
                                if (validLen < raw.length) carry.write(raw, validLen, raw.length - validLen);
                                lastFlushAt = now;
                                JSONObject chEv = new JSONObject();
                                chEv.put("type", "chunk");
                                chEv.put("status", status);
                                chEv.put("data", chunkStr);
                                sink.emit(streamId, chEv);
                            }
                        }
                        if (!handle.cancelled.get() && carry.size() > 0) {
                            JSONObject chEv = new JSONObject();
                            chEv.put("type", "chunk");
                            chEv.put("status", status);
                            chEv.put("data", new String(carry.toByteArray(), "UTF-8"));
                            sink.emit(streamId, chEv);
                        }
                    }
                    if (handle.cancelled.get()) {
                        emitSimple(sink, streamId, "cancelled", status, "cancelled");
                    } else {
                        JSONObject doneEv = new JSONObject();
                        doneEv.put("type", "done");
                        doneEv.put("status", status);
                        sink.emit(streamId, doneEv);
                    }
                } catch (Exception e) {
                    if (handle.cancelled.get()) {
                        emitSimple(sink, streamId, "cancelled", 0, "cancelled");
                    } else {
                        MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "ai-stream", url, 0,
                                MirrorNativeKit.formatThrowableBrief(e), false);
                        boolean isNet = isNetworkThrowable(e);
                        try {
                            JSONObject errObj = new JSONObject();
                            errObj.put("type", "error");
                            errObj.put("status", 0);
                            errObj.put("isNetworkErr", isNet);
                            errObj.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
                            sink.emit(streamId, errObj);
                        } catch (Exception ignored2) {
                            emitSimple(sink, streamId, "error", 0,
                                    e.getMessage() != null ? e.getMessage() : String.valueOf(e));
                        }
                    }
                } finally {
                    ACTIVE_STREAMS.remove(streamId, handle);
                    if (is != null) try { is.close(); } catch (Exception ignored) {}
                    if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        });
    }

    public static void cancelHttpStream(String streamId) {
        if (streamId == null) return;
        StreamHandle h = ACTIVE_STREAMS.remove(streamId);
        if (h != null) {
            h.cancelled.set(true);
            final HttpURLConnection c = h.conn;
            if (c != null) {
                STREAM_POOL.execute(new Runnable() {
                    @Override public void run() { try { c.disconnect(); } catch (Exception ignored) {} }
                });
            }
        }
    }

    public static boolean hasActiveStreams() {
        return !ACTIVE_STREAMS.isEmpty() || !ACTIVE_SHELLS.isEmpty();
    }

    public static void cancelAllStreams() {
        for (String id : new ArrayList<String>(ACTIVE_STREAMS.keySet())) cancelHttpStream(id);
        for (String id : new ArrayList<String>(ACTIVE_SHELLS.keySet())) cancelShell(id);
    }

    private static boolean hasNewline(byte[] b, int len) {
        for (int i = 0; i < len; i++) { if (b[i] == '\n') return true; }
        return false;
    }

    private static int utf8SafeBoundary(byte[] b) {
        int len = b.length;
        if (len == 0) return 0;
        int back = 0;
        while (back < 3 && back < len) {
            int idx = len - 1 - back;
            int v = b[idx] & 0xFF;
            if ((v & 0x80) == 0) return len;
            if ((v & 0xC0) == 0xC0) {
                int expected = (v >= 0xF0) ? 4 : (v >= 0xE0 ? 3 : 2);
                int avail = len - idx;
                return avail >= expected ? len : idx;
            }
            back++;
        }
        return len;
    }

    private static void emitSimple(StreamEventSink sink, String id, String type, int status, String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", type);
            o.put("status", status);
            if (msg != null && msg.length() > 0) o.put("error", msg);
            sink.emit(id, o);
        } catch (Exception ignored) {}
    }

    // =========================================================================
    // 2. Local Shell / Root Shell Streaming Runner (Auto-injects Termux PATH if present)
    // =========================================================================

    public static void runShell(final Context ctx, final String command, final String wsId,
                                final boolean useRoot, final int timeoutMs,
                                final String streamId, final StreamEventSink sink) {
        if (streamId == null || streamId.length() == 0 || sink == null) return;
        cancelShell(streamId);
        if (command == null || command.trim().length() == 0) {
            emitSimple(sink, streamId, "error", -1, "命令不能为空");
            return;
        }
        final ShellHandle handle = new ShellHandle();
        ACTIVE_SHELLS.put(streamId, handle);
        STREAM_POOL.execute(new Runnable() {
            @Override
            public void run() {
                Process proc = null;
                try {
                    File cwd = null;
                    if (wsId != null && wsId.length() > 0) {
                        JSONObject meta = findWorkspaceMeta(ctx, wsId);
                        if (meta != null && "local".equals(meta.optString("kind", ""))) {
                            File d = getPrivateWsDir(ctx, wsId);
                            if (d.exists() && d.isDirectory()) cwd = d;
                        }
                    }
                    if (cwd == null) cwd = ctx.getApplicationContext().getFilesDir();
                    String wrappedCmd = "if [ -d /data/data/com.termux/files/usr/bin ]; then "
                            + "export PREFIX=/data/data/com.termux/files/usr; "
                            + "export PATH=\"$PREFIX/bin:$PATH\"; "
                            + "export LD_LIBRARY_PATH=\"$PREFIX/lib:${LD_LIBRARY_PATH:-}\"; "
                            + "export TMPDIR=\"$PREFIX/tmp\"; fi; " + command;
                    ProcessBuilder pb = new ProcessBuilder(useRoot ? "su" : "sh", "-c", wrappedCmd);
                    pb.directory(cwd);
                    pb.redirectErrorStream(true);
                    proc = pb.start();
                    handle.proc = proc;
                    try { proc.getOutputStream().close(); } catch (Exception ignoredStdin) {}

                    final Process fProc = proc;
                    final int effTo = (timeoutMs >= 2000 && timeoutMs <= 300000) ? timeoutMs : 30000;
                    final AtomicBoolean timedOut = new AtomicBoolean(false);
                    Thread watchdog = new Thread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                Thread.sleep(effTo);
                                if (!handle.cancelled.get()) {
                                    timedOut.set(true);
                                    destroyProcess(fProc);
                                }
                            } catch (InterruptedException ignored) {}
                        }
                    });
                    watchdog.start();

                    InputStream is = proc.getInputStream();
                    byte[] buf = new byte[1024];
                    ByteArrayOutputStream carry = new ByteArrayOutputStream();
                    int totalOut = 0;
                    boolean truncated = false;
                    int n;
                    int exitCode = -1;
                    try {
                        try {
                            while (!handle.cancelled.get() && (n = is.read(buf)) != -1) {
                                if (totalOut >= MAX_SHELL_OUTPUT_BYTES) {
                                    truncated = true;
                                    continue;
                                }
                                int allow = Math.min(n, MAX_SHELL_OUTPUT_BYTES - totalOut);
                                if (allow < n) truncated = true;
                                carry.write(buf, 0, allow);
                                totalOut += allow;
                                byte[] raw = carry.toByteArray();
                                int validLen = utf8SafeBoundary(raw);
                                if (validLen > 0) {
                                    String chunkStr = new String(raw, 0, validLen, "UTF-8");
                                    carry.reset();
                                    if (validLen < raw.length) carry.write(raw, validLen, raw.length - validLen);
                                    JSONObject ch = new JSONObject();
                                    ch.put("type", "chunk");
                                    ch.put("data", chunkStr);
                                    sink.emit(streamId, ch);
                                }
                            }
                            if (!handle.cancelled.get() && carry.size() > 0) {
                                JSONObject ch = new JSONObject();
                                ch.put("type", "chunk");
                                ch.put("data", new String(carry.toByteArray(), "UTF-8"));
                                sink.emit(streamId, ch);
                            }
                        } finally { try { is.close(); } catch (Exception ignored) {} }
                        try { exitCode = proc.waitFor(); } catch (InterruptedException ignored) {}
                    } finally {
                        watchdog.interrupt();
                    }

                    JSONObject done = new JSONObject();
                    if (handle.cancelled.get()) done.put("type", "cancelled");
                    else if (timedOut.get()) { done.put("type", "done"); done.put("exitCode", -1); done.put("timedOut", true); done.put("truncated", truncated); }
                    else { done.put("type", "done"); done.put("exitCode", exitCode); done.put("truncated", truncated); }
                    sink.emit(streamId, done);
                } catch (Exception e) {
                    if (handle.cancelled.get()) emitSimple(sink, streamId, "cancelled", -1, "cancelled");
                    else emitSimple(sink, streamId, "error", -1,
                            (useRoot ? "Root Shell 执行失败（请确认已授权 su）: " : "Shell 执行失败: ")
                                    + (e.getMessage() != null ? e.getMessage() : String.valueOf(e)));
                } finally {
                    ACTIVE_SHELLS.remove(streamId, handle);
                    destroyProcess(proc);
                }
            }
        });
    }

    public static void cancelShell(String streamId) {
        if (streamId == null) return;
        ShellHandle h = ACTIVE_SHELLS.remove(streamId);
        if (h != null) { h.cancelled.set(true); destroyProcess(h.proc); }
    }

    private static void destroyProcess(Process p) {
        if (p == null) return;
        try { if (Build.VERSION.SDK_INT >= 26) p.destroyForcibly(); else p.destroy(); } catch (Exception ignored) {}
    }

    // =========================================================================
    // 3. Built-in Web Search, Webpage Reader & Image Search (Zero-Key + Optional Tavily)
    // =========================================================================

    private static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

    private static String httpGetText(Context ctx, String startUrl, String ua, String acceptLang, int readTimeoutMs) throws Exception {
        String curUrl = startUrl;
        HttpURLConnection conn = null;
        try {
            for (int hop = 0; hop < 4; hop++) {
                conn = MirrorNativeKit.openConnection(ctx, curUrl);
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(readTimeoutMs > 0 ? readTimeoutMs : 16000);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", (ua != null && ua.length() > 0) ? ua : DESKTOP_UA);
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8");
                if (acceptLang != null && acceptLang.length() > 0) conn.setRequestProperty("Accept-Language", acceptLang);
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) break;
                    String next = new URL(new URL(curUrl), loc).toString();
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(next)) throw new Exception("非法重定向协议");
                    curUrl = next;
                    continue;
                }
                if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                InputStream is = conn.getInputStream();
                if (is == null) return "";
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192]; int n; int total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_WEB_PAGE_BYTES) break;
                        bos.write(buf, 0, n);
                    }
                } finally { try { is.close(); } catch (Exception ignored) {} }
                return new String(bos.toByteArray(), "UTF-8");
            }
            return "";
        } finally { if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {} }
    }

    private static String decodeHtmlEntities(String s) {
        if (s == null || s.length() == 0) return "";
        String r = s.replace("&quot;", "\"").replace("&#34;", "\"")
                .replace("&apos;", "'").replace("&#39;", "'")
                .replace("&lt;", "<").replace("&gt;", ">")
                .replace("&nbsp;", " ").replace("&amp;", "&");
        Matcher m = Pattern.compile("&#(x?[0-9a-fA-F]+);").matcher(r);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            try {
                String g = m.group(1);
                int cp = g.startsWith("x") || g.startsWith("X") ? Integer.parseInt(g.substring(1), 16) : Integer.parseInt(g, 10);
                m.appendReplacement(sb, Matcher.quoteReplacement(new String(Character.toChars(cp))));
            } catch (Exception ignored) {}
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private static String stripTagsClean(String html) {
        if (html == null || html.length() == 0) return "";
        String s = html.replaceAll("(?is)<script[^>]*>.*?</script>", " ")
                .replaceAll("(?is)<style[^>]*>.*?</style>", " ")
                .replaceAll("(?is)<noscript[^>]*>.*?</noscript>", " ")
                .replaceAll("(?is)<svg[^>]*>.*?</svg>", " ")
                .replaceAll("(?is)<(br|p|div|li|tr|h[1-6])[^>]*>", "\n")
                .replaceAll("(?is)<[^>]+>", " ");
        s = decodeHtmlEntities(s);
        s = s.replaceAll("[ \\t\\x0B\\f\\r]+", " ").replaceAll("\\n\\s*\\n+", "\n").trim();
        return s;
    }

    private static String unwrapBingRedirect(String rawHref) {
        if (rawHref == null) return "";
        String h = decodeHtmlEntities(rawHref).trim();
        if (h.contains("bing.com/ck/a") && h.contains("u=a1")) {
            try {
                int idx = h.indexOf("u=a1");
                int end = h.indexOf('&', idx);
                String b64 = (end > idx ? h.substring(idx + 4, end) : h.substring(idx + 4));
                b64 = b64.replace('-', '+').replace('_', '/');
                while (b64.length() % 4 != 0) b64 += "=";
                String decoded = new String(Base64.decode(b64, Base64.DEFAULT), "UTF-8");
                if (MirrorNativeKit.isHttpOrHttpsUrl(decoded)) return decoded;
            } catch (Exception ignored) {}
        }
        return h;
    }

    private static String unwrapDdgRedirect(String rawHref) {
        if (rawHref == null) return "";
        String h = decodeHtmlEntities(rawHref).trim();
        if (h.startsWith("//")) h = "https:" + h;
        if (h.contains("uddg=")) {
            try {
                int idx = h.indexOf("uddg=");
                int end = h.indexOf('&', idx);
                String enc = end > idx ? h.substring(idx + 5, end) : h.substring(idx + 5);
                String dec = URLDecoder.decode(enc, "UTF-8");
                if (MirrorNativeKit.isHttpOrHttpsUrl(dec)) return dec;
            } catch (Exception ignored) {}
        }
        return h;
    }

    public static void saveSearchApiKey(Context ctx, String apiKey) {
        if (apiKey == null || apiKey.trim().length() == 0) MirrorNativeKit.vaultRemove(ctx, "sys:tavily_key");
        else MirrorNativeKit.vaultWrite(ctx, "sys:tavily_key", apiKey.trim());
    }

    public static boolean hasSearchApiKey(Context ctx) {
        String k = MirrorNativeKit.vaultRead(ctx, "sys:tavily_key");
        return k != null && k.length() > 0;
    }

    public static JSONObject webSearch(Context ctx, String query, int maxResults, String webUa) {
        JSONObject out = new JSONObject();
        int cap = (maxResults <= 0 || maxResults > 12) ? 6 : maxResults;
        try {
            if (query == null || query.trim().length() == 0) throw new Exception("搜索关键词不能为空");
            String q = query.trim();
            JSONArray results = new JSONArray();
            String engine = "";

            // 1) Optional Tavily AI Search API if user configured key
            String tavilyKey = MirrorNativeKit.vaultRead(ctx, "sys:tavily_key");
            if (tavilyKey != null && tavilyKey.length() > 5) {
                HttpURLConnection conn = null;
                try {
                    conn = MirrorNativeKit.openConnection(ctx, "https://api.tavily.com/search");
                    conn.setConnectTimeout(10000); conn.setReadTimeout(15000);
                    conn.setRequestMethod("POST"); conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    JSONObject req = new JSONObject();
                    req.put("api_key", tavilyKey); req.put("query", q); req.put("max_results", cap);
                    req.put("search_depth", "basic");
                    OutputStream os = conn.getOutputStream();
                    try { os.write(req.toString().getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                    if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                        InputStream is = conn.getInputStream();
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        byte[] buf = new byte[4096]; int n;
                        while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
                        JSONObject j = new JSONObject(new String(bos.toByteArray(), "UTF-8"));
                        JSONArray arr = j.optJSONArray("results");
                        if (arr != null) {
                            for (int i = 0; i < arr.length() && results.length() < cap; i++) {
                                JSONObject it = arr.optJSONObject(i); if (it == null) continue;
                                String u = it.optString("url", "");
                                if (!MirrorNativeKit.isHttpOrHttpsUrl(u)) continue;
                                JSONObject r = new JSONObject();
                                r.put("title", it.optString("title", u));
                                r.put("url", u);
                                r.put("snippet", it.optString("content", "").trim());
                                results.put(r);
                            }
                            if (results.length() > 0) engine = "tavily";
                        }
                    }
                } catch (Exception ignored) {
                } finally { if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {} }
            }

            // 2) Bing Web Search (cn.bing.com works both domestically and globally)
            if (results.length() == 0) {
                try {
                    String html = httpGetText(ctx,
                            "https://cn.bing.com/search?q=" + URLEncoder.encode(q, "UTF-8") + "&count=" + Math.max(8, cap + 2),
                            DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 14000);
                    Pattern blockP = Pattern.compile("(?is)<li[^>]*class=\"[^\"]*b_algo[^\"]*\"[^>]*>(.*?)</li>");
                    Pattern linkP = Pattern.compile("(?is)<h2[^>]*>\\s*<a[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>");
                    Pattern snipP = Pattern.compile("(?is)<p[^>]*>(.*?)</p>");
                    Matcher bm = blockP.matcher(html);
                    Set<String> seen = new HashSet<String>();
                    while (bm.find() && results.length() < cap) {
                        String blk = bm.group(1);
                        Matcher lm = linkP.matcher(blk);
                        if (!lm.find()) continue;
                        String u = unwrapBingRedirect(lm.group(1));
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || seen.contains(u)) continue;
                        seen.add(u);
                        String title = stripTagsClean(lm.group(2));
                        String snippet = "";
                        Matcher sm = snipP.matcher(blk);
                        if (sm.find()) snippet = stripTagsClean(sm.group(1));
                        if (title.length() == 0) title = u;
                        JSONObject item = new JSONObject();
                        item.put("title", title); item.put("url", u); item.put("snippet", snippet);
                        results.put(item);
                    }
                    if (results.length() > 0) engine = "bing";
                } catch (Exception ignored) {}
            }

            // 3) DuckDuckGo HTML fallback (block-scoped to prevent title/snippet desync)
            if (results.length() == 0) {
                try {
                    String html = httpGetText(ctx,
                            "https://html.duckduckgo.com/html/?q=" + URLEncoder.encode(q, "UTF-8"),
                            DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 14000);
                    Pattern blkP = Pattern.compile("(?is)<div[^>]*class=\"[^\"]*result__body[^\"]*\"[^>]*>(.*?)</div>\\s*</div>");
                    Pattern aP = Pattern.compile("(?is)<a[^>]*class=\"[^\"]*result__a[^\"]*\"[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>");
                    Pattern sP = Pattern.compile("(?is)class=\"[^\"]*result__snippet[^\"]*\"[^>]*>(.*?)</(?:a|div|span)>");
                    Matcher bm = blkP.matcher(html);
                    Set<String> seen = new HashSet<String>();
                    while (bm.find() && results.length() < cap) {
                        String blk = bm.group(1);
                        Matcher am = aP.matcher(blk);
                        if (!am.find()) continue;
                        String u = unwrapDdgRedirect(am.group(1));
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || seen.contains(u)) continue;
                        seen.add(u);
                        Matcher sm = sP.matcher(blk);
                        String snip = sm.find() ? stripTagsClean(sm.group(1)) : "";
                        JSONObject item = new JSONObject();
                        item.put("title", stripTagsClean(am.group(2))); item.put("url", u); item.put("snippet", snip);
                        results.put(item);
                    }
                    if (results.length() > 0) engine = "duckduckgo";
                } catch (Exception ignored) {}
            }

            // 4) Wikipedia API fallback
            if (results.length() == 0) {
                try {
                    String api = "https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch="
                            + URLEncoder.encode(q, "UTF-8") + "&utf8=1&format=json&srlimit=" + cap;
                    String jsonTxt = httpGetText(ctx, api, DESKTOP_UA, "zh-CN,zh;q=0.9", 12000);
                    JSONObject j = new JSONObject(jsonTxt);
                    JSONArray sArr = j.optJSONObject("query") != null ? j.optJSONObject("query").optJSONArray("search") : null;
                    if (sArr != null) {
                        for (int i = 0; i < sArr.length() && results.length() < cap; i++) {
                            JSONObject it = sArr.optJSONObject(i); if (it == null) continue;
                            String t = it.optString("title", "");
                            if (t.length() == 0) continue;
                            JSONObject item = new JSONObject();
                            item.put("title", t);
                            item.put("url", "https://zh.wikipedia.org/wiki/" + URLEncoder.encode(t.replace(' ', '_'), "UTF-8"));
                            item.put("snippet", stripTagsClean(it.optString("snippet", "")));
                            results.put(item);
                        }
                        if (results.length() > 0) engine = "wikipedia";
                    }
                } catch (Exception ignored) {}
            }

            out.put("ok", results.length() > 0);
            out.put("engine", engine);
            out.put("query", q);
            out.put("count", results.length());
            out.put("results", results);
            if (results.length() == 0) out.put("error", "未检索到联网结果，请检查网络或代理设置");
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject fetchWebPage(Context ctx, String url, int maxChars, String webUa) {
        JSONObject out = new JSONObject();
        int cap = (maxChars <= 0 || maxChars > 24000) ? 10000 : maxChars;
        try {
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) throw new Exception("无效的网页地址");
            String html = httpGetText(ctx, url.trim(), (webUa != null && webUa.length() > 0) ? webUa : DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 18000);
            String title = "";
            Matcher tm = Pattern.compile("(?is)<title[^>]*>(.*?)</title>").matcher(html);
            if (tm.find()) title = stripTagsClean(tm.group(1));
            String clean = stripTagsClean(html);
            boolean truncated = clean.length() > cap;
            if (truncated) clean = clean.substring(0, cap);
            out.put("ok", true); out.put("url", url.trim()); out.put("title", title);
            out.put("text", clean); out.put("truncated", truncated);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("url", url == null ? "" : url); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject searchImages(Context ctx, String query, int count, String webUa) {
        JSONObject out = new JSONObject();
        int cap = (count <= 0 || count > 12) ? 6 : count;
        try {
            if (query == null || query.trim().length() == 0) throw new Exception("搜图关键词不能为空");
            String q = query.trim();
            JSONArray images = new JSONArray();
            String engine = "";

            // 1) Bing Images Async HTML (contains structured m="{&quot;murl&quot;:...}" JSON)
            try {
                String html = httpGetText(ctx,
                        "https://cn.bing.com/images/async?q=" + URLEncoder.encode(q, "UTF-8") + "&first=1&count=" + Math.max(12, cap * 2) + "&mmasync=1",
                        DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 14000);
                Pattern mPat = Pattern.compile("(?is)\\bm=\"(\\{&quot;.*?\\})\"");
                Matcher mm = mPat.matcher(html);
                Set<String> seen = new HashSet<String>();
                while (mm.find() && images.length() < cap) {
                    try {
                        String rawJson = decodeHtmlEntities(mm.group(1));
                        JSONObject j = new JSONObject(rawJson);
                        String murl = j.optString("murl", "").trim();
                        String turl = j.optString("turl", "").trim();
                        String purl = j.optString("purl", "").trim();
                        String t = j.optString("t", q).trim();
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(murl) && !MirrorNativeKit.isHttpOrHttpsUrl(turl)) continue;
                        String key = murl.length() > 0 ? murl : turl;
                        if (seen.contains(key)) continue;
                        seen.add(key);
                        JSONObject it = new JSONObject();
                        it.put("title", t.length() > 0 ? t : q);
                        it.put("imageUrl", murl.length() > 0 ? murl : turl);
                        it.put("thumbUrl", turl.length() > 0 ? turl : murl);
                        it.put("sourceUrl", MirrorNativeKit.isHttpOrHttpsUrl(purl) ? purl : (murl.length() > 0 ? murl : turl));
                        images.put(it);
                    } catch (Exception ignoredItem) {}
                }
                if (images.length() > 0) engine = "bing";
            } catch (Exception ignored) {}

            // 2) Wikimedia Commons API fallback
            if (images.length() == 0) {
                try {
                    String api = "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch="
                            + URLEncoder.encode(q, "UTF-8")
                            + "&gsrnamespace=6&gsrlimit=" + cap
                            + "&prop=imageinfo&iiprop=url&iiurlwidth=640&format=json";
                    String jsonTxt = httpGetText(ctx, api, DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 14000);
                    JSONObject j = new JSONObject(jsonTxt);
                    JSONObject pages = j.optJSONObject("query") != null ? j.optJSONObject("query").optJSONObject("pages") : null;
                    if (pages != null) {
                        Iterator<String> ks = pages.keys();
                        while (ks.hasNext() && images.length() < cap) {
                            JSONObject p = pages.optJSONObject(ks.next()); if (p == null) continue;
                            JSONArray ii = p.optJSONArray("imageinfo");
                            if (ii == null || ii.length() == 0) continue;
                            JSONObject info = ii.optJSONObject(0); if (info == null) continue;
                            String fullU = info.optString("url", "");
                            String thumbU = info.optString("thumburl", fullU);
                            String descU = info.optString("descriptionurl", fullU);
                            if (!MirrorNativeKit.isHttpOrHttpsUrl(thumbU)) continue;
                            JSONObject it = new JSONObject();
                            it.put("title", p.optString("title", q).replace("File:", ""));
                            it.put("imageUrl", fullU.length() > 0 ? fullU : thumbU);
                            it.put("thumbUrl", thumbU);
                            it.put("sourceUrl", descU);
                            images.put(it);
                        }
                        if (images.length() > 0) engine = "wikimedia";
                    }
                } catch (Exception ignored) {}
            }

            out.put("ok", images.length() > 0);
            out.put("engine", engine);
            out.put("query", q);
            out.put("count", images.length());
            out.put("images", images);
            if (images.length() == 0) out.put("error", "未搜到相关图片，请换个关键词或检查网络");
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    // =========================================================================
    // 4. Task Mode Phone File Attachments
    // =========================================================================

    public static JSONObject readAttachUri(Context ctx, Uri uri) {
        JSONObject item = new JSONObject();
        try {
            ContentResolver cr = ctx.getContentResolver();
            String name = "file.txt";
            long size = -1L;
            Cursor c = null;
            try {
                c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null);
                if (c != null && c.moveToFirst()) {
                    String dn = c.getString(0);
                    if (dn != null && dn.trim().length() > 0) name = dn.trim();
                    if (!c.isNull(1)) size = c.getLong(1);
                }
            } catch (Exception ignored) {
            } finally { if (c != null) try { c.close(); } catch (Exception ignored) {} }
            String lowName = name.toLowerCase(Locale.US);
            if (lowName.endsWith(".docx") || lowName.endsWith(".xlsx") || lowName.endsWith(".pptx")) {
                String extracted = extractOfficeXmlText(cr, uri, lowName);
                boolean truncOffice = extracted.length() > 120000;
                if (truncOffice) extracted = extracted.substring(0, 120000) + "\n...[文档内容已截断]";
                int lineCount = extracted.length() == 0 ? 0 : extracted.split("\\r?\\n", -1).length;
                item.put("ok", true);
                item.put("name", name);
                item.put("docType", lowName.endsWith(".docx") ? "word" : (lowName.endsWith(".xlsx") ? "excel" : "ppt"));
                item.put("size", size >= 0 ? size : extracted.length());
                item.put("lines", lineCount);
                item.put("truncated", truncOffice);
                item.put("content", extracted);
                return item;
            }
            if (lowName.endsWith(".pdf")) {
                return renderPdfUriAsAttachments(ctx, cr, uri, name, size);
            }
            if (isBinaryFileName(name)) {
                item.put("ok", false); item.put("name", name);
                item.put("error", "不支持直接附加二进制文件: " + name);
                return item;
            }
            InputStream is = cr.openInputStream(uri);
            if (is == null) throw new Exception("无法打开所选文件");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            boolean truncated = false;
            try {
                byte[] buf = new byte[8192]; int n; long total = 0L;
                while ((n = is.read(buf)) != -1) {
                    if (total + n > MAX_ATTACH_FILE_BYTES) {
                        int allow = (int) Math.max(0L, MAX_ATTACH_FILE_BYTES - total);
                        if (allow > 0) bos.write(buf, 0, allow);
                        truncated = true; break;
                    }
                    bos.write(buf, 0, n); total += n;
                }
            } finally { try { is.close(); } catch (Exception ignored) {} }
            String content = new String(bos.toByteArray(), "UTF-8");
            int lineCount = content.length() == 0 ? 0 : content.split("\\r?\\n", -1).length;
            item.put("ok", true); item.put("name", name); item.put("size", size >= 0 ? size : bos.size());
            item.put("lines", lineCount); item.put("truncated", truncated); item.put("content", content);
        } catch (Exception e) {
            try { item.put("ok", false); item.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return item;
    }

    private static String unescapeXmlText(String xml) {
        if (xml == null || xml.length() == 0) return "";
        String s = xml.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
                .replace("&quot;", "\"").replace("&apos;", "'");
        Matcher m = Pattern.compile("&#(x?[0-9a-fA-F]+);").matcher(s);
        StringBuffer sb = new StringBuffer();
        while (m.find()) {
            try {
                String g = m.group(1);
                int cp = (g.startsWith("x") || g.startsWith("X")) ? Integer.parseInt(g.substring(1), 16) : Integer.parseInt(g, 10);
                m.appendReplacement(sb, Matcher.quoteReplacement(new String(Character.toChars(cp))));
            } catch (Exception ignored) {}
        }
        m.appendTail(sb);
        return sb.toString();
    }

    private static String readZipEntryUtf8Limited(ZipInputStream zis, int maxBytes) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        while ((n = zis.read(buf)) != -1) {
            if (total + n > maxBytes) {
                int allow = Math.max(0, maxBytes - total);
                if (allow > 0) bos.write(buf, 0, allow);
                break;
            }
            bos.write(buf, 0, n);
            total += n;
        }
        return new String(bos.toByteArray(), "UTF-8");
    }

    private static String extractWordXmlToText(String xml) {
        if (xml == null || xml.length() == 0) return "";
        String s = xml.replaceAll("(?i)<w:tab[^>]*/?>", "\t")
                .replaceAll("(?i)<w:br[^>]*/?>", "\n")
                .replaceAll("(?i)</w:tc>", "\t")
                .replaceAll("(?i)</w:tr>", "\n")
                .replaceAll("(?i)</w:p>", "\n")
                .replaceAll("<[^>]+>", "");
        s = unescapeXmlText(s);
        s = s.replaceAll("[ \t]+\n", "\n").replaceAll("\n{3,}", "\n\n").trim();
        return s;
    }

    private static String extractPptSlideXmlToText(String xml) {
        if (xml == null || xml.length() == 0) return "";
        String s = xml.replaceAll("(?i)<a:br[^>]*/?>", "\n")
                .replaceAll("(?i)</a:p>", "\n")
                .replaceAll("(?i)</a:tc>", "\t")
                .replaceAll("(?i)</a:tr>", "\n")
                .replaceAll("<[^>]+>", "");
        s = unescapeXmlText(s);
        s = s.replaceAll("[ \t]+\n", "\n").replaceAll("\n{3,}", "\n\n").trim();
        return s;
    }

    private static List<String> parseXlsxSharedStrings(String xml) {
        List<String> list = new ArrayList<String>();
        if (xml == null || xml.length() == 0) return list;
        Matcher siM = Pattern.compile("(?is)<si[^>]*>(.*?)</si>").matcher(xml);
        Pattern tPat = Pattern.compile("(?is)<t[^>]*>(.*?)</t>");
        while (siM.find() && list.size() < 50000) {
            Matcher tM = tPat.matcher(siM.group(1));
            StringBuilder cell = new StringBuilder();
            while (tM.find()) cell.append(unescapeXmlText(tM.group(1)));
            list.add(cell.toString());
        }
        return list;
    }

    private static int xlsxColRefToIndex(String cellRef) {
        if (cellRef == null || cellRef.length() == 0) return -1;
        int col = 0;
        boolean found = false;
        for (int i = 0; i < cellRef.length(); i++) {
            char ch = cellRef.charAt(i);
            if (ch >= 'A' && ch <= 'Z') { col = col * 26 + (ch - 'A' + 1); found = true; }
            else if (ch >= 'a' && ch <= 'z') { col = col * 26 + (ch - 'a' + 1); found = true; }
            else break;
        }
        return found ? (col - 1) : -1;
    }

    private static String extractXlsxSheetToText(String xml, List<String> sharedStrings) {
        if (xml == null || xml.length() == 0) return "";
        StringBuilder sb = new StringBuilder();
        try {
            XmlPullParser xp = Xml.newPullParser();
            xp.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
            xp.setInput(new StringReader(xml));
            int ev = xp.getEventType();
            int rowCount = 0;
            TreeMap<Integer, String> rowCells = null;
            int nextColFallback = 0;
            boolean inCell = false;
            int curColIdx = -1;
            String curCellType = "";
            StringBuilder curText = null;
            boolean inV = false;
            boolean inT = false;
            while (ev != XmlPullParser.END_DOCUMENT && rowCount < 1200) {
                if (ev == XmlPullParser.START_TAG) {
                    String tag = xp.getName();
                    if ("row".equals(tag)) {
                        rowCells = new TreeMap<Integer, String>();
                        nextColFallback = 0;
                    } else if ("c".equals(tag) && rowCells != null) {
                        inCell = true;
                        String ref = xp.getAttributeValue(null, "r");
                        int colIdx = xlsxColRefToIndex(ref);
                        curColIdx = (colIdx >= 0) ? colIdx : nextColFallback;
                        nextColFallback = curColIdx + 1;
                        String tAttr = xp.getAttributeValue(null, "t");
                        curCellType = tAttr == null ? "" : tAttr;
                        curText = new StringBuilder();
                        inV = false;
                        inT = false;
                    } else if (inCell && "v".equals(tag)) {
                        inV = true;
                    } else if (inCell && "t".equals(tag)) {
                        inT = true;
                    }
                } else if (ev == XmlPullParser.TEXT) {
                    if (inCell && curText != null && (inV || inT)) {
                        String t = xp.getText();
                        if (t != null) curText.append(t);
                    }
                } else if (ev == XmlPullParser.END_TAG) {
                    String tag = xp.getName();
                    if ("v".equals(tag)) {
                        inV = false;
                    } else if ("t".equals(tag)) {
                        inT = false;
                    } else if ("c".equals(tag) && inCell) {
                        if (rowCells != null && curColIdx >= 0 && curColIdx < 64 && curText != null) {
                            String rawVal = curText.toString();
                            String cellVal = "";
                            if ("s".equals(curCellType)) {
                                try {
                                    int sIdx = Integer.parseInt(rawVal.trim());
                                    if (sIdx >= 0 && sIdx < sharedStrings.size()) cellVal = sharedStrings.get(sIdx);
                                } catch (Exception ignored) {}
                            } else {
                                cellVal = rawVal;
                            }
                            cellVal = cellVal.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ').trim();
                            if (cellVal.length() > 0) rowCells.put(curColIdx, cellVal);
                        }
                        inCell = false;
                        curText = null;
                    } else if ("row".equals(tag) && rowCells != null) {
                        if (!rowCells.isEmpty()) {
                            int maxCol = rowCells.lastKey();
                            if (rowCount > 0) sb.append('\n');
                            for (int ci = 0; ci <= maxCol; ci++) {
                                if (ci > 0) sb.append('\t');
                                String v = rowCells.get(ci);
                                if (v != null) sb.append(v);
                            }
                            rowCount++;
                        }
                        rowCells = null;
                    }
                }
                ev = xp.next();
            }
        } catch (Exception ignored) {}
        return sb.toString();
    }

    private static int trailingNumber(String s) {
        Matcher m = Pattern.compile("(\\d+)\\.xml$").matcher(s);
        if (m.find()) {
            try { return Integer.parseInt(m.group(1)); } catch (Exception ignored) {}
        }
        return 9999;
    }

    private static String extractOfficeXmlText(ContentResolver cr, Uri uri, String lowName) throws Exception {
        InputStream raw = cr.openInputStream(uri);
        if (raw == null) throw new Exception("无法打开文档文件");
        ZipInputStream zis = new ZipInputStream(new BufferedInputStream(raw, 16384));
        try {
            if (lowName.endsWith(".docx")) {
                String docXml = null;
                TreeMap<String, String> extras = new TreeMap<String, String>();
                ZipEntry ze;
                while ((ze = zis.getNextEntry()) != null) {
                    String en = ze.getName();
                    if ("word/document.xml".equals(en)) {
                        docXml = readZipEntryUtf8Limited(zis, 4 * 1024 * 1024);
                    } else if (en != null && (en.startsWith("word/header") || en.startsWith("word/footer")) && en.endsWith(".xml")) {
                        extras.put(en, readZipEntryUtf8Limited(zis, 256 * 1024));
                    }
                    zis.closeEntry();
                }
                if (docXml == null) throw new Exception("未能解析 Word 文档正文（非标准 .docx 格式）");
                StringBuilder out = new StringBuilder(extractWordXmlToText(docXml));
                for (Map.Entry<String, String> ex : extras.entrySet()) {
                    String t = extractWordXmlToText(ex.getValue());
                    if (t.length() > 0) out.append("\n\n[").append(ex.getKey()).append("]\n").append(t);
                }
                return out.toString().trim();
            } else if (lowName.endsWith(".xlsx")) {
                String sharedXml = null;
                TreeMap<Integer, String> sheets = new TreeMap<Integer, String>();
                ZipEntry ze;
                while ((ze = zis.getNextEntry()) != null) {
                    String en = ze.getName();
                    if ("xl/sharedStrings.xml".equals(en)) {
                        sharedXml = readZipEntryUtf8Limited(zis, 4 * 1024 * 1024);
                    } else if (en != null && en.startsWith("xl/worksheets/sheet") && en.endsWith(".xml")) {
                        int idx = trailingNumber(en);
                        if (sheets.size() < 6) sheets.put(idx, readZipEntryUtf8Limited(zis, 3 * 1024 * 1024));
                    }
                    zis.closeEntry();
                }
                if (sheets.isEmpty()) throw new Exception("未能解析 Excel 工作表（非标准 .xlsx 格式）");
                List<String> shared = parseXlsxSharedStrings(sharedXml);
                StringBuilder out = new StringBuilder();
                for (Map.Entry<Integer, String> sh : sheets.entrySet()) {
                    String tbl = extractXlsxSheetToText(sh.getValue(), shared);
                    if (tbl.length() > 0) {
                        if (out.length() > 0) out.append("\n\n");
                        out.append("--- Sheet ").append(sh.getKey()).append(" ---\n").append(tbl);
                    }
                }
                return out.toString().trim();
            } else {
                TreeMap<Integer, String> slides = new TreeMap<Integer, String>();
                ZipEntry ze;
                while ((ze = zis.getNextEntry()) != null) {
                    String en = ze.getName();
                    if (en != null && en.startsWith("ppt/slides/slide") && en.endsWith(".xml")) {
                        int idx = trailingNumber(en);
                        if (slides.size() < 40) slides.put(idx, readZipEntryUtf8Limited(zis, 512 * 1024));
                    }
                    zis.closeEntry();
                }
                if (slides.isEmpty()) throw new Exception("未能解析 PPT 幻灯片内容（非标准 .pptx 格式）");
                StringBuilder out = new StringBuilder();
                for (Map.Entry<Integer, String> sl : slides.entrySet()) {
                    String txt = extractPptSlideXmlToText(sl.getValue());
                    if (txt.length() > 0) {
                        if (out.length() > 0) out.append("\n\n");
                        out.append("=== Slide ").append(sl.getKey()).append(" ===\n").append(txt);
                    }
                }
                return out.toString().trim();
            }
        } finally {
            try { zis.close(); } catch (Exception ignored) {}
        }
    }

    private static JSONObject renderPdfUriAsAttachments(Context ctx, ContentResolver cr, Uri uri, String name, long size) {
        JSONObject item = new JSONObject();
        File tmpPdf = null;
        ParcelFileDescriptor pfd = null;
        PdfRenderer renderer = null;
        try {
            tmpPdf = File.createTempFile("jz_pdf_", ".pdf", ctx.getCacheDir());
            InputStream is = cr.openInputStream(uri);
            if (is == null) throw new Exception("无法打开 PDF 文件");
            FileOutputStream fos = new FileOutputStream(tmpPdf);
            try {
                byte[] buf = new byte[8192];
                int n;
                long total = 0L;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > 32L * 1024L * 1024L) throw new Exception("PDF 文件超过 32MB 限制");
                    fos.write(buf, 0, n);
                }
                fos.flush();
            } finally {
                try { fos.close(); } catch (Exception ignored) {}
                try { is.close(); } catch (Exception ignored) {}
            }
            pfd = ParcelFileDescriptor.open(tmpPdf, ParcelFileDescriptor.MODE_READ_ONLY);
            renderer = new PdfRenderer(pfd);
            int totalPages = renderer.getPageCount();
            if (totalPages <= 0) throw new Exception("PDF 文件为空或受加密保护");
            int renderCount = Math.min(3, totalPages);
            JSONArray imgs = new JSONArray();
            for (int pi = 0; pi < renderCount; pi++) {
                PdfRenderer.Page page = renderer.openPage(pi);
                Bitmap bmp = null;
                try {
                    int pw = Math.max(1, page.getWidth());
                    int ph = Math.max(1, page.getHeight());
                    float sc = Math.min(2.2f, 1440.0f / (float) Math.max(pw, ph));
                    int bw = Math.max(1, Math.round(pw * sc));
                    int bh = Math.max(1, Math.round(ph * sc));
                    bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888);
                    Canvas cv = new Canvas(bmp);
                    cv.drawColor(Color.WHITE);
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    imgs.put(saveBitmapAsAttachment(ctx, bmp, name + " (第" + (pi + 1) + "/" + totalPages + "页)"));
                } finally {
                    try { page.close(); } catch (Exception ignored) {}
                    if (bmp != null && !bmp.isRecycled()) { try { bmp.recycle(); } catch (Exception ignored) {} }
                }
            }
            item.put("ok", true);
            item.put("isPdfImages", true);
            item.put("name", name);
            item.put("size", size >= 0 ? size : tmpPdf.length());
            item.put("pageCount", totalPages);
            item.put("renderedPages", renderCount);
            item.put("images", imgs);
        } catch (Exception e) {
            try {
                item.put("ok", false);
                item.put("name", name);
                item.put("error", "PDF 渲染失败: " + (e.getMessage() != null ? e.getMessage() : String.valueOf(e)));
            } catch (Exception ignored) {}
        } finally {
            if (renderer != null) { try { renderer.close(); } catch (Exception ignored) {} }
            if (pfd != null) { try { pfd.close(); } catch (Exception ignored) {} }
            if (tmpPdf != null && tmpPdf.exists()) { try { tmpPdf.delete(); } catch (Exception ignored) {} }
        }
        return item;
    }

    // =========================================================================
    // 5. Workspace Management (Auto Default Workstation / Local / ZIP / SAF)
    // =========================================================================

    public static File getWorkspacesRoot(Context ctx) {
        File dir = new File(ctx.getApplicationContext().getFilesDir(), "workspaces");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static File getPrivateWsDir(Context ctx, String wsId) {
        return new File(getWorkspacesRoot(ctx), sanitizeId(wsId));
    }

    private static File getSafSnapshotsRoot(Context ctx, String wsId) {
        File root = new File(ctx.getApplicationContext().getFilesDir(), "ws_saf_snapshots");
        File dir = new File(root, sanitizeId(wsId));
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static String sanitizeId(String id) {
        if (id == null) return DEFAULT_WS_ID;
        String s = id.replaceAll("[^A-Za-z0-9_\\-]", "");
        return s.length() == 0 ? DEFAULT_WS_ID : s;
    }

    public static String listWorkspacesJson(Context ctx) {
        synchronized (WS_LOCK) { return MirrorNativeKit.nativePrefs(ctx).getString(KEY_WS_INDEX, "[]"); }
    }

    private static JSONArray readIndexArr(Context ctx) {
        try { return new JSONArray(MirrorNativeKit.nativePrefs(ctx).getString(KEY_WS_INDEX, "[]")); }
        catch (Exception e) { return new JSONArray(); }
    }

    private static void saveIndexArr(Context ctx, JSONArray arr) {
        MirrorNativeKit.nativePrefs(ctx).edit().putString(KEY_WS_INDEX, arr.toString()).apply();
    }

    public static JSONObject findWorkspaceMeta(Context ctx, String wsId) {
        if (wsId == null || wsId.length() == 0) return null;
        synchronized (WS_LOCK) {
            JSONArray arr = readIndexArr(ctx);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null && wsId.equals(o.optString("id", ""))) return o;
            }
            return null;
        }
    }

    public static JSONObject ensureDefaultWorkstation(Context ctx) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                JSONArray arr = readIndexArr(ctx);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null && DEFAULT_WS_ID.equals(o.optString("id", ""))) {
                        File d = getPrivateWsDir(ctx, DEFAULT_WS_ID);
                        if (!d.exists()) d.mkdirs();
                        out.put("ok", true); out.put("workspace", o); return out;
                    }
                }
                File dir = getPrivateWsDir(ctx, DEFAULT_WS_ID);
                if (!dir.exists()) dir.mkdirs();
                JSONObject meta = new JSONObject();
                meta.put("id", DEFAULT_WS_ID); meta.put("kind", "local"); meta.put("name", "默认工作站");
                meta.put("isDefault", true); meta.put("path", dir.getAbsolutePath()); meta.put("createdAt", System.currentTimeMillis());
                JSONArray next = new JSONArray(); next.put(meta);
                for (int i = 0; i < arr.length(); i++) next.put(arr.get(i));
                saveIndexArr(ctx, next);
                out.put("ok", true); out.put("workspace", meta);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static JSONObject createPrivateWorkspace(Context ctx, String name) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                String id = "ws_" + Long.toString(System.currentTimeMillis(), 36);
                File dir = getPrivateWsDir(ctx, id);
                if (!dir.exists()) dir.mkdirs();
                JSONObject meta = new JSONObject();
                meta.put("id", id); meta.put("kind", "local");
                meta.put("name", (name == null || name.trim().length() == 0) ? "新建工作区" : name.trim());
                meta.put("path", dir.getAbsolutePath()); meta.put("createdAt", System.currentTimeMillis());
                JSONArray arr = readIndexArr(ctx); arr.put(meta); saveIndexArr(ctx, arr);
                out.put("ok", true); out.put("workspace", meta);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static JSONObject registerSafWorkspace(Context ctx, Uri treeUri, String displayName) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                String uriStr = treeUri.toString();
                JSONArray arr = readIndexArr(ctx);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject ex = arr.optJSONObject(i);
                    if (ex != null && "saf".equals(ex.optString("kind", "")) && uriStr.equals(ex.optString("treeUri", ""))) {
                        out.put("ok", true); out.put("workspace", ex); return out;
                    }
                }
                String id = "saf_" + Long.toString(System.currentTimeMillis(), 36);
                String name = (displayName != null && displayName.trim().length() > 0) ? displayName.trim() : "本地文件夹";
                JSONObject meta = new JSONObject();
                meta.put("id", id); meta.put("kind", "saf"); meta.put("name", name);
                meta.put("treeUri", uriStr); meta.put("createdAt", System.currentTimeMillis());
                arr.put(meta); saveIndexArr(ctx, arr);
                out.put("ok", true); out.put("workspace", meta);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static JSONObject deleteWorkspace(Context ctx, String wsId) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                JSONArray arr = readIndexArr(ctx);
                JSONArray next = new JSONArray();
                JSONObject removed = null;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o == null) continue;
                    if (wsId.equals(o.optString("id", ""))) removed = o; else next.put(o);
                }
                saveIndexArr(ctx, next);
                if (removed != null) {
                    if ("local".equals(removed.optString("kind", ""))) deleteRecursive(getPrivateWsDir(ctx, wsId));
                    else if ("saf".equals(removed.optString("kind", ""))) deleteRecursive(getSafSnapshotsRoot(ctx, wsId));
                }
                deleteWorkspaceArchiveData(ctx, wsId);
                out.put("ok", true);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static JSONObject importZipToWorkspace(Context ctx, Uri zipUri, String displayName) {
        JSONObject out = new JSONObject();
        String id = "zip_" + Long.toString(System.currentTimeMillis(), 36);
        File targetDir = getPrivateWsDir(ctx, id);
        try {
            if (!targetDir.exists()) targetDir.mkdirs();
            String canonicalRoot = targetDir.getCanonicalPath() + File.separator;
            InputStream rawIn = ctx.getContentResolver().openInputStream(zipUri);
            if (rawIn == null) throw new Exception("无法读取所选 ZIP 文件");
            int fileCount = 0; long totalBytes = 0L;
            ZipInputStream zis = new ZipInputStream(new BufferedInputStream(rawIn, 16384));
            try {
                ZipEntry ze; byte[] buf = new byte[8192];
                while ((ze = zis.getNextEntry()) != null) {
                    String name = ze.getName();
                    if (name == null || name.length() == 0) { zis.closeEntry(); continue; }
                    if (name.contains("__MACOSX/") || name.endsWith("/.DS_Store")) { zis.closeEntry(); continue; }
                    File dst = new File(targetDir, name);
                    String canonDst = dst.getCanonicalPath();
                    if (!canonDst.startsWith(canonicalRoot) && !canonDst.equals(targetDir.getCanonicalPath())) {
                        throw new Exception("安全拦截：ZIP 含越权路径 " + name);
                    }
                    if (ze.isDirectory()) { if (!dst.exists()) dst.mkdirs(); }
                    else {
                        if (++fileCount > MAX_ZIP_IMPORT_FILES) throw new Exception("ZIP 内文件数量超过上限 (" + MAX_ZIP_IMPORT_FILES + ")");
                        File parent = dst.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();
                        FileOutputStream fos = new FileOutputStream(dst);
                        try {
                            int n;
                            while ((n = zis.read(buf)) != -1) {
                                totalBytes += n;
                                if (totalBytes > MAX_ZIP_IMPORT_BYTES) throw new Exception("ZIP 解压体积超过安全上限 (256MB)");
                                fos.write(buf, 0, n);
                            }
                            fos.flush();
                        } finally { try { fos.close(); } catch (Exception ignored) {} }
                    }
                    zis.closeEntry();
                }
            } finally { try { zis.close(); } catch (Exception ignored) {} }
            String wsName = (displayName != null && displayName.trim().length() > 0) ? displayName.trim().replaceAll("(?i)\\.zip$", "") : "导入工程";
            JSONObject meta = new JSONObject();
            meta.put("id", id); meta.put("kind", "local"); meta.put("name", wsName);
            meta.put("path", targetDir.getAbsolutePath()); meta.put("fileCount", fileCount); meta.put("createdAt", System.currentTimeMillis());
            synchronized (WS_LOCK) { JSONArray arr = readIndexArr(ctx); arr.put(meta); saveIndexArr(ctx, arr); }
            out.put("ok", true); out.put("workspace", meta); out.put("fileCount", fileCount);
        } catch (Exception e) {
            deleteRecursive(targetDir);
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static void exportWorkspaceToZipStream(Context ctx, String wsId, OutputStream os) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(os, 16384));
        try {
            if ("local".equals(meta.optString("kind", ""))) {
                File root = getPrivateWsDir(ctx, wsId);
                if (!root.exists()) throw new Exception("工作区目录不存在");
                zipLocalDir(root, root, zos, new HashSet<String>());
            } else if ("saf".equals(meta.optString("kind", ""))) {
                Uri treeUri = Uri.parse(meta.getString("treeUri"));
                zipSafDir(ctx.getContentResolver(), treeUri, DocumentsContract.getTreeDocumentId(treeUri), "", zos);
            }
            zos.finish(); zos.flush();
        } finally { try { zos.close(); } catch (Exception ignored) {} }
    }

    private static void zipLocalDir(File root, File cur, ZipOutputStream zos, Set<String> visitedDirs) throws Exception {
        String curCanon = cur.getCanonicalPath();
        if (!visitedDirs.add(curCanon)) return;
        File[] children = cur.listFiles(); if (children == null) return;
        Arrays.sort(children, new Comparator<File>() { @Override public int compare(File a, File b) { return a.getName().compareTo(b.getName()); } });
        String rootPrefix = root.getCanonicalPath() + File.separator;
        byte[] buf = new byte[8192];
        for (File f : children) {
            if (f.isDirectory()) {
                if (SNAPSHOT_DIR_NAME.equals(f.getName()) || ".git".equals(f.getName())) continue;
                zipLocalDir(root, f, zos, visitedDirs);
            } else {
                String canon = f.getCanonicalPath();
                if (!canon.startsWith(rootPrefix)) continue;
                zos.putNextEntry(new ZipEntry(canon.substring(rootPrefix.length()).replace('\\', '/')));
                FileInputStream fis = new FileInputStream(f);
                try { int n; while ((n = fis.read(buf)) != -1) zos.write(buf, 0, n); }
                finally { try { fis.close(); } catch (Exception ignored) {} }
                zos.closeEntry();
            }
        }
    }

    private static void zipSafDir(ContentResolver cr, Uri treeUri, String parentDocId, String prefix, ZipOutputStream zos) throws Exception {
        Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId), new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE
        }, null, null, null);
        if (c == null) return;
        byte[] buf = new byte[8192];
        try {
            while (c.moveToNext()) {
                String docId = c.getString(0), name = c.getString(1), mime = c.getString(2);
                if (name == null || name.length() == 0) continue;
                String rel = prefix.length() == 0 ? name : (prefix + "/" + name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (SNAPSHOT_DIR_NAME.equals(name) || ".git".equals(name)) continue;
                    zipSafDir(cr, treeUri, docId, rel, zos);
                } else {
                    zos.putNextEntry(new ZipEntry(rel));
                    InputStream is = cr.openInputStream(DocumentsContract.buildDocumentUriUsingTree(treeUri, docId));
                    if (is != null) {
                        try { int n; while ((n = is.read(buf)) != -1) zos.write(buf, 0, n); }
                        finally { try { is.close(); } catch (Exception ignored) {} }
                    }
                    zos.closeEntry();
                }
            }
        } finally { try { c.close(); } catch (Exception ignored) {} }
    }

    private static String normalizeRelPath(String relPath) throws Exception {
        if (relPath == null) return "";
        String p = relPath.trim().replace('\\', '/');
        while (p.startsWith("/")) p = p.substring(1);
        while (p.endsWith("/") && p.length() > 0) p = p.substring(0, p.length() - 1);
        if (p.equals(".") || p.equals("./")) return "";
        String[] segs = p.split("/");
        List<String> clean = new ArrayList<String>();
        for (String s : segs) {
            if (s.length() == 0 || ".".equals(s)) continue;
            if ("..".equals(s)) throw new Exception("非法相对路径（禁止 .. 越权）");
            if (SNAPSHOT_DIR_NAME.equals(s)) throw new Exception("禁止访问内部快照目录");
            clean.add(s);
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < clean.size(); i++) { if (i > 0) sb.append('/'); sb.append(clean.get(i)); }
        return sb.toString();
    }

    private static boolean isBinaryFileName(String name) {
        if (name == null) return false;
        String low = name.toLowerCase(Locale.US);
        int dot = low.lastIndexOf('.');
        return dot >= 0 && BINARY_EXTS.contains(low.substring(dot));
    }

    private static File resolveLocalFile(Context ctx, String wsId, String relPath) throws Exception {
        File root = getPrivateWsDir(ctx, wsId);
        if (!root.exists()) throw new Exception("工作区目录不存在");
        String norm = normalizeRelPath(relPath);
        File target = norm.length() == 0 ? root : new File(root, norm);
        String canonRoot = root.getCanonicalPath();
        String canonTarget = target.getCanonicalPath();
        if (!canonTarget.equals(canonRoot) && !canonTarget.startsWith(canonRoot + File.separator)) {
            throw new Exception("路径越界，已拦截");
        }
        return target;
    }

    public static JSONObject listFiles(Context ctx, String wsId, String subPath, int maxEntries) {
        JSONObject out = new JSONObject();
        int cap = (maxEntries <= 0 || maxEntries > 2000) ? 500 : maxEntries;
        try {
            JSONObject meta = findWorkspaceMeta(ctx, wsId);
            if (meta == null) throw new Exception("工作区不存在");
            String normSub = normalizeRelPath(subPath);
            JSONArray files = new JSONArray();
            boolean[] truncated = new boolean[]{false};
            if ("local".equals(meta.optString("kind", ""))) {
                File root = getPrivateWsDir(ctx, wsId);
                File startDir = resolveLocalFile(ctx, wsId, normSub);
                if (!startDir.exists() || !startDir.isDirectory()) throw new Exception("目录不存在: " + normSub);
                String rootPrefix = root.getCanonicalPath() + File.separator;
                ArrayDeque<File> q = new ArrayDeque<File>();
                Set<String> visitedDirs = new HashSet<String>();
                q.add(startDir);
                while (!q.isEmpty()) {
                    File dir = q.poll();
                    String dirCanon = dir.getCanonicalPath();
                    if (!visitedDirs.add(dirCanon)) continue;
                    File[] kids = dir.listFiles();
                    if (kids == null) continue;
                    Arrays.sort(kids, new Comparator<File>() {
                        @Override public int compare(File a, File b) {
                            if (a.isDirectory() != b.isDirectory()) return a.isDirectory() ? -1 : 1;
                            return a.getName().compareToIgnoreCase(b.getName());
                        }
                    });
                    for (File f : kids) {
                        if (f.isDirectory()) {
                            if (IGNORED_DIRS.contains(f.getName())) continue;
                            q.add(f);
                        } else {
                            if (files.length() >= cap) { truncated[0] = true; break; }
                            String canon = f.getCanonicalPath();
                            String rel = canon.startsWith(rootPrefix) ? canon.substring(rootPrefix.length()).replace('\\', '/') : f.getName();
                            JSONObject item = new JSONObject();
                            item.put("path", rel); item.put("size", f.length()); item.put("binary", isBinaryFileName(f.getName()));
                            files.put(item);
                        }
                    }
                    if (truncated[0]) break;
                }
            } else if ("saf".equals(meta.optString("kind", ""))) {
                Uri treeUri = Uri.parse(meta.getString("treeUri"));
                ContentResolver cr = ctx.getContentResolver();
                String startDocId = normSub.length() == 0 ? DocumentsContract.getTreeDocumentId(treeUri) : findSafDocId(cr, treeUri, normSub, false);
                if (startDocId == null) throw new Exception("目录不存在: " + normSub);
                ArrayDeque<String[]> q = new ArrayDeque<String[]>();
                q.add(new String[]{startDocId, normSub});
                while (!q.isEmpty()) {
                    String[] cur = q.poll();
                    Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, cur[0]), new String[]{
                            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                            DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE
                    }, null, null, null);
                    if (c == null) continue;
                    try {
                        while (c.moveToNext()) {
                            String docId = c.getString(0), name = c.getString(1), mime = c.getString(2);
                            long sz = c.isNull(3) ? 0L : c.getLong(3);
                            if (name == null || name.length() == 0) continue;
                            String rel = cur[1].length() == 0 ? name : (cur[1] + "/" + name);
                            if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                                if (IGNORED_DIRS.contains(name)) continue;
                                q.add(new String[]{docId, rel});
                            } else {
                                if (files.length() >= cap) { truncated[0] = true; break; }
                                JSONObject item = new JSONObject();
                                item.put("path", rel); item.put("size", sz); item.put("binary", isBinaryFileName(name));
                                files.put(item);
                            }
                        }
                    } finally { try { c.close(); } catch (Exception ignored) {} }
                    if (truncated[0]) break;
                }
            }
            out.put("ok", true); out.put("files", files); out.put("count", files.length()); out.put("truncated", truncated[0]);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject globFiles(Context ctx, String wsId, String globPattern, int maxEntries) {
        JSONObject out = new JSONObject();
        int cap = (maxEntries <= 0 || maxEntries > 500) ? 150 : maxEntries;
        try {
            JSONObject listing = listFiles(ctx, wsId, "", 2000);
            if (!listing.optBoolean("ok", false)) return listing;
            String patStr = (globPattern == null || globPattern.trim().length() == 0) ? "*" : globPattern.trim();
            Pattern regex = globToRegex(patStr);
            JSONArray files = listing.optJSONArray("files");
            JSONArray matched = new JSONArray();
            if (files != null) {
                for (int i = 0; i < files.length() && matched.length() < cap; i++) {
                    JSONObject f = files.optJSONObject(i); if (f == null) continue;
                    String p = f.optString("path", "");
                    if (regex.matcher(p).matches() || p.toLowerCase(Locale.US).contains(patStr.replace("*", "").toLowerCase(Locale.US))) matched.put(f);
                }
            }
            out.put("ok", true); out.put("files", matched); out.put("count", matched.length());
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    private static Pattern globToRegex(String glob) {
        StringBuilder sb = new StringBuilder("^"); int n = glob.length();
        for (int i = 0; i < n; i++) {
            char c = glob.charAt(i);
            if (c == '*') { if (i + 1 < n && glob.charAt(i + 1) == '*') { sb.append(".*"); i++; if (i + 1 < n && glob.charAt(i + 1) == '/') i++; } else sb.append("[^/]*"); }
            else if (c == '?') sb.append("[^/]");
            else if (".()+-|^$[]{}".indexOf(c) >= 0) sb.append('\\').append(c);
            else sb.append(c);
        }
        sb.append('$');
        return Pattern.compile(sb.toString(), Pattern.CASE_INSENSITIVE);
    }

    public static JSONObject searchText(Context ctx, String wsId, String query, boolean isRegex, int maxHits) {
        JSONObject out = new JSONObject();
        int cap = (maxHits <= 0 || maxHits > 200) ? 80 : maxHits;
        try {
            if (query == null || query.length() == 0) throw new Exception("搜索关键词不能为空");
            Pattern pat = isRegex ? Pattern.compile(query, Pattern.CASE_INSENSITIVE) : null;
            String qLow = query.toLowerCase(Locale.US);
            JSONObject listing = listFiles(ctx, wsId, "", 1500);
            if (!listing.optBoolean("ok", false)) return listing;
            JSONArray files = listing.optJSONArray("files");
            JSONArray hits = new JSONArray();
            if (files != null) {
                for (int i = 0; i < files.length() && hits.length() < cap; i++) {
                    JSONObject fObj = files.optJSONObject(i);
                    if (fObj == null || fObj.optBoolean("binary", false)) continue;
                    if (fObj.optLong("size", 0L) > 2L * 1024L * 1024L) continue;
                    String rel = fObj.optString("path", "");
                    String content = readWholeTextInternal(ctx, wsId, rel);
                    if (content == null) continue;
                    String[] lines = content.split("\\r?\\n", -1);
                    for (int ln = 0; ln < lines.length && hits.length() < cap; ln++) {
                        String line = lines[ln];
                        boolean matched = pat != null ? pat.matcher(line).find() : line.toLowerCase(Locale.US).contains(qLow);
                        if (matched) {
                            JSONObject h = new JSONObject();
                            h.put("path", rel); h.put("line", ln + 1);
                            String preview = line.trim();
                            if (preview.length() > 180) preview = preview.substring(0, 180) + "...";
                            h.put("text", preview); hits.put(h);
                        }
                    }
                }
            }
            out.put("ok", true); out.put("hits", hits); out.put("count", hits.length()); out.put("truncated", hits.length() >= cap);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject readFileLines(Context ctx, String wsId, String relPath, int startLine, int endLine) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            String text = readWholeTextInternal(ctx, wsId, norm);
            if (text == null) throw new Exception("文件不存在: " + norm);
            String[] lines = text.split("\\r?\\n", -1);
            int total = lines.length;
            int s = Math.max(1, startLine <= 0 ? 1 : startLine);
            int e = endLine <= 0 ? Math.min(total, s + 299) : Math.min(total, endLine);
            if (e - s > 600) e = s + 600;
            StringBuilder sb = new StringBuilder();
            for (int i = s; i <= e; i++) {
                if (i > s) sb.append('\n');
                sb.append(i).append(": ").append(lines[i - 1]);
            }
            out.put("ok", true); out.put("path", norm); out.put("totalLines", total);
            out.put("startLine", s); out.put("endLine", e); out.put("truncated", e < total);
            out.put("content", sb.toString());
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject readRawFile(Context ctx, String wsId, String relPath) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            String text = readWholeTextInternal(ctx, wsId, norm);
            if (text == null) throw new Exception("文件不存在: " + norm);
            out.put("ok", true); out.put("path", norm); out.put("content", text);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    /** v4.0.32: Snapshot all small text files in workspace to mount into built-in Python/JS sandbox. */
    public static JSONObject readWorkspaceBundle(Context ctx, String wsId, int maxFiles, int maxTotalChars) {
        JSONObject out = new JSONObject();
        int fCap = (maxFiles <= 0 || maxFiles > 80) ? 40 : maxFiles;
        int cCap = (maxTotalChars <= 0 || maxTotalChars > 1200000) ? 600000 : maxTotalChars;
        try {
            JSONObject listing = listFiles(ctx, wsId, "", fCap * 2);
            if (!listing.optBoolean("ok", false)) return listing;
            JSONArray files = listing.optJSONArray("files");
            JSONObject map = new JSONObject();
            int totalChars = 0;
            if (files != null) {
                for (int i = 0; i < files.length() && map.length() < fCap; i++) {
                    JSONObject f = files.optJSONObject(i);
                    if (f == null || f.optBoolean("binary", false)) continue;
                    if (f.optLong("size", 0L) > 256 * 1024L) continue;
                    String p = f.optString("path", "");
                    String txt = readWholeTextInternal(ctx, wsId, p);
                    if (txt == null) continue;
                    if (totalChars + txt.length() > cCap) continue;
                    map.put(p, txt);
                    totalChars += txt.length();
                }
            }
            out.put("ok", true); out.put("files", map); out.put("count", map.length());
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject writeFileWithBackup(Context ctx, String wsId, String relPath, String content, String snapshotId) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            String oldText = readWholeTextInternal(ctx, wsId, norm);
            boolean existed = oldText != null;
            if (snapshotId != null && snapshotId.length() > 0) recordSnapshotBeforeChange(ctx, wsId, snapshotId, norm, existed, oldText);
            writeWholeTextInternal(ctx, wsId, norm, content == null ? "" : content);
            out.put("ok", true); out.put("path", norm); out.put("created", !existed); out.put("snapshotId", snapshotId == null ? "" : snapshotId);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject patchFileWithBackup(Context ctx, String wsId, String relPath,
                                                 String searchStr, String replaceStr,
                                                 boolean replaceAll, String snapshotId) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            if (searchStr == null || searchStr.length() == 0) throw new Exception("SEARCH 匹配内容不能为空");
            String oldText = readWholeTextInternal(ctx, wsId, norm);
            if (oldText == null) throw new Exception("目标文件不存在: " + norm);
            String rep = replaceStr == null ? "" : replaceStr;
            String working = oldText, needle = searchStr;
            boolean useCrlf = oldText.contains("\r\n");
            if (!working.contains(needle)) {
                String normOld = oldText.replace("\r\n", "\n"), normNeedle = searchStr.replace("\r\n", "\n"), normRep = rep.replace("\r\n", "\n");
                if (!normOld.contains(normNeedle)) throw new Exception("未在 " + norm + " 中找到精确匹配的 SEARCH 片段，请先 read_file 核对行内容");
                working = normOld; needle = normNeedle; rep = normRep;
            }
            int occurrences = countOccurrences(working, needle);
            if (occurrences > 1 && !replaceAll) throw new Exception("在 " + norm + " 中匹配到 " + occurrences + " 处相同片段，请补充更多上下文行以精确定位");
            String updated = replaceAll ? working.replace(needle, rep) : replaceFirstLiteral(working, needle, rep);
            if (useCrlf && !updated.contains("\r\n") && updated.contains("\n")) updated = updated.replace("\n", "\r\n");
            if (snapshotId != null && snapshotId.length() > 0) recordSnapshotBeforeChange(ctx, wsId, snapshotId, norm, true, oldText);
            writeWholeTextInternal(ctx, wsId, norm, updated);
            out.put("ok", true); out.put("path", norm); out.put("replacedCount", replaceAll ? occurrences : 1); out.put("snapshotId", snapshotId == null ? "" : snapshotId);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject deleteFileWithBackup(Context ctx, String wsId, String relPath, String snapshotId) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            String oldText = readWholeTextInternal(ctx, wsId, norm);
            if (oldText == null) throw new Exception("文件不存在: " + norm);
            if (snapshotId != null && snapshotId.length() > 0) recordSnapshotBeforeChange(ctx, wsId, snapshotId, norm, true, oldText);
            deleteFileInternal(ctx, wsId, norm);
            out.put("ok", true); out.put("path", norm); out.put("snapshotId", snapshotId == null ? "" : snapshotId);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject rollbackSnapshot(Context ctx, String wsId, String snapshotId) {
        JSONObject out = new JSONObject();
        try {
            if (snapshotId == null || snapshotId.trim().length() == 0) throw new Exception("快照 ID 不能为空");
            File snapDir = getSnapshotDir(ctx, wsId, snapshotId);
            File manifestFile = new File(snapDir, "manifest.json");
            if (!manifestFile.exists()) throw new Exception("未找到对应修改快照，无法撤回");
            JSONObject manifest = new JSONObject(readFileBytesUtf8(manifestFile));
            JSONArray entries = manifest.optJSONArray("entries");
            int restored = 0;
            if (entries != null) {
                for (int i = entries.length() - 1; i >= 0; i--) {
                    JSONObject ent = entries.optJSONObject(i); if (ent == null) continue;
                    String path = ent.optString("path", ""); boolean existed = ent.optBoolean("existed", false); String blobName = ent.optString("blob", "");
                    if (path.length() == 0) continue;
                    if (existed) { File blob = new File(snapDir, blobName); if (blob.exists()) { writeWholeTextInternal(ctx, wsId, path, readFileBytesUtf8(blob)); restored++; } }
                    else { try { deleteFileInternal(ctx, wsId, path); restored++; } catch (Exception ignored) {} }
                }
            }
            deleteRecursive(snapDir);
            out.put("ok", true); out.put("restored", restored);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    private static File getSnapshotDir(Context ctx, String wsId, String snapshotId) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        File base = "local".equals(meta.optString("kind", "")) ? new File(getPrivateWsDir(ctx, wsId), SNAPSHOT_DIR_NAME) : getSafSnapshotsRoot(ctx, wsId);
        File dir = new File(base, sanitizeId(snapshotId));
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static void recordSnapshotBeforeChange(Context ctx, String wsId, String snapshotId, String relPath, boolean existed, String oldText) throws Exception {
        File snapDir = getSnapshotDir(ctx, wsId, snapshotId);
        File manifestFile = new File(snapDir, "manifest.json");
        JSONObject manifest = manifestFile.exists() ? new JSONObject(readFileBytesUtf8(manifestFile)) : new JSONObject();
        JSONArray entries = manifest.optJSONArray("entries");
        if (entries == null) entries = new JSONArray();
        for (int i = 0; i < entries.length(); i++) { JSONObject e = entries.optJSONObject(i); if (e != null && relPath.equals(e.optString("path", ""))) return; }
        String blobName = "b_" + entries.length() + ".bak";
        if (existed && oldText != null) writeFileBytesUtf8(new File(snapDir, blobName), oldText);
        JSONObject item = new JSONObject(); item.put("path", relPath); item.put("existed", existed); item.put("blob", blobName);
        entries.put(item); manifest.put("entries", entries); manifest.put("at", System.currentTimeMillis());
        writeFileBytesUtf8(manifestFile, manifest.toString());
    }

    private static String readWholeTextInternal(Context ctx, String wsId, String normRel) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        if ("local".equals(meta.optString("kind", ""))) {
            File f = resolveLocalFile(ctx, wsId, normRel);
            if (!f.exists() || !f.isFile()) return null;
            if (f.length() > MAX_READ_FILE_BYTES) throw new Exception("文件超过 4MB 读取上限");
            return readFileBytesUtf8(f);
        } else if ("saf".equals(meta.optString("kind", ""))) {
            Uri treeUri = Uri.parse(meta.getString("treeUri"));
            ContentResolver cr = ctx.getContentResolver();
            String docId = findSafDocId(cr, treeUri, normRel, false);
            if (docId == null) return null;
            InputStream is = cr.openInputStream(DocumentsContract.buildDocumentUriUsingTree(treeUri, docId));
            if (is == null) return null;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try {
                byte[] buf = new byte[8192]; int n; long total = 0L;
                while ((n = is.read(buf)) != -1) { total += n; if (total > MAX_READ_FILE_BYTES) throw new Exception("文件超过 4MB 读取上限"); bos.write(buf, 0, n); }
            } finally { try { is.close(); } catch (Exception ignored) {} }
            return new String(bos.toByteArray(), "UTF-8");
        }
        return null;
    }

    private static void writeWholeTextInternal(Context ctx, String wsId, String normRel, String text) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        if ("local".equals(meta.optString("kind", ""))) {
            File f = resolveLocalFile(ctx, wsId, normRel);
            File parent = f.getParentFile();
            if (parent != null && !parent.exists()) parent.mkdirs();
            writeFileBytesUtf8(f, text);
        } else if ("saf".equals(meta.optString("kind", ""))) {
            Uri treeUri = Uri.parse(meta.getString("treeUri"));
            ContentResolver cr = ctx.getContentResolver();
            String docId = findSafDocId(cr, treeUri, normRel, false);
            Uri docUri;
            if (docId != null) docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
            else {
                int slash = normRel.lastIndexOf('/');
                String parentPath = slash > 0 ? normRel.substring(0, slash) : "";
                String fileName = slash >= 0 ? normRel.substring(slash + 1) : normRel;
                String parentDocId = parentPath.length() == 0 ? DocumentsContract.getTreeDocumentId(treeUri) : findSafDocId(cr, treeUri, parentPath, true);
                if (parentDocId == null) throw new Exception("无法创建父目录: " + parentPath);
                docUri = DocumentsContract.createDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId), "application/octet-stream", fileName);
                if (docUri == null) throw new Exception("无法在 SAF 目录创建文件: " + normRel);
            }
            OutputStream os = cr.openOutputStream(docUri, "wt");
            if (os == null) os = cr.openOutputStream(docUri, "w");
            if (os == null) throw new Exception("无法写入 SAF 文件: " + normRel);
            try { os.write(text.getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
        }
    }

    private static void deleteFileInternal(Context ctx, String wsId, String normRel) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        if ("local".equals(meta.optString("kind", ""))) {
            File f = resolveLocalFile(ctx, wsId, normRel);
            if (f.exists() && !f.delete()) throw new Exception("删除文件失败: " + normRel);
        } else if ("saf".equals(meta.optString("kind", ""))) {
            Uri treeUri = Uri.parse(meta.getString("treeUri"));
            ContentResolver cr = ctx.getContentResolver();
            String docId = findSafDocId(cr, treeUri, normRel, false);
            if (docId != null) DocumentsContract.deleteDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, docId));
        }
    }

    private static String findSafDocId(ContentResolver cr, Uri treeUri, String normRel, boolean createMissingDirs) throws Exception {
        String curDocId = DocumentsContract.getTreeDocumentId(treeUri);
        if (normRel == null || normRel.length() == 0) return curDocId;
        for (String seg : normRel.split("/")) {
            if (seg.length() == 0) continue;
            String foundId = null;
            Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, curDocId), new String[]{
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME
            }, null, null, null);
            if (c != null) {
                try { while (c.moveToNext()) { if (seg.equals(c.getString(1))) { foundId = c.getString(0); break; } } }
                finally { try { c.close(); } catch (Exception ignored) {} }
            }
            if (foundId == null) {
                if (createMissingDirs) {
                    Uri created = DocumentsContract.createDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, curDocId), DocumentsContract.Document.MIME_TYPE_DIR, seg);
                    if (created == null) return null;
                    foundId = DocumentsContract.getDocumentId(created);
                } else return null;
            }
            curDocId = foundId;
        }
        return curDocId;
    }

    private static String readFileBytesUtf8(File f) throws Exception {
        FileInputStream fis = new FileInputStream(f);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try { byte[] buf = new byte[8192]; int n; while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n); }
        finally { try { fis.close(); } catch (Exception ignored) {} }
        return new String(bos.toByteArray(), "UTF-8");
    }

    private static void writeFileBytesUtf8(File f, String s) throws Exception {
        FileOutputStream fos = new FileOutputStream(f);
        try { fos.write(s.getBytes("UTF-8")); fos.flush(); } finally { try { fos.close(); } catch (Exception ignored) {} }
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) { File[] kids = f.listFiles(); if (kids != null) { for (File k : kids) deleteRecursive(k); } }
        try { f.delete(); } catch (Exception ignored) {}
    }

    private static int countOccurrences(String haystack, String needle) {
        int count = 0, idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) >= 0) { count++; idx += needle.length(); }
        return count;
    }

    private static String replaceFirstLiteral(String haystack, String needle, String replacement) {
        int idx = haystack.indexOf(needle);
        if (idx < 0) return haystack;
        return haystack.substring(0, idx) + replacement + haystack.substring(idx + needle.length());
    }

    // =========================================================================
    // 6. Multi-Platform Connectors Engine (GitHub / Gitee / GitLab / Gitea / Custom)
    // =========================================================================

    private static String connectorVaultKey(String provider) {
        String p = provider == null ? "" : provider.trim().toLowerCase(Locale.US).replaceAll("[^a-z0-9_\\-]", "");
        if ("github".equals(p)) return "sys:gh_pat";
        return "sys:conn_" + (p.length() == 0 ? "custom" : p);
    }

    public static void saveConnectorToken(Context ctx, String provider, String token) {
        String k = connectorVaultKey(provider);
        if (token == null || token.trim().length() == 0) MirrorNativeKit.vaultRemove(ctx, k);
        else MirrorNativeKit.vaultWrite(ctx, k, token.trim());
    }

    public static boolean hasConnectorToken(Context ctx, String provider) {
        String t = MirrorNativeKit.vaultRead(ctx, connectorVaultKey(provider));
        return t != null && t.length() > 0;
    }

    public static JSONObject connectorApiFetch(Context ctx, String provider, String baseUrl,
                                               String pathOrUrl, String method, String body, String webUa) {
        JSONObject res = new JSONObject();
        HttpURLConnection conn = null;
        try {
            String p = provider == null ? "github" : provider.trim().toLowerCase(Locale.US);
            String token = MirrorNativeKit.vaultRead(ctx, connectorVaultKey(p));
            String effBase = baseUrl == null ? "" : baseUrl.trim();
            while (effBase.endsWith("/")) effBase = effBase.substring(0, effBase.length() - 1);
            if ("github".equals(p)) effBase = "https://api.github.com";
            else if ("gitee".equals(p)) effBase = "https://gitee.com/api/v5";
            else if ("gitlab".equals(p)) { if (effBase.length() == 0) effBase = "https://gitlab.com"; if (!effBase.endsWith("/api/v4")) effBase = effBase + "/api/v4"; }
            else if ("gitea".equals(p)) { if (effBase.length() == 0) throw new Exception("请填写 Gitea / Forgejo 实例地址"); if (!effBase.endsWith("/api/v1")) effBase = effBase + "/api/v1"; }
            else { if (effBase.length() == 0 && (pathOrUrl == null || !MirrorNativeKit.isHttpOrHttpsUrl(pathOrUrl))) throw new Exception("请填写自定义连接器地址"); }
            String fullUrl, pClean = pathOrUrl == null ? "" : pathOrUrl.trim();
            if (MirrorNativeKit.isHttpOrHttpsUrl(pClean)) {
                if (effBase.length() > 0 && !MirrorNativeKit.originOfUrl(effBase).equals(MirrorNativeKit.originOfUrl(pClean))) throw new Exception("连接器跨源请求已拦截");
                fullUrl = pClean;
            } else {
                if (!pClean.startsWith("/") && pClean.length() > 0) pClean = "/" + pClean;
                fullUrl = effBase + pClean;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(fullUrl)) throw new Exception("无效的连接器接口地址");
            String reqUrl = fullUrl, m = (method == null || method.trim().length() == 0) ? "GET" : method.trim().toUpperCase(Locale.US);
            if ("gitee".equals(p) && token != null && token.length() > 0 && !reqUrl.contains("access_token=")) {
                reqUrl = reqUrl + (reqUrl.contains("?") ? "&" : "?") + "access_token=" + URLEncoder.encode(token, "UTF-8");
            }
            conn = MirrorNativeKit.openConnection(ctx, reqUrl);
            conn.setConnectTimeout(15000); conn.setReadTimeout(28000); conn.setRequestMethod(m);
            conn.setRequestProperty("Accept", "github".equals(p) ? "application/vnd.github+json" : "application/json");
            conn.setRequestProperty("User-Agent", (webUa != null && webUa.length() > 0) ? webUa : "MirrorStation/4.0.35");
            if ("github".equals(p)) { conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28"); if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token); }
            else if ("gitlab".equals(p)) { if (token != null && token.length() > 0) conn.setRequestProperty("PRIVATE-TOKEN", token); }
            else if ("gitea".equals(p)) { if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "token " + token); }
            else { if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token); }
            if (body != null && body.length() > 0 && !"GET".equals(m) && !"HEAD".equals(m)) {
                conn.setDoOutput(true); conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                OutputStream os = conn.getOutputStream();
                try { os.write(body.getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try { byte[] buf = new byte[8192]; int n; int total = 0; while ((n = is.read(buf)) != -1) { total += n; if (total > 8 * 1024 * 1024) break; bos.write(buf, 0, n); } }
                finally { try { is.close(); } catch (Exception ignored) {} }
                text = new String(bos.toByteArray(), "UTF-8");
            }
            res.put("ok", code >= 200 && code < 300); res.put("status", code); res.put("body", text);
        } catch (Exception e) {
            try { res.put("ok", false); res.put("status", 0); res.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        } finally { if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {} }
        return res;
    }

    public static JSONObject ghApiFetch(Context ctx, String url, String method, String body, String webUa) {
        return connectorApiFetch(ctx, "github", "https://api.github.com", url, method, body, webUa);
    }

    // =========================================================================
    // 7. v4.0.35 Full HTTP (GET/POST/Cancel for Background Polling), Native Drafts, Vision & Export
    // =========================================================================

    private static final Object DRAFT_LOCK = new Object();
    private static final int MAX_FULL_HTTP_BYTES = 20 * 1024 * 1024;
    private static final int MAX_IMAGE_SOURCE_BYTES = 20 * 1024 * 1024;

    private static boolean isNetworkThrowable(Throwable e) {
        Throwable cur = e;
        for (int depth = 0; cur != null && depth < 4; depth++) {
            if (cur instanceof UnknownHostException
                    || cur instanceof ConnectException
                    || cur instanceof SocketTimeoutException) {
                return true;
            }
            cur = cur.getCause();
        }
        String s = String.valueOf(e).toLowerCase(Locale.US);
        return s.contains("unknownhost") || s.contains("enetunreach") || s.contains("econnrefused")
                || s.contains("failed to connect") || s.contains("timed out") || s.contains("dns");
    }

    public static JSONObject httpRequestFull(Context ctx, String url, String method,
                                             String headersJson, String body,
                                             int timeoutMs, String webUa) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        InputStream is = null;
        try {
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) throw new Exception("无效的请求地址");
            String curUrl = url.trim();
            String origOrigin = MirrorNativeKit.originOfUrl(curUrl);
            String curMethod = (method == null || method.trim().length() == 0)
                    ? "POST" : method.trim().toUpperCase(Locale.US);
            String curBody = body;
            int effReadTimeout = (timeoutMs >= 5000 && timeoutMs <= 300000) ? timeoutMs : 120000;
            JSONObject parsedHeaders = (headersJson != null && headersJson.length() > 1)
                    ? new JSONObject(headersJson) : null;
            int status = 0;
            for (int hop = 0; hop < 4; hop++) {
                conn = MirrorNativeKit.openConnection(ctx, curUrl);
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(effReadTimeout);
                conn.setRequestMethod(curMethod);
                boolean sameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(curUrl));
                if (parsedHeaders != null) {
                    Iterator<String> keys = parsedHeaders.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        String kl = k.toLowerCase(Locale.US);
                        if (!sameOrig && ("authorization".equals(kl) || "cookie".equals(kl) || "x-api-key".equals(kl) || "x-goog-api-key".equals(kl) || "api-key".equals(kl))) continue;
                        conn.setRequestProperty(k, parsedHeaders.optString(k, ""));
                    }
                }
                if (webUa != null && webUa.length() > 0 && conn.getRequestProperty("User-Agent") == null) {
                    conn.setRequestProperty("User-Agent", webUa);
                }
                if (!"GET".equals(curMethod) && !"HEAD".equals(curMethod) && !"DELETE".equals(curMethod)) {
                    if (curBody != null && curBody.length() > 0) {
                        conn.setDoOutput(true);
                        byte[] bytes = curBody.getBytes("UTF-8");
                        OutputStream os = conn.getOutputStream();
                        try { os.write(bytes); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                    } else if ("POST".equals(curMethod)) {
                        conn.setDoOutput(true);
                        conn.setFixedLengthStreamingMode(0);
                        OutputStream os = conn.getOutputStream();
                        try { os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                    }
                }
                status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) break;
                    String nextUrl = new URL(new URL(curUrl), loc).toString();
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(nextUrl)) throw new Exception("非法重定向协议");
                    curUrl = nextUrl;
                    if (status == 303 || ((status == 301 || status == 302) && "POST".equals(curMethod))) {
                        curMethod = "GET";
                        curBody = null;
                    }
                    continue;
                }
                break;
            }
            if (conn == null) throw new Exception("重定向次数过多");
            String ct = conn.getHeaderField("Content-Type");
            String ra = conn.getHeaderField("Retry-After");
            is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String respBody = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n; int total = 0;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_FULL_HTTP_BYTES) break;
                    bos.write(buf, 0, n);
                }
                respBody = new String(bos.toByteArray(), "UTF-8");
            }
            out.put("ok", status >= 200 && status < 300);
            out.put("status", status);
            out.put("contentType", ct == null ? "" : ct);
            if (ra != null && ra.trim().length() > 0) out.put("retryAfter", ra.trim());
            out.put("body", respBody);
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("status", 0);
                out.put("isNetworkErr", isNetworkThrowable(e));
                out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
            } catch (Exception ignored) {}
        } finally {
            if (is != null) try { is.close(); } catch (Exception ignored) {}
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return out;
    }

    private static File getChatDraftsDir(Context ctx) {
        File dir = new File(ctx.getApplicationContext().getFilesDir(), "chat_drafts");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static boolean saveChatDraft(Context ctx, String sessId, String jsonStr) {
        if (ctx == null || sessId == null || sessId.trim().length() == 0 || jsonStr == null) return false;
        synchronized (DRAFT_LOCK) {
            try {
                File dir = getChatDraftsDir(ctx);
                String safe = sanitizeId(sessId);
                File dst = new File(dir, safe + ".json");
                File tmp = new File(dir, safe + ".json.tmp");
                writeFileBytesUtf8(tmp, jsonStr);
                if (!tmp.renameTo(dst)) {
                    writeFileBytesUtf8(dst, jsonStr);
                    tmp.delete();
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    public static String loadChatDraft(Context ctx, String sessId) {
        if (ctx == null || sessId == null || sessId.trim().length() == 0) return "";
        synchronized (DRAFT_LOCK) {
            try {
                File f = new File(getChatDraftsDir(ctx), sanitizeId(sessId) + ".json");
                if (!f.exists() || !f.isFile()) return "";
                return readFileBytesUtf8(f);
            } catch (Exception e) {
                return "";
            }
        }
    }

    public static void clearChatDraft(Context ctx, String sessId) {
        if (ctx == null || sessId == null || sessId.trim().length() == 0) return;
        synchronized (DRAFT_LOCK) {
            try {
                File f = new File(getChatDraftsDir(ctx), sanitizeId(sessId) + ".json");
                if (f.exists()) f.delete();
            } catch (Exception ignored) {}
        }
    }

    public static String listChatDraftsJson(Context ctx) {
        JSONArray arr = new JSONArray();
        if (ctx == null) return "[]";
        synchronized (DRAFT_LOCK) {
            try {
                File[] files = getChatDraftsDir(ctx).listFiles();
                if (files == null) return "[]";
                Arrays.sort(files, new Comparator<File>() {
                    @Override public int compare(File a, File b) {
                        return Long.compare(b.lastModified(), a.lastModified());
                    }
                });
                for (int i = 0; i < files.length && arr.length() < 12; i++) {
                    File f = files[i];
                    if (f == null || !f.isFile() || !f.getName().endsWith(".json")) continue;
                    try {
                        String raw = readFileBytesUtf8(f);
                        if (raw != null && raw.length() > 2) arr.put(new JSONObject(raw));
                    } catch (Exception ignored) {}
                }
            } catch (Exception ignored) {}
        }
        return arr.toString();
    }

    private static File getChatAttachmentsDir(Context ctx) {
        File dir = new File(ctx.getApplicationContext().getFilesDir(), "chat_attachments");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static String encodeThumbDataUri(Bitmap bmp) {
        if (bmp == null) return "";
        try {
            int w = bmp.getWidth(), h = bmp.getHeight();
            if (w <= 0 || h <= 0) return "";
            float scale = Math.min(1.0f, 140.0f / Math.max(w, h));
            int tw = Math.max(1, Math.round(w * scale));
            int th = Math.max(1, Math.round(h * scale));
            Bitmap thumb = (scale < 0.99f) ? Bitmap.createScaledBitmap(bmp, tw, th, true) : bmp;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            thumb.compress(Bitmap.CompressFormat.JPEG, 68, bos);
            if (thumb != bmp) thumb.recycle();
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    private static JSONObject saveBitmapAsAttachment(Context ctx, Bitmap bmp, String dispName) throws Exception {
        String imgId = "img_" + Long.toString(System.currentTimeMillis(), 36) + "_" + Integer.toString((int) (Math.random() * 46656), 36);
        File dst = new File(getChatAttachmentsDir(ctx), sanitizeId(imgId) + ".jpg");
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 82, bos);
        byte[] jpegBytes = bos.toByteArray();
        FileOutputStream fos = new FileOutputStream(dst);
        try { fos.write(jpegBytes); fos.flush(); } finally { try { fos.close(); } catch (Exception ignored) {} }
        JSONObject meta = new JSONObject();
        meta.put("id", imgId);
        meta.put("name", dispName);
        meta.put("mime", "image/jpeg");
        meta.put("width", bmp.getWidth());
        meta.put("height", bmp.getHeight());
        meta.put("size", jpegBytes.length);
        meta.put("thumb", encodeThumbDataUri(bmp));
        return meta;
    }

    public static JSONObject saveDataUriAsAttachment(Context ctx, String dataUri, String dispName) {
        JSONObject out = new JSONObject();
        Bitmap bmp = null;
        try {
            if (ctx == null) throw new Exception("Context 为空");
            String raw = dataUri == null ? "" : dataUri.trim();
            int comma = raw.indexOf(',');
            if (raw.startsWith("data:") && comma > 0) raw = raw.substring(comma + 1);
            if (raw.length() < 16) throw new Exception("图像数据为空");
            byte[] bytes = Base64.decode(raw, Base64.DEFAULT);
            if (bytes == null || bytes.length == 0) throw new Exception("图像解码为空");
            BitmapFactory.Options bOpts = new BitmapFactory.Options();
            bOpts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bOpts);
            int sample = 1;
            if (bOpts.outWidth > 0 && bOpts.outHeight > 0) {
                while (Math.max(bOpts.outWidth / (sample * 2), bOpts.outHeight / (sample * 2)) >= 2048) sample *= 2;
            }
            BitmapFactory.Options dOpts = new BitmapFactory.Options();
            dOpts.inSampleSize = sample;
            bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, dOpts);
            if (bmp == null) throw new Exception("无法解析图像");
            int w = bmp.getWidth(), h = bmp.getHeight();
            Bitmap target = bmp;
            if (Math.max(w, h) > 2048) {
                float sc = 2048.0f / (float) Math.max(w, h);
                target = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(w * sc)), Math.max(1, Math.round(h * sc)), true);
            }
            Bitmap flatBmp = null;
            try {
                Bitmap jpegSrc = target;
                if (target.hasAlpha()) {
                    flatBmp = Bitmap.createBitmap(target.getWidth(), target.getHeight(), Bitmap.Config.ARGB_8888);
                    Canvas cv = new Canvas(flatBmp);
                    cv.drawColor(Color.WHITE);
                    cv.drawBitmap(target, 0f, 0f, null);
                    jpegSrc = flatBmp;
                }
                String name = (dispName != null && dispName.trim().length() > 0) ? dispName.trim() : ("img-" + System.currentTimeMillis() + ".jpg");
                String imgId = "img_" + Long.toString(System.currentTimeMillis(), 36) + "_" + Integer.toString((int) (Math.random() * 46656), 36);
                File dst = new File(getChatAttachmentsDir(ctx), sanitizeId(imgId) + ".jpg");
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                jpegSrc.compress(Bitmap.CompressFormat.JPEG, 90, bos);
                byte[] jpegBytes = bos.toByteArray();
                FileOutputStream fos = new FileOutputStream(dst);
                try { fos.write(jpegBytes); fos.flush(); } finally { try { fos.close(); } catch (Exception ignored) {} }
                JSONObject meta = new JSONObject();
                meta.put("id", imgId);
                meta.put("name", name);
                meta.put("mime", "image/jpeg");
                meta.put("width", target.getWidth());
                meta.put("height", target.getHeight());
                meta.put("size", jpegBytes.length);
                meta.put("thumb", encodeThumbDataUri(target));
                out.put("ok", true);
                out.put("item", meta);
            } finally {
                if (flatBmp != null && !flatBmp.isRecycled()) { try { flatBmp.recycle(); } catch (Exception ignored) {} }
                if (target != bmp && !target.isRecycled()) { try { target.recycle(); } catch (Exception ignored) {} }
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
            } catch (Exception ignored) {}
        } finally {
            if (bmp != null && !bmp.isRecycled()) { try { bmp.recycle(); } catch (Exception ignored) {} }
        }
        return out;
    }

    public static JSONObject readImageAttachUri(Context ctx, Uri uri) {
        JSONObject out = new JSONObject();
        Bitmap decoded = null;
        try {
            ContentResolver cr = ctx.getContentResolver();
            String name = "image.jpg";
            Cursor c = null;
            try {
                c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
                if (c != null && c.moveToFirst()) {
                    String dn = c.getString(0);
                    if (dn != null && dn.trim().length() > 0) name = dn.trim();
                }
            } catch (Exception ignored) {
            } finally { if (c != null) try { c.close(); } catch (Exception ignored) {} }

            BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
            boundsOpts.inJustDecodeBounds = true;
            InputStream is1 = cr.openInputStream(uri);
            if (is1 == null) throw new Exception("无法读取所选图片");
            try { BitmapFactory.decodeStream(is1, null, boundsOpts); }
            finally { try { is1.close(); } catch (Exception ignored) {} }

            int srcW = boundsOpts.outWidth;
            int srcH = boundsOpts.outHeight;
            if (srcW <= 0 || srcH <= 0) throw new Exception("不支持的图片格式或图片已损坏");

            boolean isTallScreenshot = ((float) srcH / (float) srcW) > 2.5f;
            int sample = 1;
            if (isTallScreenshot) {
                while ((srcW / (sample * 2)) >= 1024 && (srcH / (sample * 2)) >= 1600) sample *= 2;
            } else {
                while (Math.max(srcW / (sample * 2), srcH / (sample * 2)) >= 1536) sample *= 2;
            }

            BitmapFactory.Options decOpts = new BitmapFactory.Options();
            decOpts.inSampleSize = Math.max(1, sample);
            decOpts.inPreferredConfig = Bitmap.Config.RGB_565;
            InputStream is2 = cr.openInputStream(uri);
            if (is2 == null) throw new Exception("无法读取图片像素流");
            try { decoded = BitmapFactory.decodeStream(is2, null, decOpts); }
            finally { try { is2.close(); } catch (Exception ignored) {} }
            if (decoded == null) throw new Exception("图片解码失败");

            JSONArray items = new JSONArray();
            int dw = decoded.getWidth(), dh = decoded.getHeight();
            if (isTallScreenshot) {
                int targetW = Math.min(dw, 1024);
                int targetH = Math.max(1, Math.round((float) dh * ((float) targetW / (float) dw)));
                Bitmap scaled = (targetW < dw) ? Bitmap.createScaledBitmap(decoded, targetW, targetH, true) : decoded;
                try {
                    int maxSliceH = 1600;
                    if (targetH > 2048) {
                        int slices = Math.min(3, (targetH + maxSliceH - 1) / maxSliceH);
                        int stepY = targetH / slices;
                        for (int si = 0; si < slices; si++) {
                            int y0 = si * stepY;
                            int sh = (si == slices - 1) ? (targetH - y0) : Math.min(maxSliceH, targetH - y0);
                            if (sh <= 0) break;
                            Bitmap tile = Bitmap.createBitmap(scaled, 0, y0, targetW, sh);
                            try {
                                items.put(saveBitmapAsAttachment(ctx, tile, name + " (片段" + (si + 1) + "/" + slices + ")"));
                            } finally {
                                if (tile != scaled) tile.recycle();
                            }
                        }
                    } else {
                        items.put(saveBitmapAsAttachment(ctx, scaled, name));
                    }
                } finally {
                    if (scaled != decoded) scaled.recycle();
                }
            } else {
                int maxEdge = 1536;
                Bitmap target = decoded;
                if (Math.max(dw, dh) > maxEdge) {
                    float sc = (float) maxEdge / (float) Math.max(dw, dh);
                    target = Bitmap.createScaledBitmap(decoded, Math.max(1, Math.round(dw * sc)), Math.max(1, Math.round(dh * sc)), true);
                }
                try {
                    items.put(saveBitmapAsAttachment(ctx, target, name));
                } finally {
                    if (target != decoded) target.recycle();
                }
            }
            out.put("ok", true);
            out.put("items", items);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        } finally {
            if (decoded != null && !decoded.isRecycled()) {
                try { decoded.recycle(); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static String readAttachImageBase64(Context ctx, String attachId) {
        if (ctx == null || attachId == null || attachId.trim().length() == 0) return "";
        try {
            File f = new File(getChatAttachmentsDir(ctx), sanitizeId(attachId) + ".jpg");
            if (!f.exists() || !f.isFile() || f.length() > MAX_IMAGE_SOURCE_BYTES) return "";
            FileInputStream fis = new FileInputStream(f);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try {
                byte[] buf = new byte[8192]; int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
            } finally { try { fis.close(); } catch (Exception ignored) {} }
            return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    public static void deleteAttachImage(Context ctx, String attachId) {
        if (ctx == null || attachId == null || attachId.trim().length() == 0) return;
        try {
            File f = new File(getChatAttachmentsDir(ctx), sanitizeId(attachId) + ".jpg");
            if (f.exists()) f.delete();
        } catch (Exception ignored) {}
    }

    private static String sanitizeDownloadName(String rawName, String fallbackExt) {
        String name = (rawName == null || rawName.trim().length() == 0)
                ? ("jingzhan-" + System.currentTimeMillis() + fallbackExt)
                : rawName.trim();
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        if (slash >= 0) name = name.substring(slash + 1);
        name = name.replaceAll("[\\\\/:*?\"<>|\\r\\n]+", "_").replaceAll("_+", "_");
        if (name.length() == 0 || ".".equals(name) || "..".equals(name)) {
            name = "jingzhan-" + System.currentTimeMillis() + fallbackExt;
        }
        if (name.length() > 96) {
            int dot = name.lastIndexOf('.');
            String ext = (dot > 0 && name.length() - dot <= 12) ? name.substring(dot) : "";
            name = name.substring(0, 96 - ext.length()) + ext;
        }
        return name;
    }

    private static String guessMimeByExt(String filename) {
        String lower = filename.toLowerCase(Locale.US);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".py")) return "text/x-python";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".txt") || lower.endsWith(".log") || lower.endsWith(".csv")) return "text/plain";
        return "application/octet-stream";
    }

    public static JSONObject saveBytesToDownloads(Context ctx, String filename, String mimeType, byte[] bytes) {
        JSONObject out = new JSONObject();
        try {
            if (ctx == null) throw new Exception("Context 为空");
            if (bytes == null) bytes = new byte[0];
            String safeName = sanitizeDownloadName(filename, ".bin");
            String mime = (mimeType != null && mimeType.trim().length() > 0)
                    ? mimeType.trim() : guessMimeByExt(safeName);

            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                cv.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) throw new Exception("无法在系统下载目录创建文件");
                OutputStream os = ctx.getContentResolver().openOutputStream(uri);
                if (os == null) {
                    try { ctx.getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                    throw new Exception("无法打开下载目录输出流");
                }
                try {
                    os.write(bytes);
                    os.flush();
                } catch (Exception wEx) {
                    try { ctx.getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                    throw wEx;
                } finally {
                    try { os.close(); } catch (Exception ignored) {}
                }
                out.put("ok", true);
                out.put("filename", safeName);
                out.put("path", "Download/" + safeName);
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null || (!dir.exists() && !dir.mkdirs())) throw new Exception("无法访问系统下载目录");
                File target = new File(dir, safeName);
                int seq = 1;
                int dot = safeName.lastIndexOf('.');
                String stem = dot > 0 ? safeName.substring(0, dot) : safeName;
                String ext = dot > 0 ? safeName.substring(dot) : "";
                while (target.exists() && seq < 999) {
                    target = new File(dir, stem + "(" + seq + ")" + ext);
                    seq++;
                }
                FileOutputStream fos = new FileOutputStream(target);
                try {
                    fos.write(bytes);
                    fos.flush();
                } finally {
                    try { fos.close(); } catch (Exception ignored) {}
                }
                out.put("ok", true);
                out.put("filename", target.getName());
                out.put("path", target.getAbsolutePath());
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
            } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject saveBase64ToDownloads(Context ctx, String filename, String mimeType, String base64Data) {
        try {
            String raw = base64Data == null ? "" : base64Data.trim();
            int comma = raw.indexOf(',');
            if (raw.startsWith("data:") && comma > 0) {
                String header = raw.substring(5, comma);
                if ((mimeType == null || mimeType.trim().length() == 0) && header.contains(";")) {
                    mimeType = header.substring(0, header.indexOf(';'));
                }
                raw = raw.substring(comma + 1);
            }
            byte[] decoded = Base64.decode(raw, Base64.DEFAULT);
            return saveBytesToDownloads(ctx, filename, mimeType, decoded);
        } catch (Exception e) {
            JSONObject err = new JSONObject();
            try { err.put("ok", false); err.put("error", "Base64 解码失败: " + e.getMessage()); } catch (Exception ignored) {}
            return err;
        }
    }

    public static JSONObject saveWorkspaceFileToDownloads(Context ctx, String wsId, String relPath) {
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径为空");
            String baseName = norm.contains("/") ? norm.substring(norm.lastIndexOf('/') + 1) : norm;
            JSONObject meta = findWorkspaceMeta(ctx, wsId);
            if (meta != null && "saf".equals(meta.optString("kind"))) {
                Uri treeUri = Uri.parse(meta.optString("treeUri"));
                String docId = findSafDocId(ctx.getContentResolver(), treeUri, norm, false);
                if (docId == null) throw new Exception("文件不存在: " + norm);
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                InputStream is = ctx.getContentResolver().openInputStream(docUri);
                if (is == null) throw new Exception("无法读取文件流");
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = is.read(buf)) != -1) {
                        if (bos.size() + n > 32 * 1024 * 1024) throw new Exception("单文件超过 32MB 限制");
                        bos.write(buf, 0, n);
                    }
                } finally { try { is.close(); } catch (Exception ignored) {} }
                return saveBytesToDownloads(ctx, baseName, null, bos.toByteArray());
            } else {
                File f = resolveLocalFile(ctx, wsId, norm);
                if (f == null || !f.exists() || !f.isFile()) throw new Exception("文件不存在: " + norm);
                if (f.length() > 32L * 1024L * 1024L) throw new Exception("单文件超过 32MB 限制");
                FileInputStream fis = new FileInputStream(f);
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
                } finally { try { fis.close(); } catch (Exception ignored) {} }
                return saveBytesToDownloads(ctx, baseName, null, bos.toByteArray());
            }
        } catch (Exception e) {
            JSONObject err = new JSONObject();
            try { err.put("ok", false); err.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
            return err;
        }
    }

    public static JSONObject downloadUrlToDownloads(Context ctx, String url, String suggestedFilename, String webUa) {
        return downloadUrlToDownloads(ctx, url, suggestedFilename, webUa, null);
    }

    public static JSONObject downloadUrlToDownloads(Context ctx, String url, String suggestedFilename, String webUa, String referer) {
        String effRef = (referer != null && MirrorNativeKit.isHttpOrHttpsUrl(referer)) ? referer.trim() : null;
        JSONObject first = downloadUrlToDownloadsOnce(ctx, url, suggestedFilename, webUa, effRef);
        if (first != null && !first.optBoolean("ok", false) && first.optInt("httpStatus", 0) == 403 && effRef != null) {
            return downloadUrlToDownloadsOnce(ctx, url, suggestedFilename, webUa, null);
        }
        return first;
    }

    private static JSONObject downloadUrlToDownloadsOnce(Context ctx, String url, String suggestedFilename, String webUa, String referer) {
        HttpURLConnection conn = null;
        int lastStatus = 0;
        try {
            if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) throw new Exception("仅支持 http/https 下载链接");
            String curUrl = url;
            for (int hop = 0; hop < 5; hop++) {
                conn = MirrorNativeKit.openConnection(ctx, curUrl);
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                if (webUa != null && webUa.length() > 0) conn.setRequestProperty("User-Agent", webUa);
                if (referer != null && referer.length() > 0) conn.setRequestProperty("Referer", referer);
                int code = conn.getResponseCode();
                lastStatus = code;
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) throw new Exception("重定向地址为空");
                    curUrl = new URL(new URL(curUrl), loc).toString();
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(curUrl)) throw new Exception("重定向目标协议不受支持");
                    continue;
                }
                if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                String mime = conn.getContentType();
                if (mime != null && mime.contains(";")) mime = mime.substring(0, mime.indexOf(';')).trim();
                String fname = suggestedFilename;
                if (fname == null || fname.trim().length() == 0) {
                    String path = Uri.parse(curUrl).getLastPathSegment();
                    fname = (path != null && path.length() > 0) ? path : ("jingzhan-dl-" + System.currentTimeMillis());
                }
                if (!fname.contains(".") && mime != null) {
                    String ml = mime.toLowerCase(Locale.US);
                    if (ml.contains("png")) fname += ".png";
                    else if (ml.contains("jpeg") || ml.contains("jpg")) fname += ".jpg";
                    else if (ml.contains("webp")) fname += ".webp";
                    else if (ml.contains("gif")) fname += ".gif";
                    else if (ml.contains("svg")) fname += ".svg";
                    else if (ml.contains("pdf")) fname += ".pdf";
                    else if (ml.contains("zip")) fname += ".zip";
                }
                InputStream is = conn.getInputStream();
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = is.read(buf)) != -1) {
                        if (bos.size() + n > 32 * 1024 * 1024) throw new Exception("下载文件超过 32MB 限制");
                        bos.write(buf, 0, n);
                    }
                } finally { try { is.close(); } catch (Exception ignored) {} }
                return saveBytesToDownloads(ctx, fname, mime, bos.toByteArray());
            }
            throw new Exception("重定向次数过多");
        } catch (Exception e) {
            JSONObject err = new JSONObject();
            try {
                err.put("ok", false);
                err.put("httpStatus", lastStatus);
                err.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
            } catch (Exception ignored) {}
            return err;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) {} }
        }
    }

    public static JSONObject exportMarkdownToDownloads(Context ctx, String filename, String markdownContent) {
        try {
            String rawName = (filename == null || filename.trim().length() == 0)
                    ? ("jingzhan-chat-" + System.currentTimeMillis() + ".md") : filename.trim();
            if (!rawName.toLowerCase(Locale.US).endsWith(".md")) rawName = rawName + ".md";
            byte[] bytes = (markdownContent == null ? "" : markdownContent).getBytes("UTF-8");
            return saveBytesToDownloads(ctx, rawName, "text/markdown", bytes);
        } catch (Exception e) {
            JSONObject out = new JSONObject();
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
            return out;
        }
    }

    // =========================================================================
    // 8. v4.0.43 Mobile Archive Workspaces (Isolated Per-Workspace Storage & Export/Import)
    // =========================================================================

    private static final Object ARCHIVE_LOCK = new Object();

    private static File getWsArchivesDir(Context ctx) {
        File dir = new File(ctx.getApplicationContext().getFilesDir(), "ws_archives");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    public static JSONObject renameWorkspace(Context ctx, String wsId, String newName) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                String clean = newName == null ? "" : newName.trim();
                if (clean.length() == 0) throw new Exception("工作区名称不能为空");
                if (clean.length() > 36) clean = clean.substring(0, 36);
                JSONArray arr = readIndexArr(ctx);
                JSONObject updated = null;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.optJSONObject(i);
                    if (o != null && wsId != null && wsId.equals(o.optString("id", ""))) {
                        o.put("name", clean);
                        updated = o;
                        break;
                    }
                }
                if (updated == null) throw new Exception("工作区不存在");
                saveIndexArr(ctx, arr);
                out.put("ok", true);
                out.put("workspace", updated);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    public static boolean saveWorkspaceArchiveData(Context ctx, String wsId, String jsonStr) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0 || jsonStr == null) return false;
        synchronized (ARCHIVE_LOCK) {
            try {
                File dir = getWsArchivesDir(ctx);
                String safe = sanitizeId(wsId);
                File dst = new File(dir, safe + ".json");
                File tmp = new File(dir, safe + ".json.tmp");
                writeFileBytesUtf8(tmp, jsonStr);
                if (!tmp.renameTo(dst)) {
                    writeFileBytesUtf8(dst, jsonStr);
                    tmp.delete();
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    public static String loadWorkspaceArchiveData(Context ctx, String wsId) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0) return "";
        synchronized (ARCHIVE_LOCK) {
            try {
                File f = new File(getWsArchivesDir(ctx), sanitizeId(wsId) + ".json");
                if (!f.exists() || !f.isFile()) return "";
                return readFileBytesUtf8(f);
            } catch (Exception e) {
                return "";
            }
        }
    }

    public static void deleteWorkspaceArchiveData(Context ctx, String wsId) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0) return;
        synchronized (ARCHIVE_LOCK) {
            try {
                File f = new File(getWsArchivesDir(ctx), sanitizeId(wsId) + ".json");
                if (f.exists()) f.delete();
            } catch (Exception ignored) {}
        }
    }

    public static JSONObject exportWorkspaceArchiveToDownloads(Context ctx, String filename, String archiveJson) {
        try {
            String rawName = (filename == null || filename.trim().length() == 0)
                    ? ("jingzhan-workspace-" + System.currentTimeMillis() + ".jzws.json") : filename.trim();
            if (!rawName.toLowerCase(Locale.US).endsWith(".json")) rawName = rawName + ".jzws.json";
            byte[] bytes = (archiveJson == null ? "{}" : archiveJson).getBytes("UTF-8");
            return saveBytesToDownloads(ctx, rawName, "application/json", bytes);
        } catch (Exception e) {
            JSONObject out = new JSONObject();
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
            return out;
        }
    }

    public static JSONObject readArchiveUri(Context ctx, Uri uri) {
        JSONObject out = new JSONObject();
        InputStream is = null;
        try {
            if (ctx == null || uri == null) throw new Exception("无效的文件地址");
            ContentResolver cr = ctx.getContentResolver();
            String name = "workspace-archive.jzws.json";
            Cursor c = null;
            try {
                c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
                if (c != null && c.moveToFirst()) {
                    String dn = c.getString(0);
                    if (dn != null && dn.trim().length() > 0) name = dn.trim();
                }
            } catch (Exception ignored) {
            } finally { if (c != null) try { c.close(); } catch (Exception ignored) {} }
            is = cr.openInputStream(uri);
            if (is == null) throw new Exception("无法打开所选存档文件");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            long total = 0L;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > 24L * 1024L * 1024L) throw new Exception("存档文件超过 24MB 限制");
                bos.write(buf, 0, n);
            }
            out.put("ok", true);
            out.put("name", name);
            out.put("content", new String(bos.toByteArray(), "UTF-8"));
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        } finally {
            if (is != null) try { is.close(); } catch (Exception ignored) {}
        }
        return out;
    }
}

