package com.adcc.relaypreview;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.security.SecureRandom;
import java.util.concurrent.atomic.AtomicLong;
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
import java.io.EOFException;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.ConnectException;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocketFactory;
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
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.security.MessageDigest;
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
    private static final Set<String> DELETED_WS_IDS = new HashSet<String>();
    private static final ConcurrentHashMap<String, Long> WS_ARCHIVE_GEN = new ConcurrentHashMap<String, Long>();
    private static final AtomicLong WS_ARCHIVE_GEN_SEQ = new AtomicLong(1L);

    private static final Set<String> IGNORED_DIRS = new HashSet<String>(Arrays.asList(
            ".git", "node_modules", ".gradle", "build", "dist", ".next", "__pycache__",
            ".idea", ".vscode", ".jz_snapshots", "target", ".dart_tool", ".cache"
    ));

    private static final Set<String> BINARY_EXTS = new HashSet<String>(Arrays.asList(
            ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp", ".svgz",
            ".mp4", ".webm", ".mp3", ".wav", ".ogg", ".zip", ".gz", ".tar", ".7z", ".rar",
            ".apk", ".dex", ".jar", ".class", ".so", ".dll", ".exe", ".pdf", ".ttf", ".otf", ".woff", ".woff2"
    ));

    // R-13/N-15: bounded pool; every start gets a fresh generation and the
    // handle identity is the generation token. Events are only emitted while
    // the handle is still the registered one for its streamId, so a replaced
    // task can never emit chunk/done/error into the new task's stream.
    private static final ThreadPoolExecutor STREAM_POOL = new ThreadPoolExecutor(
            4, 8, 60L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(32),
            new ThreadPoolExecutor.AbortPolicy());
    private static final ThreadPoolExecutor SHELL_POOL = new ThreadPoolExecutor(
            2, 4, 60L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(16),
            new ThreadPoolExecutor.AbortPolicy());
    private static final ThreadPoolExecutor CANCEL_EXEC = new ThreadPoolExecutor(
            1, 4, 30L, TimeUnit.SECONDS, new ArrayBlockingQueue<Runnable>(64),
            new ThreadPoolExecutor.DiscardOldestPolicy());
    static {
        CANCEL_EXEC.allowCoreThreadTimeOut(true);
    }
    private static final ConcurrentHashMap<String, StreamHandle> ACTIVE_STREAMS = new ConcurrentHashMap<String, StreamHandle>();
    private static final ConcurrentHashMap<String, ShellHandle> ACTIVE_SHELLS = new ConcurrentHashMap<String, ShellHandle>();
    private static final ConcurrentHashMap<String, FullHttpHandle> ACTIVE_FULL_HTTP = new ConcurrentHashMap<String, FullHttpHandle>();
    private static final AtomicLong STREAM_GEN_SEQ = new AtomicLong(0L);

    public interface StreamEventSink {
        void emit(String streamId, JSONObject payload);
    }

    private static final class StreamHandle {
        final long generation = STREAM_GEN_SEQ.incrementAndGet();
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final AtomicBoolean terminalEmitted = new AtomicBoolean(false);
        volatile HttpURLConnection conn;
        volatile StreamEventSink sink;
    }

    private static final class ShellHandle {
        final long generation = STREAM_GEN_SEQ.incrementAndGet();
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final AtomicBoolean terminalEmitted = new AtomicBoolean(false);
        volatile Process proc;
        volatile StreamEventSink sink;
    }

    private static final class FullHttpHandle {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection conn;
    }

    public static void cancelHttpRequestFull(String reqId) {
        if (reqId == null || reqId.length() == 0) return;
        FullHttpHandle h = ACTIVE_FULL_HTTP.remove(reqId);
        if (h != null) {
            h.cancelled.set(true);
            final HttpURLConnection c = h.conn;
            if (c != null) {
                try {
                    CANCEL_EXEC.execute(new Runnable() {
                        @Override public void run() { try { c.disconnect(); } catch (Exception ignored) {} }
                    });
                } catch (Throwable ignored) {}
            }
        }
    }

    private static void emitStreamIfCurrent(String streamId, StreamHandle handle,
                                            JSONObject payload, boolean terminal) {
        if (handle == null || handle.sink == null) return;
        if (ACTIVE_STREAMS.get(streamId) != handle) return;
        if (terminal && !handle.terminalEmitted.compareAndSet(false, true)) return;
        try { payload.put("generation", handle.generation); } catch (Exception ignored) {}
        handle.sink.emit(streamId, payload);
    }

    private static void emitShellIfCurrent(String streamId, ShellHandle handle,
                                           JSONObject payload, boolean terminal) {
        if (handle == null || handle.sink == null) return;
        if (ACTIVE_SHELLS.get(streamId) != handle) return;
        if (terminal && !handle.terminalEmitted.compareAndSet(false, true)) return;
        try { payload.put("generation", handle.generation); } catch (Exception ignored) {}
        handle.sink.emit(streamId, payload);
    }

    private static JSONObject simpleEvent(String type, int status, String msg) {
        JSONObject o = new JSONObject();
        try {
            o.put("type", type);
            o.put("status", status);
            if (msg != null && msg.length() > 0) o.put("error", msg);
        } catch (Exception ignored) {}
        return o;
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
        final StreamHandle handle = new StreamHandle();
        handle.sink = sink;
        final StreamHandle replaced;
        synchronized (ACTIVE_STREAMS) {
            replaced = ACTIVE_STREAMS.put(streamId, handle);
        }
        if (replaced != null) cancelStreamHandle(replaced, false);
        if (!MirrorNativeKit.isHttpOrHttpsUrl(url)) {
            emitStreamIfCurrent(streamId, handle, simpleEvent("error", 0, "无效的请求地址"), true);
            ACTIVE_STREAMS.remove(streamId, handle);
            return;
        }
        try {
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
                            emitStreamIfCurrent(streamId, handle, simpleEvent("cancelled", 0, "cancelled"), true);
                            return;
                        }
                        boolean allowLan = (hop == 0 && isUserConfiguredStationUrl(ctx, curUrl));
                        conn = openHttpConnectionWithPolicy(ctx, curUrl, 15000, effReadTimeout, allowLan);
                        handle.conn = conn;
                        if (handle.cancelled.get()) {
                            try { conn.disconnect(); } catch (Exception ignored) {}
                            emitStreamIfCurrent(streamId, handle, simpleEvent("cancelled", 0, "cancelled"), true);
                            return;
                        }
                        conn.setInstanceFollowRedirects(false);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(effReadTimeout);
                        conn.setRequestMethod(curMethod);
                        conn.setRequestProperty("Connection", "close");
                        boolean sameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(curUrl));
                        boolean callerSetUa = false;
                        if (parsedHeaders != null) {
                            Iterator<String> keys = parsedHeaders.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                String kl = k.toLowerCase(Locale.US);
                                if (!sameOrig && isSensitiveHeaderName(kl)) continue;
                                if ("user-agent".equals(kl)) callerSetUa = true;
                                conn.setRequestProperty(k, parsedHeaders.optString(k, ""));
                            }
                        }
                        if (!callerSetUa && webUa != null && webUa.length() > 0 && conn.getRequestProperty("User-Agent") == null) {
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
                            boolean nextSameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(nextUrl));
                            if (!nextSameOrig && (status == 307 || status == 308)) {
                                throw new SecurityException("安全拦截：禁止跨源 307/308 转发请求体");
                            }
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
                        emitStreamIfCurrent(streamId, handle, simpleEvent("cancelled", status, "cancelled"), true);
                        return;
                    }
                    String ct = conn.getHeaderField("Content-Type");
                    String ra = conn.getHeaderField("Retry-After");
                    JSONObject openEv = new JSONObject();
                    openEv.put("type", "open");
                    openEv.put("status", status);
                    openEv.put("contentType", ct == null ? "" : ct);
                    if (ra != null && ra.trim().length() > 0) openEv.put("retryAfter", ra.trim());
                    emitStreamIfCurrent(streamId, handle, openEv, false);

                    is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (is != null) {
                        BufferedInputStream bis = new BufferedInputStream(is, 4096);
                        byte[] buf = new byte[2048];
                        ByteArrayOutputStream carry = new ByteArrayOutputStream();
                        int n;
                        long streamStartAt = System.currentTimeMillis();
                        long totalStreamBytes = 0L;
                        final long MAX_STREAM_TOTAL_BYTES = 16L * 1024L * 1024L;
                        final long MAX_STREAM_DURATION_MS = 10L * 60L * 1000L;
                        long lastFlushAt = streamStartAt;
                        while (!handle.cancelled.get() && (n = bis.read(buf)) != -1) {
                            totalStreamBytes += n;
                            if (totalStreamBytes > MAX_STREAM_TOTAL_BYTES) {
                                throw new Exception("流式响应超过 16MB 安全上限，已中止");
                            }
                            if (System.currentTimeMillis() - streamStartAt > MAX_STREAM_DURATION_MS) {
                                throw new Exception("流式响应超过 10 分钟总时长上限，已中止");
                            }
                            carry.write(buf, 0, n);
                            byte[] raw = carry.toByteArray();
                            int validLen = utf8SafeBoundary(raw);
                            long now = System.currentTimeMillis();
                            if (validLen > 0 && (validLen >= 2048 || now - lastFlushAt >= 80L)) {
                                String chunkStr = new String(raw, 0, validLen, "UTF-8");
                                carry.reset();
                                if (validLen < raw.length) carry.write(raw, validLen, raw.length - validLen);
                                lastFlushAt = now;
                                JSONObject chEv = new JSONObject();
                                chEv.put("type", "chunk");
                                chEv.put("status", status);
                                chEv.put("data", chunkStr);
                                emitStreamIfCurrent(streamId, handle, chEv, false);
                            }
                        }
                        if (!handle.cancelled.get() && carry.size() > 0) {
                            JSONObject chEv = new JSONObject();
                            chEv.put("type", "chunk");
                            chEv.put("status", status);
                            chEv.put("data", new String(carry.toByteArray(), "UTF-8"));
                            emitStreamIfCurrent(streamId, handle, chEv, false);
                        }
                    }
                    if (handle.cancelled.get()) {
                        emitStreamIfCurrent(streamId, handle, simpleEvent("cancelled", status, "cancelled"), true);
                    } else {
                        JSONObject doneEv = new JSONObject();
                        doneEv.put("type", "done");
                        doneEv.put("status", status);
                        emitStreamIfCurrent(streamId, handle, doneEv, true);
                    }
                } catch (Exception e) {
                    if (handle.cancelled.get()) {
                        emitStreamIfCurrent(streamId, handle, simpleEvent("cancelled", 0, "cancelled"), true);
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
                            emitStreamIfCurrent(streamId, handle, errObj, true);
                        } catch (Exception ignored2) {
                            emitStreamIfCurrent(streamId, handle, simpleEvent("error", 0,
                                    e.getMessage() != null ? e.getMessage() : String.valueOf(e)), true);
                        }
                    }
                } finally {
                    ACTIVE_STREAMS.remove(streamId, handle);
                    if (is != null) try { is.close(); } catch (Exception ignored) {}
                    if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        });
        } catch (RejectedExecutionException rejected) {
            emitStreamIfCurrent(streamId, handle,
                    simpleEvent("error", 0, "流式任务队列已满，请稍后重试"), true);
            ACTIVE_STREAMS.remove(streamId, handle);
        }
    }

    private static void cancelStreamHandle(StreamHandle h, boolean emitTerminal) {
        if (h == null) return;
        h.cancelled.set(true);
        if (!emitTerminal) h.terminalEmitted.set(true);
        final HttpURLConnection c = h.conn;
        if (c != null) {
            try {
                CANCEL_EXEC.execute(new Runnable() {
                    @Override public void run() { try { c.disconnect(); } catch (Exception ignored) {} }
                });
            } catch (Throwable ignored) {}
        }
    }

    public static void cancelHttpStream(String streamId) {
        if (streamId == null) return;
        StreamHandle h = ACTIVE_STREAMS.remove(streamId);
        if (h != null) {
            // Explicit cancel: exactly one terminal event for this generation.
            if (h.sink != null && h.terminalEmitted.compareAndSet(false, true)) {
                JSONObject ev = simpleEvent("cancelled", 0, "cancelled");
                try { ev.put("generation", h.generation); } catch (Exception ignored) {}
                h.sink.emit(streamId, ev);
            }
            cancelStreamHandle(h, true);
        }
    }

    public static boolean hasActiveStreams() {
        return !ACTIVE_STREAMS.isEmpty() || !ACTIVE_SHELLS.isEmpty();
    }

    public static void cancelAllStreams() {
        for (String id : new ArrayList<String>(ACTIVE_STREAMS.keySet())) cancelHttpStream(id);
        for (String id : new ArrayList<String>(ACTIVE_SHELLS.keySet())) cancelShell(id);
        for (String id : new ArrayList<String>(ACTIVE_FULL_HTTP.keySet())) cancelHttpRequestFull(id);
        cancelAllPhoneControl();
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

    // =========================================================================
    // 2. Local Shell / Root Shell Streaming Runner (Auto-injects Termux PATH if present)
    // =========================================================================

    public static void runShell(final Context ctx, final String command, final String wsId,
                                final boolean useRoot, final int timeoutMs,
                                final String streamId, final StreamEventSink sink) {
        if (streamId == null || streamId.length() == 0 || sink == null) return;
        final ShellHandle handle = new ShellHandle();
        handle.sink = sink;
        final ShellHandle replaced;
        synchronized (ACTIVE_SHELLS) {
            replaced = ACTIVE_SHELLS.put(streamId, handle);
        }
        if (replaced != null) cancelShellHandle(replaced, false);
        if (command == null || command.trim().length() == 0) {
            emitShellIfCurrent(streamId, handle, simpleEvent("error", -1, "命令不能为空"), true);
            ACTIVE_SHELLS.remove(streamId, handle);
            return;
        }
        if (!MirrorNativeKit.isShellEnabled(ctx)) {
            emitShellIfCurrent(streamId, handle,
                    simpleEvent("error", -1, "安全拦截：原生 Shell 终端未在工作台设置中授权开启"), true);
            ACTIVE_SHELLS.remove(streamId, handle);
            return;
        }
        if (MirrorNativeKit.isSensitiveActionBlockedByLock(ctx)) {
            emitShellIfCurrent(streamId, handle,
                    simpleEvent("error", -1, "安全拦截：应用已锁定，拒绝执行 Shell 命令"), true);
            ACTIVE_SHELLS.remove(streamId, handle);
            return;
        }
        if (useRoot && !MirrorNativeKit.isShellRootEnabled(ctx)) {
            emitShellIfCurrent(streamId, handle,
                    simpleEvent("error", -1, "安全拦截：Shell Root (su) 权限未在工作台设置中授权开启"), true);
            ACTIVE_SHELLS.remove(streamId, handle);
            return;
        }
        try {
        SHELL_POOL.execute(new Runnable() {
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
                    String wrappedCmd;
                    if (useRoot) {
                        wrappedCmd = "export PATH=\"/system/bin:/system/xbin:/vendor/bin\"; unset LD_LIBRARY_PATH; " + command;
                    } else {
                        wrappedCmd = "if [ -d /data/data/com.termux/files/usr/bin ]; then "
                                + "export PREFIX=/data/data/com.termux/files/usr; "
                                + "export PATH=\"$PREFIX/bin:$PATH\"; "
                                + "export LD_LIBRARY_PATH=\"$PREFIX/lib:${LD_LIBRARY_PATH:-}\"; "
                                + "export TMPDIR=\"$PREFIX/tmp\"; fi; " + command;
                    }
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
                                    emitShellIfCurrent(streamId, handle, ch, false);
                                }
                            }
                            if (!handle.cancelled.get() && carry.size() > 0) {
                                JSONObject ch = new JSONObject();
                                ch.put("type", "chunk");
                                ch.put("data", new String(carry.toByteArray(), "UTF-8"));
                                emitShellIfCurrent(streamId, handle, ch, false);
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
                    emitShellIfCurrent(streamId, handle, done, true);
                } catch (Exception e) {
                    if (handle.cancelled.get()) {
                        emitShellIfCurrent(streamId, handle, simpleEvent("cancelled", -1, "cancelled"), true);
                    } else {
                        emitShellIfCurrent(streamId, handle, simpleEvent("error", -1,
                                (useRoot ? "Root Shell 执行失败（请确认已授权 su）: " : "Shell 执行失败: ")
                                        + (e.getMessage() != null ? e.getMessage() : String.valueOf(e))), true);
                    }
                } finally {
                    ACTIVE_SHELLS.remove(streamId, handle);
                    destroyProcess(proc);
                }
            }
        });
        } catch (RejectedExecutionException rejected) {
            emitShellIfCurrent(streamId, handle,
                    simpleEvent("error", -1, "Shell 任务队列已满，请稍后重试"), true);
            ACTIVE_SHELLS.remove(streamId, handle);
        }
    }

    private static void cancelShellHandle(ShellHandle h, boolean emitTerminal) {
        if (h == null) return;
        h.cancelled.set(true);
        if (!emitTerminal) h.terminalEmitted.set(true);
        destroyProcess(h.proc);
    }

    public static void cancelShell(String streamId) {
        if (streamId == null) return;
        ShellHandle h = ACTIVE_SHELLS.remove(streamId);
        if (h != null) {
            if (h.sink != null && h.terminalEmitted.compareAndSet(false, true)) {
                JSONObject ev = simpleEvent("cancelled", -1, "cancelled");
                try { ev.put("generation", h.generation); } catch (Exception ignored) {}
                h.sink.emit(streamId, ev);
            }
            cancelShellHandle(h, true);
        }
    }

    private static void destroyProcess(Process p) {
        if (p == null) return;
        try { if (Build.VERSION.SDK_INT >= 26) p.destroyForcibly(); else p.destroy(); } catch (Exception ignored) {}
    }

    // =========================================================================
    // 3. Built-in Web Search, Webpage Reader & Image Search (Zero-Key + Optional Tavily)
    // =========================================================================

    private static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

    private static boolean isDisallowedIpv4Bytes(int a, int b, int c, int d) {
        if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return true;
        if (a == 0 || a == 10 || a == 127) return true;
        if (a == 100 && b >= 64 && b <= 127) return true;
        if (a == 169 && b == 254) return true;
        if (a == 172 && b >= 16 && b <= 31) return true;
        if (a == 192 && b == 0 && c == 0) return true;
        if (a == 192 && b == 0 && c == 2) return true;
        if (a == 192 && b == 88 && c == 99) return true;
        if (a == 192 && b == 168) return true;
        if (a == 198 && (b == 18 || b == 19)) return true;
        if (a == 198 && b == 51 && c == 100) return true;
        if (a == 203 && b == 0 && c == 113) return true;
        if (a >= 224) return true;
        return false;
    }

    private static boolean isDisallowedIpAddress(InetAddress addr) {
        if (addr == null) return true;
        if (addr.isAnyLocalAddress() || addr.isLoopbackAddress() || addr.isLinkLocalAddress()
                || addr.isSiteLocalAddress() || addr.isMulticastAddress()) return true;
        byte[] raw = addr.getAddress();
        if (raw == null) return true;
        if (raw.length == 4) return isDisallowedIpv4Bytes(raw[0] & 0xFF, raw[1] & 0xFF, raw[2] & 0xFF, raw[3] & 0xFF);
        if (raw.length == 16) {
            int b0 = raw[0] & 0xFF, b1 = raw[1] & 0xFF, b2 = raw[2] & 0xFF, b3 = raw[3] & 0xFF;
            if ((b0 & 0xFE) == 0xFC) return true;
            if (b0 == 0xFE && (b1 & 0xC0) == 0x80) return true;
            if (b0 == 0xFE && (b1 & 0xC0) == 0xC0) return true;
            if (b0 == 0xFF) return true;
            if (b0 == 0x01 && b1 == 0x00 && b2 == 0x00 && b3 == 0x00) return true;
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) return true;
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) return true;
            if (b0 == 0x20 && b1 == 0x02) return isDisallowedIpv4Bytes(raw[2] & 0xFF, raw[3] & 0xFF, raw[4] & 0xFF, raw[5] & 0xFF);
            if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B) {
                if ((raw[4] & 0xFF) == 0 && (raw[5] & 0xFF) == 1) return true;
                return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
            }
            boolean first10Zero = true;
            for (int i = 0; i < 10; i++) { if (raw[i] != 0) { first10Zero = false; break; } }
            if (first10Zero) {
                int b10 = raw[10] & 0xFF, b11 = raw[11] & 0xFF;
                if ((b10 == 0xFF && b11 == 0xFF) || (b10 == 0x00 && b11 == 0x00)) {
                    if (b10 == 0x00 && b11 == 0x00) return true;
                    return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
                }
            }
            boolean first8Zero = true;
            for (int i = 0; i < 8; i++) { if (raw[i] != 0) { first8Zero = false; break; } }
            if (first8Zero && (raw[8] & 0xFF) == 0 && (raw[9] & 0xFF) == 0 && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                return isDisallowedIpv4Bytes(raw[12] & 0xFF, raw[13] & 0xFF, raw[14] & 0xFF, raw[15] & 0xFF);
            }
            return false;
        }
        return true;
    }

    public static boolean isDisallowedHostLiteral(String rawHost) {
        if (rawHost == null) return true;
        String h = rawHost.trim().toLowerCase(Locale.US);
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() == 0) return true;
        for (int i = 0; i < h.length(); i++) {
            char ch = h.charAt(i);
            if (ch <= 0x20 || ch == '/' || ch == '\\' || ch == '@' || ch == '%' || ch == '?' || ch == '#') return true;
        }
        if ("localhost".equals(h) || "localhost.localdomain".equals(h)
                || "ip6-localhost".equals(h) || "ip6-loopback".equals(h)
                || "metadata".equals(h) || "metadata.google.internal".equals(h) || "instance-data".equals(h)
                || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".localdomain")
                || h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".arpa")) return true;
        if (h.contains(":")) {
            // IPv6 literal: parse without DNS and apply the same private/
            // loopback/link-local rules (previously ::1 slipped through).
            try {
                InetAddress addr = InetAddress.getByName(h);
                if (addr.getAddress() != null && addr.getAddress().length == 16) {
                    return isDisallowedIpAddress(addr);
                }
                return true;
            } catch (Exception e) {
                return true;
            }
        }
        if (!h.contains(":")) {
            String[] parts = h.split("\\.", -1);
            boolean allNumeric = parts.length >= 1 && parts.length <= 4;
            for (int i = 0; allNumeric && i < parts.length; i++) {
                String p = parts[i];
                if (p.length() == 0) { allNumeric = false; break; }
                if (!p.matches("^(?:0x[0-9a-f]+|0[0-7]+|[0-9]+)$")) allNumeric = false;
            }
            if (allNumeric) {
                if (parts.length != 4) return true;
                int[] oct = new int[4];
                for (int i = 0; i < 4; i++) {
                    String p = parts[i];
                    if (p.startsWith("0x") || (p.length() > 1 && p.startsWith("0"))) return true;
                    try { oct[i] = Integer.parseInt(p, 10); } catch (Exception e) { return true; }
                    if (oct[i] < 0 || oct[i] > 255) return true;
                }
                return isDisallowedIpv4Bytes(oct[0], oct[1], oct[2], oct[3]);
            }
        }
        return false;
    }

    private static boolean hasEffectiveProxy(Context ctx, URL u) {
        try {
            Proxy explicit = MirrorNativeKit.resolveProxyForUrl(ctx, u.toString());
            if (explicit != null && explicit.type() != Proxy.Type.DIRECT) return true;
            boolean explicitDirect = (explicit != null && explicit.type() == Proxy.Type.DIRECT);
            if (!explicitDirect) {
                ProxySelector ps = ProxySelector.getDefault();
                if (ps != null) {
                    List<Proxy> proxies = ps.select(u.toURI());
                    if (proxies != null) {
                        for (Proxy p : proxies) { if (p != null && p.type() != Proxy.Type.DIRECT) return true; }
                    }
                }
                String hp = System.getProperty("https.proxyHost");
                String htp = System.getProperty("http.proxyHost");
                String sp = System.getProperty("socksProxyHost");
                if ((hp != null && hp.trim().length() > 0)
                        || (htp != null && htp.trim().length() > 0)
                        || (sp != null && sp.trim().length() > 0)) {
                    return true;
                }
            }
            if (ctx != null) {
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager)
                        ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    if (!explicitDirect && Build.VERSION.SDK_INT >= 23) {
                        android.net.ProxyInfo defProxy = cm.getDefaultProxy();
                        if (defProxy != null && defProxy.getHost() != null && defProxy.getHost().trim().length() > 0 && defProxy.getPort() > 0) {
                            return true;
                        }
                    }
                    // [PERMANENT CONTRACT — DO NOT REMOVE AS AN SSRF "FIX"]
                    // Android proxy apps (Clash/Mihomo/V2Ray/Sing-box/Shadowrocket) route via
                    // VpnService (TRANSPORT_VPN) without setting a system HTTP proxy. Their
                    // Fake-IP / TUN DNS (e.g. 198.18/15, 172.18/19.x.x, 10.x.x.x, fc00::/7)
                    // and domain-based sniffing rules break connectivity tests if we run local
                    // private-IP DNS blocks or force raw IP pinning. Literal-IP SSRF checks
                    // (isDisallowedHostLiteral) still block direct private/loopback URLs for
                    // non-station requests. Enforced by scripts/impeccable-ui-audit.py.
                    if (!explicitDirect && Build.VERSION.SDK_INT >= 23) {
                        android.net.Network activeNet = cm.getActiveNetwork();
                        if (activeNet != null) {
                            android.net.NetworkCapabilities caps = cm.getNetworkCapabilities(activeNet);
                            if (caps != null && caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) {
                                return true;
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    private static boolean isFakeIpAddress(InetAddress addr) {
        if (addr == null) return false;
        byte[] raw = addr.getAddress();
        if (raw == null) return false;
        if (raw.length == 4) {
            return (raw[0] & 0xFF) == 198 && ((raw[1] & 0xFF) == 18 || (raw[1] & 0xFF) == 19);
        }
        if (raw.length == 16) {
            int b0 = raw[0] & 0xFF, b1 = raw[1] & 0xFF, b2 = raw[2] & 0xFF;
            if (b0 == 0xFC && b1 == 0x00 && (b2 & 0xC0) == 0x00) return true;
            boolean z10 = true;
            for (int i = 0; i < 10; i++) { if (raw[i] != 0) { z10 = false; break; } }
            if (z10 && (raw[10] & 0xFF) == 0xFF && (raw[11] & 0xFF) == 0xFF) {
                return (raw[12] & 0xFF) == 198 && ((raw[13] & 0xFF) == 18 || (raw[13] & 0xFF) == 19);
            }
        }
        return false;
    }

    private static final class ValidatingSSLSocketFactory extends SSLSocketFactory {
        private final SSLSocketFactory delegate;
        private final InetAddress pinnedIp;
        private final String expectedHost;
        private final int connectTimeoutMs;
        ValidatingSSLSocketFactory(SSLSocketFactory delegate, InetAddress pinnedIp, String expectedHost, int connectTimeoutMs) {
            this.delegate = delegate; this.pinnedIp = pinnedIp; this.expectedHost = expectedHost; this.connectTimeoutMs = connectTimeoutMs;
        }
        private void verifyConnectedSocket(Socket s) throws IOException {
            if (s == null || (!isFakeIpAddress(s.getInetAddress()) && isDisallowedIpAddress(s.getInetAddress()))) {
                if (s != null) try { s.close(); } catch (Exception ignored) {}
                throw new IOException("安全拦截：检测到目标地址解析到本机/私网/保留 IP（防 DNS 重绑定）");
            }
        }
        @Override public String[] getDefaultCipherSuites() { return delegate.getDefaultCipherSuites(); }
        @Override public String[] getSupportedCipherSuites() { return delegate.getSupportedCipherSuites(); }
        @Override public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
            verifyConnectedSocket(s);
            return delegate.createSocket(s, expectedHost != null && expectedHost.length() > 0 ? expectedHost : host, port, autoClose);
        }
        @Override public Socket createSocket(String host, int port) throws IOException {
            Socket raw = new Socket(); raw.connect(new InetSocketAddress(pinnedIp, port), connectTimeoutMs); verifyConnectedSocket(raw);
            return delegate.createSocket(raw, expectedHost != null && expectedHost.length() > 0 ? expectedHost : host, port, true);
        }
        @Override public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            Socket raw = new Socket(); raw.bind(new InetSocketAddress(localHost, localPort)); raw.connect(new InetSocketAddress(pinnedIp, port), connectTimeoutMs); verifyConnectedSocket(raw);
            return delegate.createSocket(raw, expectedHost != null && expectedHost.length() > 0 ? expectedHost : host, port, true);
        }
        @Override public Socket createSocket(InetAddress host, int port) throws IOException {
            if (isDisallowedIpAddress(host)) throw new IOException("安全拦截：禁止连接私网或本机地址");
            Socket raw = new Socket(); raw.connect(new InetSocketAddress(pinnedIp, port), connectTimeoutMs); verifyConnectedSocket(raw);
            return delegate.createSocket(raw, expectedHost != null && expectedHost.length() > 0 ? expectedHost : host.getHostAddress(), port, true);
        }
        @Override public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            if (isDisallowedIpAddress(address)) throw new IOException("安全拦截：禁止连接私网或本机地址");
            Socket raw = new Socket(); raw.bind(new InetSocketAddress(localAddress, localPort)); raw.connect(new InetSocketAddress(pinnedIp, port), connectTimeoutMs); verifyConnectedSocket(raw);
            return delegate.createSocket(raw, expectedHost != null && expectedHost.length() > 0 ? expectedHost : address.getHostAddress(), port, true);
        }
    }

    public static InetAddress validatePublicUrl(Context ctx, String rawUrl) throws Exception {
        if (!MirrorNativeKit.isHttpOrHttpsUrl(rawUrl)) throw new SecurityException("仅允许访问 http:// 或 https:// 公网地址");
        URL u = new URL(rawUrl.trim());
        String scheme = u.getProtocol() == null ? "" : u.getProtocol().toLowerCase(Locale.US);
        if (!"http".equals(scheme) && !"https".equals(scheme)) throw new SecurityException("不支持的协议：" + scheme);
        if (u.getUserInfo() != null && u.getUserInfo().length() > 0) throw new SecurityException("安全拦截：URL 禁止包含凭据片段");
        int port = u.getPort();
        if (port != -1 && (port < 1 || port > 65535)) throw new SecurityException("无效端口：" + port);
        String rawHost = u.getHost();
        if (isDisallowedHostLiteral(rawHost)) throw new SecurityException("安全拦截：禁止访问本机、私网或保留地址 (" + rawHost + ")");
        String cleanHost = rawHost.trim();
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        boolean usesProxy = hasEffectiveProxy(ctx, u);
        // v4.0.66: with a proxy the target resolves remotely; local DNS may
        // return fake-ip (198.18/15) or hijacked answers that say nothing
        // about the real target. Skip the local resolution check entirely
        // (literal-host check above still applies).
        if (usesProxy) return null;
        try {
            InetAddress[] resolved = InetAddress.getAllByName(cleanHost);
            if (resolved == null || resolved.length == 0) throw new UnknownHostException("域名解析为空: " + cleanHost);
            boolean sawFakeIp = false;
            for (InetAddress ip : resolved) {
                if (isFakeIpAddress(ip)) { sawFakeIp = true; continue; }
                if (isDisallowedIpAddress(ip)) throw new SecurityException("安全拦截：目标域名解析到本机/私网/保留地址 (" + cleanHost + ")");
            }
            return sawFakeIp ? null : resolved[0];
        } catch (SecurityException se) {
            throw se;
        } catch (UnknownHostException uhe) {
            throw uhe;
        }
    }

    private static boolean isSensitiveHeaderName(String kl) {
        if (kl == null) return false;
        return "authorization".equals(kl) || "proxy-authorization".equals(kl)
                || "cookie".equals(kl) || "x-api-key".equals(kl) || "x-goog-api-key".equals(kl)
                || "api-key".equals(kl) || "new-api-user".equals(kl) || "veloera-user".equals(kl)
                || "x-auth-session".equals(kl) || "x-csrf-token".equals(kl) || "private-token".equals(kl)
                || "x-auth-token".equals(kl) || "x-api-token".equals(kl)
                || kl.contains("authorization") || kl.contains("token");
    }

    public static boolean isUserConfiguredStationUrl(Context ctx, String rawUrl) {
        if (ctx == null || rawUrl == null) return false;
        try {
            String targetOrig = MirrorNativeKit.originOfUrl(rawUrl);
            if (targetOrig == null || targetOrig.length() == 0) return false;
            String metaJson = MirrorNativeKit.getBgStationsMetaJson(ctx);
            if (metaJson != null && metaJson.length() > 2) {
                try {
                    JSONArray arr = new JSONArray(metaJson);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject st = arr.optJSONObject(i);
                        if (st == null) continue;
                        String u1 = st.optString("url", "");
                        if (u1.length() > 0 && targetOrig.equals(MirrorNativeKit.originOfUrl(u1))) return true;
                        String u2 = st.optString("apiBase", "");
                        if (u2.length() > 0 && targetOrig.equals(MirrorNativeKit.originOfUrl(u2))) return true;
                    }
                } catch (Exception ignoredMeta) {}
            }
            String pmap = MirrorNativeKit.getProxyMapJson(ctx);
            if (pmap != null && pmap.length() > 2) {
                try {
                    JSONObject obj = new JSONObject(pmap);
                    Iterator<String> it = obj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (k == null || "_default_".equals(k)) continue;
                        if (targetOrig.equals(k) || targetOrig.equals(MirrorNativeKit.originOfUrl(k))) return true;
                    }
                } catch (Exception ignoredPmap) {}
            }
        } catch (Exception ignored) {}
        return false;
    }

    public static HttpURLConnection openPublicHttpConnection(Context ctx, String rawUrl, int connectTimeoutMs, int readTimeoutMs) throws Exception {
        return openHttpConnectionWithPolicy(ctx, rawUrl, connectTimeoutMs, readTimeoutMs, false);
    }

    public static HttpURLConnection openHttpConnectionWithPolicy(Context ctx, String rawUrl, int connectTimeoutMs, int readTimeoutMs, boolean allowPrivateHost) throws Exception {
        if (!MirrorNativeKit.isHttpOrHttpsUrl(rawUrl)) throw new SecurityException("仅允许访问 http:// 或 https:// 地址");
        URL u = new URL(rawUrl.trim());
        String scheme = u.getProtocol() == null ? "" : u.getProtocol().toLowerCase(Locale.US);
        if (!"http".equals(scheme) && !"https".equals(scheme)) throw new SecurityException("不支持的协议：" + scheme);
        if (u.getUserInfo() != null && u.getUserInfo().length() > 0) throw new SecurityException("安全拦截：URL 禁止包含凭据片段");
        int port = u.getPort();
        if (port != -1 && (port < 1 || port > 65535)) throw new SecurityException("无效端口：" + port);
        String rawHost = u.getHost();
        if (!allowPrivateHost && isDisallowedHostLiteral(rawHost)) {
            throw new SecurityException("安全拦截：禁止访问本机、私网或保留地址 (" + rawHost + ")");
        }
        String cleanHost = rawHost.trim();
        if (cleanHost.startsWith("[") && cleanHost.endsWith("]")) cleanHost = cleanHost.substring(1, cleanHost.length() - 1);
        boolean usesProxy = hasEffectiveProxy(ctx, u);
        InetAddress pinnedIp = null;
        if (!usesProxy && !allowPrivateHost) {
            try {
                InetAddress[] resolved = InetAddress.getAllByName(cleanHost);
                if (resolved == null || resolved.length == 0) throw new UnknownHostException("域名解析为空: " + cleanHost);
                boolean sawFakeIp = false;
                for (InetAddress ip : resolved) {
                    if (isFakeIpAddress(ip)) { sawFakeIp = true; continue; }
                    if (isDisallowedIpAddress(ip)) throw new SecurityException("安全拦截：目标域名解析到本机/私网/保留地址 (" + cleanHost + ")");
                }
                pinnedIp = sawFakeIp ? null : resolved[0];
            } catch (SecurityException se) { throw se; }
            catch (UnknownHostException uhe) { throw uhe; }
        }

        HttpURLConnection conn;
        if (!usesProxy && pinnedIp != null && "http".equals(scheme)) {
            String ipLit = pinnedIp.getHostAddress();
            int pct = ipLit.indexOf('%'); if (pct > 0) ipLit = ipLit.substring(0, pct);
            if (ipLit.contains(":")) ipLit = "[" + ipLit + "]";
            int effPort = (port == -1) ? 80 : port;
            String filePart = (u.getFile() == null || u.getFile().length() == 0) ? "/" : u.getFile();
            URL pinnedUrl = new URL("http", ipLit, effPort, filePart);
            conn = (HttpURLConnection) pinnedUrl.openConnection(Proxy.NO_PROXY);
            String hostHdr = (port == -1 || port == 80) ? rawHost : (rawHost + ":" + port);
            conn.setRequestProperty("Host", hostHdr);
        } else {
            conn = MirrorNativeKit.openConnection(ctx, rawUrl.trim());
            if (!usesProxy && pinnedIp != null && conn instanceof HttpsURLConnection) {
                HttpsURLConnection hc = (HttpsURLConnection) conn;
                SSLSocketFactory baseSf = hc.getSSLSocketFactory();
                if (baseSf == null) baseSf = HttpsURLConnection.getDefaultSSLSocketFactory();
                hc.setSSLSocketFactory(new ValidatingSSLSocketFactory(baseSf, pinnedIp, cleanHost, connectTimeoutMs));
            }
        }
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(connectTimeoutMs);
        conn.setReadTimeout(readTimeoutMs);
        return conn;
    }

    private static String httpGetText(Context ctx, String startUrl, String ua, String acceptLang, int readTimeoutMs) throws Exception {
        String curUrl = startUrl;
        HttpURLConnection conn = null;
        try {
            int effRead = readTimeoutMs > 0 ? readTimeoutMs : 16000;
            for (int hop = 0; hop < 5; hop++) {
                conn = openPublicHttpConnection(ctx, curUrl, 12000, effRead);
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
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(next)) throw new SecurityException("非法重定向协议");
                    curUrl = next;
                    continue;
                }
                if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                String respCt = conn.getContentType();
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
                byte[] rawBytes = bos.toByteArray();
                String cs = detectHtmlCharset(respCt, rawBytes);
                try {
                    return new String(rawBytes, cs);
                } catch (Exception ignoredCs) {
                    return new String(rawBytes, "UTF-8");
                }
            }
            throw new Exception("重定向次数过多");
        } finally { if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {} }
    }

    private static String decodeHtmlEntities(String s) {
        if (s == null || s.length() == 0) return "";
        String r = s.replace("&quot;", "\"").replace("&#34;", "\"")
                .replace("&apos;", "'").replace("&#39;", "'")
                .replace("&lt;", "<").replace("&gt;", ">")
                .replace("&nbsp;", " ").replace("&ensp;", " ").replace("&emsp;", " ")
                .replace("&thinsp;", " ").replace("&middot;", "·").replace("&bull;", "•")
                .replace("&mdash;", "—").replace("&ndash;", "–").replace("&hellip;", "…")
                .replace("&lsquo;", "‘").replace("&rsquo;", "’")
                .replace("&ldquo;", "“").replace("&rdquo;", "”")
                .replace("&amp;", "&");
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

    private static String stripHtmlBlockLinear(String input, String tagName) {
        if (input == null || input.length() == 0) return "";
        String low = input.toLowerCase(Locale.US);
        String openPat = "<" + tagName;
        String closePat = "</" + tagName;
        StringBuilder sb = new StringBuilder(input.length());
        int pos = 0, len = input.length();
        while (pos < len) {
            int start = low.indexOf(openPat, pos);
            if (start < 0) {
                sb.append(input, pos, len);
                break;
            }
            int afterName = start + openPat.length();
            if (afterName < len) {
                char nc = low.charAt(afterName);
                if (nc != '>' && nc != ' ' && nc != '\t' && nc != '\n' && nc != '\r' && nc != '/') {
                    sb.append(input, pos, afterName);
                    pos = afterName;
                    continue;
                }
            }
            sb.append(input, pos, start);
            sb.append(' ');
            int closeIdx = low.indexOf(closePat, afterName);
            if (closeIdx < 0) break;
            int closeEnd = low.indexOf('>', closeIdx + closePat.length());
            if (closeEnd < 0) break;
            pos = closeEnd + 1;
        }
        return sb.toString();
    }

    private static String detectHtmlCharset(String contentType, byte[] rawBytes) {
        if (contentType != null) {
            Matcher cm = Pattern.compile("(?i)charset\\s*=\\s*[\"']?([A-Za-z0-9_\\-]+)").matcher(contentType);
            if (cm.find()) {
                String cs = normalizeCharsetName(cm.group(1));
                if (cs.length() > 0) return cs;
            }
        }
        if (rawBytes != null && rawBytes.length > 0) {
            try {
                int headLen = Math.min(rawBytes.length, 4096);
                String head = new String(rawBytes, 0, headLen, "ISO-8859-1");
                Matcher m1 = Pattern.compile("(?i)<meta[^>]+charset\\s*=\\s*[\"']?([A-Za-z0-9_\\-]+)").matcher(head);
                if (m1.find()) {
                    String cs = normalizeCharsetName(m1.group(1));
                    if (cs.length() > 0) return cs;
                }
            } catch (Exception ignored) {}
        }
        return "UTF-8";
    }

    private static String normalizeCharsetName(String raw) {
        if (raw == null) return "";
        String c = raw.trim().toUpperCase(Locale.US);
        if ("GB2312".equals(c) || "GBK".equals(c) || "GB_2312-80".equals(c)) return "GB18030";
        if ("UTF8".equals(c)) return "UTF-8";
        try {
            if (java.nio.charset.Charset.isSupported(c)) return c;
        } catch (Exception ignored) {}
        return "";
    }

    private static String stripTagsClean(String html) {
        return stripTagsClean(html, false);
    }

    private static String stripTagsClean(String html, boolean stripChromeBlocks) {
        if (html == null || html.length() == 0) return "";
        String s = html.length() > MAX_WEB_PAGE_BYTES ? html.substring(0, MAX_WEB_PAGE_BYTES) : html;
        s = stripHtmlBlockLinear(s, "script");
        s = stripHtmlBlockLinear(s, "style");
        s = stripHtmlBlockLinear(s, "noscript");
        s = stripHtmlBlockLinear(s, "svg");
        if (stripChromeBlocks) {
            s = stripHtmlBlockLinear(s, "nav");
            s = stripHtmlBlockLinear(s, "header");
            s = stripHtmlBlockLinear(s, "footer");
            s = stripHtmlBlockLinear(s, "aside");
            s = stripHtmlBlockLinear(s, "form");
        }
        s = s.replaceAll("(?is)<(br|p|div|li|tr|h[1-6])[^>]{0,256}>", "\n")
                .replaceAll("(?is)<[^>]{1,1024}>", " ");
        s = decodeHtmlEntities(s);
        s = s.replaceAll("[ \\t\\x0B\\f\\r]+", " ").replaceAll("\\n\\s*\\n+", "\n").trim();
        return s;
    }

    private static String extractMainHtmlFragment(String html) {
        if (html == null || html.length() == 0) return "";
        String low = html.toLowerCase(Locale.US);
        for (String tag : new String[]{"article", "main"}) {
            int start = low.indexOf("<" + tag);
            if (start >= 0) {
                int gt = low.indexOf('>', start);
                int end = low.lastIndexOf("</" + tag + ">");
                if (gt > start && end > gt) {
                    String inner = html.substring(gt + 1, end);
                    String text = stripTagsClean(inner, true);
                    if (text.length() >= 200) return text;
                }
            }
        }
        return stripTagsClean(html, true);
    }

    public static String unwrapBingRedirect(String rawHref) {
        if (rawHref == null) return "";
        String h = decodeHtmlEntities(rawHref).trim();
        if (h.contains("bing.com/ck/a") && (h.contains("?u=") || h.contains("&u="))) {
            try {
                int idx = h.indexOf("&u=");
                if (idx < 0) idx = h.indexOf("?u=");
                int valStart = idx + 3;
                int end = h.indexOf('&', valStart);
                String uParam = (end > valStart ? h.substring(valStart, end) : h.substring(valStart));
                uParam = URLDecoder.decode(uParam, "UTF-8").trim();
                if (MirrorNativeKit.isHttpOrHttpsUrl(uParam)) return uParam;
                if (uParam.startsWith("a1")) {
                    String b64 = uParam.substring(2).replace('-', '+').replace('_', '/');
                    while (b64.length() % 4 != 0) b64 += "=";
                    String decoded = new String(Base64.decode(b64, Base64.DEFAULT), "UTF-8").trim();
                    if (MirrorNativeKit.isHttpOrHttpsUrl(decoded)) return decoded;
                }
            } catch (Exception ignored) {}
            return "";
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

    /* v4.1.4: 全链路防反爬投毒与精准检索架构
       1) 内置免费零密钥 Open-Meteo 实时天气直连（精准匹配省/市/县，解决国内天气站 JS 渲染读不到温度）
       2) 硬核实体门控（严禁纯日期/年份如 2026/12月/今天 单独命中放行 Bing 缓存投毒页如 amazon.cn）
       3) 整页反爬投毒检测（若某引擎返回的有机结果命中核心实体率 <25%，判定整页为反爬随机缓存并整批丢弃）
       4) 360 搜索 + DuckDuckGo + Bing（严检）+ 真实 Chromium WebView 兜底（由 MainActivity 协同） */
    private static final Set<String> CN_SEARCH_STOP = new HashSet<String>(Arrays.asList(
            "帮我", "请问", "一下", "什么", "怎么", "如何", "为什么", "多少", "哪里", "哪些",
            "有没有", "可以", "能否", "查询", "搜索", "查找", "告诉", "介绍", "看看", "帮忙",
            "一个", "这个", "那个", "一下吧", "怎么样", "是不是", "现在", "今天", "今日",
            "明天", "明日", "昨天", "昨日", "最新", "实时", "当前", "目前", "近期", "最近"
    ));

    private static final Set<String> EN_SEARCH_STOP = new HashSet<String>(Arrays.asList(
            "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
            "are", "was", "were", "can", "about", "today", "now", "latest", "recent", "current"
    ));

    private static final Set<String> GENERIC_TOPIC_TOKENS = new HashSet<String>(Arrays.asList(
            "天气", "预报", "气温", "温度", "下雨", "降雨", "新闻", "资讯", "消息", "价格",
            "报价", "行情", "教程", "指南", "攻略", "下载", "官网", "地址", "介绍", "评测",
            "中国气象网", "中央气象台", "中国天气网", "气象局", "气象台", "气象网", "天气网",
            "weather", "forecast", "news", "price", "guide", "tutorial", "download"
    ));

    private static final class QueryProfile {
        final List<String> allTokens = new ArrayList<String>();
        final List<String> coreEntities = new ArrayList<String>();
        final List<String> specificEntities = new ArrayList<String>();
        final String siteConstraint;
        QueryProfile(String siteConstraint) {
            this.siteConstraint = siteConstraint == null ? "" : siteConstraint;
        }
    }

    private static final class ScoredSearchItem {
        final JSONObject item;
        final double score;
        final int coreHits;
        final int specificHits;
        final int origIdx;
        ScoredSearchItem(JSONObject item, double score, int coreHits, int specificHits, int origIdx) {
            this.item = item; this.score = score; this.coreHits = coreHits; this.specificHits = specificHits; this.origIdx = origIdx;
        }
    }

    public static boolean isInternationalOrTechQuery(String q, String langHint) {
        if ("en".equalsIgnoreCase(langHint)) return true;
        if ("zh".equalsIgnoreCase(langHint)) return false;
        if (q == null) return false;
        String s = q.trim();
        String low = s.toLowerCase(Locale.US);
        if (low.contains("github.com") || low.contains("npmjs.com") || low.contains("pypi.org")
                || low.contains("stackoverflow.com") || low.contains("arxiv.org")
                || low.contains("site:") || low.contains("http://") || low.contains("https://")) {
            return true;
        }
        int asciiLetters = 0, cjkChars = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) asciiLetters++;
            else if (c >= 0x4E00 && c <= 0x9FFF) cjkChars++;
        }
        return asciiLetters >= 4 && (cjkChars == 0 || asciiLetters >= cjkChars * 2);
    }

    private static boolean isEncyclopedicQuery(String q) {
        if (q == null) return false;
        String low = q.trim().toLowerCase(Locale.US);
        if (low.length() == 0 || low.length() > 48) return false;
        if (low.contains("site:") || low.contains("http://") || low.contains("https://")
                || low.contains("github") || low.contains("error") || low.contains("exception")
                || low.contains("bug") || low.contains("issue") || low.contains("npm")
                || low.contains("pip") || low.contains("docker") || low.contains("apk")) {
            return false;
        }
        if (Pattern.compile("(?:202[0-9]|今天|今日|明天|昨天|最新|实时|天气|气温|温度|预报|股价|汇率|价格|报价|发布|更新|报错|教程|下载|怎么修|v\\d+\\.\\d+)").matcher(low).find()) {
            return false;
        }
        return true;
    }

    private static boolean isPureTemporalToken(String tok) {
        if (tok == null || tok.length() == 0) return true;
        if (tok.matches("^(?:19|20)\\d{2}$")) return true;
        if (tok.matches("^\\d{1,2}[月日号时分]?$")) return true;
        if (tok.matches("^\\d{4}[-/.]\\d{1,2}(?:[-/.]\\d{1,2})?$")) return true;
        return false;
    }

    private static String extractSiteConstraint(String q) {
        if (q == null) return "";
        Matcher m = Pattern.compile("(?i)\\bsite:([^\\s]+)").matcher(q);
        return m.find() ? m.group(1).toLowerCase(Locale.US) : "";
    }

    private static QueryProfile buildQueryProfile(String query) {
        String siteC = extractSiteConstraint(query);
        QueryProfile prof = new QueryProfile(siteC);
        if (query == null) return prof;
        // 先剔除日期与时间短语，避免 “2026年12月17日” 成为主要匹配词放行带日期的随机缓存页
        String qNoSite = query.toLowerCase(Locale.US).replaceAll("(?i)\\bsite:[^\\s]+", " ");
        String qNoDate = qNoSite
                .replaceAll("(?:19|20)\\d{2}\\s*[年/-]\\s*\\d{1,2}\\s*[月/-]\\s*\\d{1,2}\\s*[日号]?", " ")
                .replaceAll("(?:19|20)\\d{2}\\s*年", " ")
                .replaceAll("\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]?", " ")
                .replaceAll("\\d{1,2}\\s*[月日号]", " ");

        Set<String> seenAll = new HashSet<String>();
        Set<String> seenCore = new HashSet<String>();
        Set<String> seenSpec = new HashSet<String>();

        Matcher m = Pattern.compile("[a-z0-9][a-z0-9._+#-]{1,}").matcher(qNoDate);
        while (m.find() && prof.allTokens.size() < 16) {
            String w = m.group().replaceAll("^[._+-]+|[._+-]+$", "");
            if (w.length() < 2 || EN_SEARCH_STOP.contains(w)) continue;
            if (seenAll.add(w)) prof.allTokens.add(w);
            if (!isPureTemporalToken(w)) {
                if (seenCore.add(w)) prof.coreEntities.add(w);
                if (!GENERIC_TOPIC_TOKENS.contains(w) && seenSpec.add(w)) prof.specificEntities.add(w);
            }
        }

        String cleaned = qNoDate;
        for (String sw : CN_SEARCH_STOP) cleaned = cleaned.replace(sw, " ");
        // 把中文常见虚字作为切词边界，精准切出地名/专有名词（如 “湖北黄冈浠水的天气” -> “湖北黄冈浠水” + “天气”）
        cleaned = cleaned.replaceAll("[的了吗呢吧呀啊哦喔和与及在到去查问看]", " ");
        StringBuilder cjk = new StringBuilder();
        for (int i = 0; i < cleaned.length(); i++) {
            char c = cleaned.charAt(i);
            if (c >= 0x4E00 && c <= 0x9FFF) {
                cjk.append(c);
            } else {
                collectCjkProfileTokens(cjk, seenAll, seenCore, seenSpec, prof);
                cjk.setLength(0);
            }
        }
        collectCjkProfileTokens(cjk, seenAll, seenCore, seenSpec, prof);
        return prof;
    }

    private static void collectCjkProfileTokens(StringBuilder cjk, Set<String> seenAll,
                                                Set<String> seenCore, Set<String> seenSpec,
                                                QueryProfile prof) {
        int len = cjk.length();
        if (len == 0) return;
        String chunk = cjk.toString();
        // 先把尾部/头部出现的通用主题词（如“天气/预报”）拆开，避免“浠水天气”粘连成无法单独匹配“浠水”的块
        for (String gt : GENERIC_TOPIC_TOKENS) {
            if (gt.length() >= 2 && gt.charAt(0) >= 0x4E00 && chunk.length() > gt.length()) {
                if (chunk.endsWith(gt)) {
                    String prefix = chunk.substring(0, chunk.length() - gt.length());
                    collectCjkChunkAtomic(prefix, seenAll, seenCore, seenSpec, prof);
                    collectCjkChunkAtomic(gt, seenAll, seenCore, seenSpec, prof);
                    return;
                }
                if (chunk.startsWith(gt)) {
                    String suffix = chunk.substring(gt.length());
                    collectCjkChunkAtomic(gt, seenAll, seenCore, seenSpec, prof);
                    collectCjkChunkAtomic(suffix, seenAll, seenCore, seenSpec, prof);
                    return;
                }
            }
        }
        collectCjkChunkAtomic(chunk, seenAll, seenCore, seenSpec, prof);
    }

    private static void collectCjkChunkAtomic(String chunk, Set<String> seenAll,
                                              Set<String> seenCore, Set<String> seenSpec,
                                              QueryProfile prof) {
        if (chunk == null || chunk.length() == 0) return;
        int len = chunk.length();
        boolean isGeneric = GENERIC_TOPIC_TOKENS.contains(chunk);
        if (len <= 3) {
            if (seenAll.add(chunk) && prof.allTokens.size() < 20) prof.allTokens.add(chunk);
            if (seenCore.add(chunk) && prof.coreEntities.size() < 16) prof.coreEntities.add(chunk);
            if (!isGeneric && len >= 2 && seenSpec.add(chunk) && prof.specificEntities.size() < 14) {
                prof.specificEntities.add(chunk);
            }
            return;
        }
        // 对于 4~8 字的连续地名/实体串（如“湖北黄冈浠水”），优先按 2 字切块（湖北/黄冈/浠水），避免跨边界伪词“北黄/冈浠”
        if (len % 2 == 0 && len <= 8) {
            for (int i = 0; i < len; i += 2) {
                String seg = chunk.substring(i, i + 2);
                boolean segGen = GENERIC_TOPIC_TOKENS.contains(seg);
                if (seenAll.add(seg) && prof.allTokens.size() < 20) prof.allTokens.add(seg);
                if (seenCore.add(seg) && prof.coreEntities.size() < 16) prof.coreEntities.add(seg);
                if (!segGen && seenSpec.add(seg) && prof.specificEntities.size() < 14) prof.specificEntities.add(seg);
            }
            return;
        }
        for (int i = 0; i + 1 < len && prof.coreEntities.size() < 16; i++) {
            String bg = chunk.substring(i, i + 2);
            boolean bgGen = GENERIC_TOPIC_TOKENS.contains(bg);
            if (seenAll.add(bg) && prof.allTokens.size() < 20) prof.allTokens.add(bg);
            if (seenCore.add(bg) && prof.coreEntities.size() < 16) prof.coreEntities.add(bg);
            if (!bgGen && seenSpec.add(bg) && prof.specificEntities.size() < 14) prof.specificEntities.add(bg);
        }
    }

    private static ScoredSearchItem evaluateSearchCandidate(String query, QueryProfile prof,
                                                            String title, String snippet, String url,
                                                            int origIdx) {
        String tLow = (title == null ? "" : title).toLowerCase(Locale.US);
        String sLow = (snippet == null ? "" : snippet).toLowerCase(Locale.US);
        String uLow = (url == null ? "" : url).toLowerCase(Locale.US);
        String qLow = (query == null ? "" : query).toLowerCase(Locale.US);
        String hay = tLow + " " + uLow + " " + sLow;

        if (uLow.contains("bing.com/ck/a") || uLow.contains("bing.com/aclick")) return null;
        if (prof.siteConstraint.length() > 0 && !uLow.contains(prof.siteConstraint)) return null;
        if ((uLow.contains("support.microsoft.com") || uLow.contains("bing.com/rewards"))
                && !qLow.contains("microsoft") && !qLow.contains("windows") && !qLow.contains("微软")
                && !qLow.contains("bing") && !qLow.contains("office") && !qLow.contains("edge")) {
            return null;
        }

        int coreHits = 0;
        int specificHits = 0;
        double weightedHits = 0.0;

        for (String tok : prof.coreEntities) {
            boolean inT = tLow.contains(tok);
            boolean inU = uLow.contains(tok);
            boolean inS = sLow.contains(tok);
            if (inT || inU || inS) {
                coreHits++;
                if (inT) weightedHits += 1.0;
                else if (inU) weightedHits += 0.85;
                else weightedHits += 0.65;
            }
        }
        for (String sp : prof.specificEntities) {
            if (hay.contains(sp)) specificHits++;
        }

        // 硬核实体门控：
        // 1) 若查询包含专有实体词（如 湖北/黄冈/浠水），结果必须至少命中 1 个专有实体词！
        //    彻底杜绝仅靠“2026年11月3日”或“亚马逊海外购”混入！
        if (!prof.specificEntities.isEmpty() && specificHits == 0) {
            return null;
        }
        // 2) 若无专有实体词但有核心词，必须至少命中 1 个核心词
        if (prof.specificEntities.isEmpty() && !prof.coreEntities.isEmpty() && coreHits == 0) {
            return null;
        }

        double denom = Math.max(1.0, (double) prof.coreEntities.size());
        double score = prof.coreEntities.isEmpty() ? 0.5 : (weightedHits / denom);
        if (specificHits > 0 && !prof.specificEntities.isEmpty()) {
            score += 0.30 * ((double) specificHits / (double) prof.specificEntities.size());
        }
        if (uLow.contains("github.com/") || uLow.contains("docs.") || uLow.contains("developer.")
                || uLow.contains("arxiv.org/") || uLow.contains("npmjs.com/") || uLow.contains("pypi.org/")
                || uLow.contains("gov.cn/") || uLow.contains("w3.org/") || uLow.contains("weather.com.cn")
                || uLow.contains("cma.gov.cn") || uLow.contains("open-meteo.com")) {
            score += 0.16;
        }
        if (uLow.contains("sohu.com/") || uLow.contains("baijiahao.baidu.com/")
                || uLow.contains("163.com/dy/") || uLow.contains("mbd.baidu.com/")) {
            score -= 0.14;
        }

        try {
            JSONObject item = new JSONObject();
            item.put("title", (title != null && title.length() > 0) ? title : url);
            item.put("url", url);
            item.put("snippet", snippet == null ? "" : snippet);
            return new ScoredSearchItem(item, score, coreHits, specificHits, origIdx);
        } catch (Exception e) {
            return null;
        }
    }

    private static void rankAndAppendCandidates(List<ScoredSearchItem> cands, int cap, double minScore, JSONArray results) {
        Collections.sort(cands, new Comparator<ScoredSearchItem>() {
            @Override public int compare(ScoredSearchItem a, ScoredSearchItem b) {
                if (b.specificHits != a.specificHits) return b.specificHits - a.specificHits;
                int cmp = Double.compare(b.score, a.score);
                return cmp != 0 ? cmp : (a.origIdx - b.origIdx);
            }
        });
        for (int i = 0; i < cands.size() && results.length() < cap; i++) {
            ScoredSearchItem sc = cands.get(i);
            if (sc.score < minScore) continue;
            results.put(sc.item);
        }
    }

    /** 供 MainActivity 离屏 Chromium WebView 搜索结果复用的统一实体门控 + 投毒过滤 */
    public static JSONObject filterAndRankWebViewSearch(String query, JSONArray rawItems,
                                                        String instantAnswer, int maxResults, String engineName) {
        JSONObject out = new JSONObject();
        int cap = (maxResults <= 0 || maxResults > 12) ? 6 : maxResults;
        try {
            String q = query == null ? "" : query.trim();
            QueryProfile prof = buildQueryProfile(q);
            JSONArray results = new JSONArray();
            List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
            Set<String> seen = new HashSet<String>();
            int rawValidCount = 0;

            if (rawItems != null) {
                for (int i = 0; i < rawItems.length(); i++) {
                    JSONObject it = rawItems.optJSONObject(i);
                    if (it == null) continue;
                    String rawU = it.optString("url", "").trim();
                    String u = rawU.contains("bing.com/ck/a") ? unwrapBingRedirect(rawU) : decodeHtmlEntities(rawU);
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || seen.contains(u)) continue;
                    seen.add(u);
                    rawValidCount++;
                    String t = decodeHtmlEntities(it.optString("title", "")).trim();
                    String sn = decodeHtmlEntities(it.optString("snippet", "")).trim();
                    ScoredSearchItem sc = evaluateSearchCandidate(q, prof, t, sn, u, i);
                    if (sc != null) cands.add(sc);
                }
            }

            // 整页反爬投毒检测：页面有 >=3 条结果但核心实体命中不足 25%，整页作废
            boolean poisoned = rawValidCount >= 3 && (cands.size() * 4 < rawValidCount);
            if (!poisoned) {
                rankAndAppendCandidates(cands, cap, 0.18, results);
            }

            // 若 WebView 抓到引擎置顶直出卡片（如天气卡/知识卡），且包含核心实体词，放首位
            String cleanAns = instantAnswer == null ? "" : decodeHtmlEntities(instantAnswer).trim();
            if (cleanAns.length() >= 12) {
                String ansLow = cleanAns.toLowerCase(Locale.US);
                boolean ansHit = prof.specificEntities.isEmpty();
                for (String sp : prof.specificEntities) {
                    if (ansLow.contains(sp)) { ansHit = true; break; }
                }
                if (ansHit) {
                    JSONArray withAns = new JSONArray();
                    JSONObject ansObj = new JSONObject();
                    ansObj.put("title", "搜索引擎实时摘要：" + q);
                    ansObj.put("url", results.length() > 0 ? results.optJSONObject(0).optString("url", "https://cn.bing.com/") : "https://cn.bing.com/");
                    ansObj.put("snippet", cleanAns.length() > 800 ? cleanAns.substring(0, 800) : cleanAns);
                    withAns.put(ansObj);
                    for (int ri = 0; ri < results.length() && withAns.length() < cap; ri++) {
                        withAns.put(results.get(ri));
                    }
                    results = withAns;
                }
            }

            out.put("ok", results.length() > 0);
            out.put("engine", results.length() > 0 ? (engineName == null ? "webview" : engineName) : "");
            out.put("poisoned", poisoned);
            out.put("degraded", false);
            out.put("sourceNote", poisoned ? "浏览器搜索结果未命中查询实体，已过滤" : "");
            out.put("query", q);
            out.put("count", results.length());
            out.put("results", results);
            if (results.length() == 0) out.put("error", "未检索到高相关实时网页");
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    // --- Direct Free Zero-Key Weather Resolver (Open-Meteo Geocoding + Forecast) ---
    private static boolean isDirectWeatherQuery(String q) {
        if (q == null) return false;
        String low = q.trim().toLowerCase(Locale.US);
        if (low.length() == 0 || low.length() > 64) return false;
        if (low.contains("api") || low.contains("sdk") || low.contains("代码") || low.contains("组件")
                || low.contains("接口") || low.contains("demo") || low.contains("爬虫") || low.contains("github")
                || low.contains("site:") || low.contains("http://") || low.contains("https://")) {
            return false;
        }
        return Pattern.compile("(?:天气|气温|温度|降雨|下雨|降雪|下雪|天气预报|\\bweather\\b|\\bforecast\\b)").matcher(low).find();
    }

    private static String wmoWeatherCodeZh(int code) {
        if (code == 0) return "晴";
        if (code == 1) return "大部晴朗";
        if (code == 2) return "多云";
        if (code == 3) return "阴";
        if (code == 45 || code == 48) return "雾";
        if (code >= 51 && code <= 55) return "毛毛雨";
        if (code == 56 || code == 57) return "冻毛毛雨";
        if (code == 61) return "小雨";
        if (code == 63) return "中雨";
        if (code == 65) return "大雨";
        if (code == 66 || code == 67) return "冻雨";
        if (code == 71) return "小雪";
        if (code == 73) return "中雪";
        if (code == 75) return "大雪";
        if (code == 77) return "雪粒";
        if (code >= 80 && code <= 82) return "阵雨";
        if (code == 85 || code == 86) return "阵雪";
        if (code == 95) return "雷阵雨";
        if (code == 96 || code == 99) return "雷阵雨伴冰雹";
        return "天气码" + code;
    }

    private static List<String> buildWeatherPlaceCandidates(String q) {
        List<String> cands = new ArrayList<String>();
        if (q == null) return cands;
        String s = q.trim()
                .replaceAll("(?:19|20)\\d{2}\\s*[年/-]\\s*\\d{1,2}\\s*[月/-]\\s*\\d{1,2}\\s*[日号]?", " ")
                .replaceAll("(?:19|20)\\d{2}\\s*年?", " ")
                .replaceAll("\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]?", " ")
                .replaceAll("(?i)(?:中国气象网|中央气象台|中国天气网|墨迹天气|彩云天气|和风天气|气象局|气象台|气象网|天气网|今天|今日|明天|明日|后天|未来|实时|当前|最新|现在|本周|这周|一周|7天|七天|天气预报|天气情况|天气状况|空气质量|降雨量|降水量|天气|气温|温度|实况|预报|风力|湿度|怎么样|如何|好不好|冷不冷|热不热|下雨吗|有没有雨|会下雨吗|查一下|请问|帮我查|帮我|查询|的|weather|forecast|today|tomorrow|temperature|in|of)", " ")
                .replaceAll("[?？!！,，。、\\s]+", " ").trim();
        if (s.length() == 0) return cands;
        Set<String> seen = new HashSet<String>();
        String compact = s.replace(" ", "");
        // 带空格分段的优先取最后一段（通常是县/区/市名，如 “湖北 黄冈 浠水” -> “浠水”）
        String[] parts = s.split("\\s+");
        for (int i = parts.length - 1; i >= 0; i--) {
            String p = parts[i].trim();
            if (p.length() >= 2 && seen.add(p)) cands.add(p);
            String pStrip = p.replaceAll("(?:省|市|自治州|地区|县|区)$", "");
            if (pStrip.length() >= 2 && seen.add(pStrip)) cands.add(pStrip);
        }
        // 纯中文连写地址（如 “湖北黄冈浠水” / “湖北省黄冈市浠水县”）按行政区划或尾部 2 字提取最细粒度地名
        String normDiv = compact.replaceAll("(省|市|自治州|地区|县|区)", "$1 ").trim();
        String[] divParts = normDiv.split("\\s+");
        for (int i = divParts.length - 1; i >= 0; i--) {
            String p = divParts[i].trim();
            if (p.length() >= 2 && seen.add(p)) cands.add(p);
            String pStrip = p.replaceAll("(?:省|市|自治州|地区|县|区)$", "");
            if (pStrip.length() >= 2 && seen.add(pStrip)) cands.add(pStrip);
        }
        if (compact.matches("^[\\u4e00-\\u9fff]{4,10}$")) {
            // 尾部 2 字（如 “湖北黄冈浠水” -> “浠水”）、尾部 3 字（如 “黑龙江哈尔滨” -> “哈尔滨”）、中段 2 字（“黄冈”）
            String tail2 = compact.substring(compact.length() - 2);
            if (seen.add(tail2)) cands.add(0, tail2);
            if (compact.length() >= 5) {
                String tail3 = compact.substring(compact.length() - 3);
                if (seen.add(tail3)) cands.add(Math.min(1, cands.size()), tail3);
            }
            if (compact.length() >= 6) {
                String mid2 = compact.substring(compact.length() - 4, compact.length() - 2);
                if (seen.add(mid2)) cands.add(mid2);
            }
        }
        if (seen.add(compact)) cands.add(compact);
        return cands;
    }

    private static volatile JSONArray sNmcProvincesCache = null;
    private static volatile long sNmcProvincesCacheAt = 0L;
    private static final java.util.concurrent.ConcurrentHashMap<String, JSONArray> sNmcCitiesCache =
            new java.util.concurrent.ConcurrentHashMap<String, JSONArray>();

    private static boolean isNmcValidVal(String v) {
        if (v == null) return false;
        String t = v.trim();
        return t.length() > 0 && !"9999".equals(t) && !"9999.0".equals(t) && !"null".equalsIgnoreCase(t);
    }

    /** 中央气象台（www.nmc.cn）官方公开气象接口：国内区县级精准实况 + 7 日预报 + 空气质量，零密钥 */
    private static JSONObject tryFetchWeatherNmc(Context ctx, String q, List<String> placeCands) {
        try {
            if (!Pattern.compile("[\\u4e00-\\u9fff]").matcher(q).find()) return null;
            String qCompact = q.replaceAll("[省市县区\\s]+", "");
            long now = System.currentTimeMillis();
            JSONArray provs = sNmcProvincesCache;
            if (provs == null || (now - sNmcProvincesCacheAt) > 12L * 3600L * 1000L) {
                String pTxt = httpGetText(ctx, "https://www.nmc.cn/rest/province/all", DESKTOP_UA, "zh-CN,zh;q=0.9", 7000);
                if (pTxt != null && pTxt.trim().startsWith("[")) {
                    provs = new JSONArray(pTxt);
                    sNmcProvincesCache = provs;
                    sNmcProvincesCacheAt = now;
                }
            }
            if (provs == null || provs.length() == 0) return null;

            List<String> matchedProvCodes = new ArrayList<String>();
            for (int i = 0; i < provs.length(); i++) {
                JSONObject po = provs.optJSONObject(i);
                if (po == null) continue;
                String pCode = po.optString("code", "").trim();
                String pName = po.optString("name", "").trim();
                if (pCode.length() == 0 || pName.length() == 0) continue;
                String pShort = pName.replaceAll("(?:省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$", "");
                if ((pShort.length() >= 2 && qCompact.contains(pShort)) || qCompact.contains(pName)) {
                    matchedProvCodes.add(pCode);
                }
            }
            if (matchedProvCodes.isEmpty()) return null;

            JSONObject bestStation = null;
            int bestScore = -1;
            for (int pi = 0; pi < Math.min(2, matchedProvCodes.size()); pi++) {
                String pCode = matchedProvCodes.get(pi);
                JSONArray cities = sNmcCitiesCache.get(pCode);
                if (cities == null) {
                    String cTxt = httpGetText(ctx, "https://www.nmc.cn/rest/province/" + URLEncoder.encode(pCode, "UTF-8"),
                            DESKTOP_UA, "zh-CN,zh;q=0.9", 7000);
                    if (cTxt != null && cTxt.trim().startsWith("[")) {
                        cities = new JSONArray(cTxt);
                        sNmcCitiesCache.put(pCode, cities);
                    }
                }
                if (cities == null) continue;
                for (int ci = 0; ci < cities.length(); ci++) {
                    JSONObject st = cities.optJSONObject(ci);
                    if (st == null) continue;
                    String cName = st.optString("city", "").trim();
                    if (cName.length() == 0) continue;
                    String cShort = cName.replaceAll("(?:市|县|区)$", "");
                    int sc = 0;
                    for (int k = 0; k < placeCands.size(); k++) {
                        String cand = placeCands.get(k);
                        if (cand.equals(cName) || (cShort.length() >= 2 && cand.equals(cShort))) {
                            sc = Math.max(sc, 100 - k * 5);
                        }
                    }
                    if (sc == 0 && cShort.length() >= 2 && qCompact.contains(cShort)) {
                        sc = 60 + cShort.length() * 5;
                    }
                    if (sc > bestScore) {
                        bestScore = sc;
                        bestStation = st;
                    }
                }
            }
            if (bestStation == null || bestScore < 50) return null;

            String stCode = bestStation.optString("code", "").trim();
            if (stCode.length() == 0) return null;
            String wTxt = httpGetText(ctx, "https://www.nmc.cn/rest/weather?stationid=" + URLEncoder.encode(stCode, "UTF-8"),
                    DESKTOP_UA, "zh-CN,zh;q=0.9", 8000);
            if (wTxt == null || !wTxt.trim().startsWith("{")) return null;
            JSONObject wj = new JSONObject(wTxt);
            JSONObject data = wj.optJSONObject("data");
            if (data == null) return null;

            String provLabel = bestStation.optString("province", "").trim();
            String cityLabel = bestStation.optString("city", "").trim();
            String placeLabel = (provLabel.length() > 0 && !provLabel.equals(cityLabel))
                    ? (provLabel + " " + cityLabel) : cityLabel;

            StringBuilder desc = new StringBuilder();
            JSONObject real = data.optJSONObject("real");
            if (real != null) {
                String pub = real.optString("publish_time", "").trim();
                JSONObject rw = real.optJSONObject("weather");
                JSONObject wind = real.optJSONObject("wind");
                desc.append("【中央气象台实况");
                if (pub.length() > 0) desc.append("（").append(pub).append("）");
                desc.append("】");
                if (rw != null) {
                    String info = rw.optString("info", "");
                    String temp = rw.optString("temperature", "");
                    String feel = rw.optString("feelst", "");
                    String hum = rw.optString("humidity", "");
                    String rain = rw.optString("rain", "");
                    if (isNmcValidVal(info)) desc.append(info);
                    if (isNmcValidVal(temp)) desc.append("，当前气温 ").append(temp).append("°C");
                    if (isNmcValidVal(feel)) desc.append("，体感 ").append(feel).append("°C");
                    if (isNmcValidVal(hum)) desc.append("，相对湿度 ").append(hum).append("%");
                    if (isNmcValidVal(rain)) desc.append("，降水 ").append(rain).append(" mm");
                }
                if (wind != null) {
                    String wd = wind.optString("direct", "");
                    String wp = wind.optString("power", "");
                    if (isNmcValidVal(wd) || isNmcValidVal(wp)) {
                        desc.append("，").append(isNmcValidVal(wd) ? wd : "").append(isNmcValidVal(wp) ? wp : "");
                    }
                }
                desc.append("。");
            }
            JSONObject air = data.optJSONObject("air");
            if (air != null && isNmcValidVal(air.optString("aqi", ""))) {
                desc.append("【空气质量】AQI ").append(air.optString("aqi", ""));
                String aqText = air.optString("text", "");
                if (isNmcValidVal(aqText)) desc.append("（").append(aqText).append("）");
                desc.append("。");
            }
            JSONObject pred = data.optJSONObject("predict");
            JSONArray details = pred != null ? pred.optJSONArray("detail") : null;
            if (details != null && details.length() > 0) {
                desc.append("【未来预报】");
                for (int i = 0; i < Math.min(5, details.length()); i++) {
                    JSONObject d = details.optJSONObject(i);
                    if (d == null) continue;
                    if (i > 0) desc.append("；");
                    desc.append(d.optString("date", ""));
                    JSONObject dayW = d.optJSONObject("day") != null ? d.optJSONObject("day").optJSONObject("weather") : null;
                    JSONObject nightW = d.optJSONObject("night") != null ? d.optJSONObject("night").optJSONObject("weather") : null;
                    String dInfo = dayW != null ? dayW.optString("info", "") : "";
                    String nInfo = nightW != null ? nightW.optString("info", "") : "";
                    String dTemp = dayW != null ? dayW.optString("temperature", "") : "";
                    String nTemp = nightW != null ? nightW.optString("temperature", "") : "";
                    if (isNmcValidVal(dInfo)) {
                        desc.append(" ").append(dInfo);
                        if (isNmcValidVal(nInfo) && !nInfo.equals(dInfo)) desc.append("转").append(nInfo);
                    }
                    if (isNmcValidVal(nTemp) && isNmcValidVal(dTemp)) {
                        desc.append(" ").append(nTemp).append("~").append(dTemp).append("°C");
                    } else if (isNmcValidVal(dTemp)) {
                        desc.append(" ").append(dTemp).append("°C");
                    }
                }
                desc.append("。");
            }
            if (desc.length() < 12) return null;

            JSONObject item = new JSONObject();
            item.put("title", placeLabel + " 实时天气与未来预报（中央气象台官方实况）");
            item.put("url", "https://www.nmc.cn/publish/forecast/" + bestStation.optString("url", ""));
            item.put("snippet", desc.toString());

            JSONArray results = new JSONArray();
            results.put(item);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("engine", "nmc");
            out.put("degraded", false);
            out.put("sourceNote", "");
            out.put("query", q);
            out.put("count", 1);
            out.put("results", results);
            return out;
        } catch (Exception ignored) {
            return null;
        }
    }

    private static JSONObject tryFetchWeatherDirect(Context ctx, String q) {
        if (!isDirectWeatherQuery(q)) return null;
        try {
            List<String> placeCands = buildWeatherPlaceCandidates(q);
            if (placeCands.isEmpty()) return null;
            // 1) 国内区县优先查中央气象台官方公开接口（nmc.cn），直连与代理均稳定
            JSONObject nmcRes = tryFetchWeatherNmc(ctx, q, placeCands);
            if (nmcRes != null && nmcRes.optBoolean("ok", false)) return nmcRes;

            String qCompact = q.replaceAll("[省市县区\\s]+", "").toLowerCase(Locale.US);

            JSONObject bestGeo = null;
            int bestGeoScore = -1;
            for (int ci = 0; ci < Math.min(5, placeCands.size()); ci++) {
                String candName = placeCands.get(ci);
                String geoUrl = "https://geocoding-api.open-meteo.com/v1/search?name="
                        + URLEncoder.encode(candName, "UTF-8") + "&count=6&language=zh&format=json";
                try {
                    String geoTxt = httpGetText(ctx, geoUrl, DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 8000);
                    JSONObject gj = new JSONObject(geoTxt);
                    JSONArray arr = gj.optJSONArray("results");
                    if (arr == null || arr.length() == 0) continue;
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject g = arr.optJSONObject(i);
                        if (g == null) continue;
                        int sc = 10 - ci * 2;
                        String name = g.optString("name", "");
                        String a1 = g.optString("admin1", "");
                        String a2 = g.optString("admin2", "");
                        String a3 = g.optString("admin3", "");
                        String cc = g.optString("country_code", "");
                        String nClean = name.replaceAll("[省市县区\\s]+", "").toLowerCase(Locale.US);
                        String a1Clean = a1.replaceAll("[省市县区\\s]+", "").toLowerCase(Locale.US);
                        String a2Clean = a2.replaceAll("[省市县区\\s]+", "").toLowerCase(Locale.US);
                        String a3Clean = a3.replaceAll("[省市县区\\s]+", "").toLowerCase(Locale.US);
                        if (nClean.length() >= 2 && qCompact.contains(nClean)) sc += 30;
                        if (a1Clean.length() >= 2 && qCompact.contains(a1Clean)) sc += 25;
                        if (a2Clean.length() >= 2 && qCompact.contains(a2Clean)) sc += 25;
                        if (a3Clean.length() >= 2 && qCompact.contains(a3Clean)) sc += 20;
                        if ("CN".equalsIgnoreCase(cc) && Pattern.compile("[\\u4e00-\\u9fff]").matcher(q).find()) sc += (ci <= 1 ? 18 : 12);
                        if (sc > bestGeoScore) {
                            bestGeoScore = sc;
                            bestGeo = g;
                        }
                    }
                    if (bestGeo != null && bestGeoScore >= 55) break;
                } catch (Exception ignoredGeo) {}
            }
            if (bestGeo == null || bestGeoScore < 15) return tryFetchWeatherWttr(ctx, q);

            double lat = bestGeo.optDouble("latitude", Double.NaN);
            double lon = bestGeo.optDouble("longitude", Double.NaN);
            if (Double.isNaN(lat) || Double.isNaN(lon)) return null;

            String fcUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon
                    + "&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m"
                    + "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"
                    + "&timezone=auto&forecast_days=5";
            String fcTxt = httpGetText(ctx, fcUrl, DESKTOP_UA, "zh-CN,zh;q=0.9", 9000);
            JSONObject fj = new JSONObject(fcTxt);
            JSONObject cur = fj.optJSONObject("current");
            JSONObject daily = fj.optJSONObject("daily");
            if (cur == null && daily == null) return null;

            StringBuilder locName = new StringBuilder();
            String a1 = bestGeo.optString("admin1", "").trim();
            String a2 = bestGeo.optString("admin2", "").trim();
            String nm = bestGeo.optString("name", "").trim();
            if (a1.length() > 0 && !a1.equals(nm)) locName.append(a1);
            if (a2.length() > 0 && !a2.equals(a1) && !a2.equals(nm)) {
                if (locName.length() > 0) locName.append(" ");
                locName.append(a2);
            }
            if (nm.length() > 0) {
                if (locName.length() > 0) locName.append(" ");
                locName.append(nm);
            }
            String placeLabel = locName.length() > 0 ? locName.toString() : q;

            StringBuilder desc = new StringBuilder();
            if (cur != null) {
                int wCode = cur.optInt("weather_code", -1);
                desc.append("【实况（").append(cur.optString("time", "")).append("）】")
                        .append(wmoWeatherCodeZh(wCode))
                        .append("，当前气温 ").append(cur.optDouble("temperature_2m", 0)).append("°C")
                        .append("，体感 ").append(cur.optDouble("apparent_temperature", 0)).append("°C")
                        .append("，相对湿度 ").append(cur.optInt("relative_humidity_2m", 0)).append("%")
                        .append("，风速 ").append(cur.optDouble("wind_speed_10m", 0)).append(" km/h")
                        .append("，当前降水 ").append(cur.optDouble("precipitation", 0)).append(" mm。");
            }
            if (daily != null) {
                JSONArray times = daily.optJSONArray("time");
                JSONArray tmax = daily.optJSONArray("temperature_2m_max");
                JSONArray tmin = daily.optJSONArray("temperature_2m_min");
                JSONArray wcodes = daily.optJSONArray("weather_code");
                JSONArray pprob = daily.optJSONArray("precipitation_probability_max");
                if (times != null && times.length() > 0) {
                    desc.append("【未来预报】");
                    for (int i = 0; i < Math.min(5, times.length()); i++) {
                        if (i > 0) desc.append("；");
                        desc.append(times.optString(i, "")).append(" ")
                                .append(wcodes != null ? wmoWeatherCodeZh(wcodes.optInt(i, -1)) : "")
                                .append(" ")
                                .append(tmin != null ? tmin.optDouble(i, 0) : 0).append("~")
                                .append(tmax != null ? tmax.optDouble(i, 0) : 0).append("°C");
                        if (pprob != null && !pprob.isNull(i)) {
                            desc.append("（降水概率").append(pprob.optInt(i, 0)).append("%）");
                        }
                    }
                    desc.append("。");
                }
            }

            JSONObject item = new JSONObject();
            item.put("title", placeLabel + " 实时天气与5日预报（Open-Meteo 气象实况）");
            item.put("url", "https://open-meteo.com/en/docs#latitude=" + lat + "&longitude=" + lon);
            item.put("snippet", desc.toString());

            JSONArray results = new JSONArray();
            results.put(item);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("engine", "open-meteo");
            out.put("degraded", false);
            out.put("sourceNote", "");
            out.put("query", q);
            out.put("count", 1);
            out.put("results", results);
            return out;
        } catch (Exception ignored) {
            return tryFetchWeatherWttr(ctx, q);
        }
    }

    private static JSONObject tryFetchWeatherWttr(Context ctx, String q) {
        try {
            List<String> placeCands = buildWeatherPlaceCandidates(q);
            if (placeCands.isEmpty()) return null;
            for (int ci = 0; ci < Math.min(3, placeCands.size()); ci++) {
                String cand = placeCands.get(ci);
                String url = "https://wttr.in/" + URLEncoder.encode(cand, "UTF-8") + "?format=j1&lang=zh";
                try {
                    String txt = httpGetText(ctx, url, DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 8500);
                    if (txt == null || !txt.trim().startsWith("{")) continue;
                    JSONObject j = new JSONObject(txt);
                    JSONArray ccArr = j.optJSONArray("current_condition");
                    JSONArray wArr = j.optJSONArray("weather");
                    if ((ccArr == null || ccArr.length() == 0) && (wArr == null || wArr.length() == 0)) continue;
                    StringBuilder desc = new StringBuilder();
                    if (ccArr != null && ccArr.length() > 0) {
                        JSONObject cur = ccArr.optJSONObject(0);
                        if (cur != null) {
                            String wDesc = "";
                            JSONArray zhArr = cur.optJSONArray("lang_zh");
                            if (zhArr != null && zhArr.length() > 0 && zhArr.optJSONObject(0) != null) {
                                wDesc = zhArr.optJSONObject(0).optString("value", "");
                            }
                            if (wDesc.length() == 0) {
                                JSONArray enArr = cur.optJSONArray("weatherDesc");
                                if (enArr != null && enArr.length() > 0 && enArr.optJSONObject(0) != null) {
                                    wDesc = enArr.optJSONObject(0).optString("value", "");
                                }
                            }
                            desc.append("【实况】").append(wDesc.length() > 0 ? wDesc : "实时气象")
                                    .append("，当前气温 ").append(cur.optString("temp_C", "")).append("°C")
                                    .append("，体感 ").append(cur.optString("FeelsLikeC", "")).append("°C")
                                    .append("，相对湿度 ").append(cur.optString("humidity", "")).append("%")
                                    .append("，风速 ").append(cur.optString("windspeedKmph", "")).append(" km/h。");
                        }
                    }
                    if (wArr != null && wArr.length() > 0) {
                        desc.append("【未来预报】");
                        for (int i = 0; i < Math.min(3, wArr.length()); i++) {
                            JSONObject day = wArr.optJSONObject(i);
                            if (day == null) continue;
                            if (i > 0) desc.append("；");
                            desc.append(day.optString("date", "")).append(" ")
                                    .append(day.optString("mintempC", "")).append("~")
                                    .append(day.optString("maxtempC", "")).append("°C");
                        }
                        desc.append("。");
                    }
                    JSONObject item = new JSONObject();
                    item.put("title", cand + " 实时天气与3日预报（wttr.in 气象实况）");
                    item.put("url", "https://wttr.in/" + URLEncoder.encode(cand, "UTF-8") + "?lang=zh");
                    item.put("snippet", desc.toString());
                    JSONArray results = new JSONArray();
                    results.put(item);
                    JSONObject out = new JSONObject();
                    out.put("ok", true);
                    out.put("engine", "wttr.in");
                    out.put("degraded", false);
                    out.put("sourceNote", "");
                    out.put("query", q);
                    out.put("count", 1);
                    out.put("results", results);
                    return out;
                } catch (Exception ignoredCand) {}
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static String bingFreshnessParam(String freshness) {
        if (freshness == null) return "";
        String f = freshness.trim().toLowerCase(Locale.US);
        if ("day".equals(f)) return "&filters=ex1%3a%22ez1%22";
        if ("week".equals(f)) return "&filters=ex1%3a%22ez2%22";
        if ("month".equals(f)) return "&filters=ex1%3a%22ez3%22";
        return "";
    }

    private static String extractBingSnippet(String blk) {
        if (blk == null || blk.length() == 0) return "";
        Matcher capM = Pattern.compile("(?is)<div[^>]*class=\"[^\"]*b_caption[^\"]*\"[^>]*>(.*?)</div>").matcher(blk);
        if (capM.find()) {
            String t = stripTagsClean(capM.group(1));
            if (t.length() > 0) return t;
        }
        Matcher pM = Pattern.compile("(?is)<p[^>]*class=\"[^\"]*b_lineclamp[^\"]*\"[^>]*>(.*?)</p>").matcher(blk);
        if (pM.find()) {
            String t = stripTagsClean(pM.group(1));
            if (t.length() > 0) return t;
        }
        Matcher pAny = Pattern.compile("(?is)<p[^>]*>(.*?)</p>").matcher(blk);
        while (pAny.find()) {
            String t = stripTagsClean(pAny.group(1));
            if (t.length() >= 12) return t;
        }
        return "";
    }

    private static String extract360Snippet(String blk) {
        if (blk == null || blk.length() == 0) return "";
        for (String pat : new String[]{
                "(?is)<p[^>]*class=\"[^\"]*res-desc[^\"]*\"[^>]*>(.*?)</p>",
                "(?is)<div[^>]*class=\"[^\"]*res-desc[^\"]*\"[^>]*>(.*?)</div>",
                "(?is)<p[^>]*class=\"[^\"]*g-desc[^\"]*\"[^>]*>(.*?)</p>",
                "(?is)<p[^>]*>(.*?)</p>"
        }) {
            Matcher m = Pattern.compile(pat).matcher(blk);
            if (m.find()) {
                String t = stripTagsClean(m.group(1));
                if (t.length() >= 10) return t;
            }
        }
        return "";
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
        return webSearch(ctx, query, maxResults, webUa, "auto", "any");
    }

    public static JSONObject webSearch(Context ctx, String query, int maxResults, String webUa,
                                       String langHint, String freshness) {
        JSONObject out = new JSONObject();
        int cap = (maxResults <= 0 || maxResults > 12) ? 6 : maxResults;
        try {
            if (query == null || query.trim().length() == 0) throw new Exception("搜索关键词不能为空");
            String q = query.trim();
            boolean intl = isInternationalOrTechQuery(q, langHint);
            QueryProfile prof = buildQueryProfile(q);
            double minRelScore = 0.20;
            JSONArray results = new JSONArray();
            String engine = "";
            StringBuilder attempted = new StringBuilder();
            boolean tavilyConfigured = false;

            // 1) Optional Tavily AI Search API if user configured key
            String tavilyKey = MirrorNativeKit.vaultRead(ctx, "sys:tavily_key");
            if (tavilyKey != null && tavilyKey.length() > 5) {
                tavilyConfigured = true;
                HttpURLConnection conn = null;
                try {
                    conn = MirrorNativeKit.openConnection(ctx, "https://api.tavily.com/search");
                    conn.setConnectTimeout(10000); conn.setReadTimeout(15000);
                    conn.setRequestMethod("POST"); conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    JSONObject req = new JSONObject();
                    req.put("api_key", tavilyKey); req.put("query", q); req.put("max_results", cap);
                    req.put("search_depth", "basic");
                    if (freshness != null) {
                        String fl = freshness.trim().toLowerCase(Locale.US);
                        if ("day".equals(fl) || "week".equals(fl) || "month".equals(fl)) req.put("time_range", fl);
                    }
                    OutputStream os = conn.getOutputStream();
                    try { os.write(req.toString().getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                    if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                        InputStream is = conn.getInputStream();
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        try {
                            byte[] buf = new byte[4096]; int n;
                            while ((n = is.read(buf)) != -1) bos.write(buf, 0, n);
                        } finally {
                            try { is.close(); } catch (Exception ignoredClose) {}
                        }
                        JSONObject j = new JSONObject(new String(bos.toByteArray(), "UTF-8"));
                        JSONArray arr = j.optJSONArray("results");
                        if (arr != null) {
                            List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
                            for (int i = 0; i < arr.length(); i++) {
                                JSONObject it = arr.optJSONObject(i); if (it == null) continue;
                                String u = it.optString("url", "");
                                if (!MirrorNativeKit.isHttpOrHttpsUrl(u)) continue;
                                String t = decodeHtmlEntities(it.optString("title", u));
                                String sn = decodeHtmlEntities(it.optString("content", "")).trim();
                                ScoredSearchItem sc = evaluateSearchCandidate(q, prof, t, sn, u, i);
                                if (sc != null) cands.add(sc);
                            }
                            rankAndAppendCandidates(cands, cap, 0.12, results);
                            if (results.length() > 0) engine = "tavily";
                        }
                    }
                } catch (Exception ignored) {
                } finally { if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {} }
            }

            if (tavilyConfigured && results.length() == 0) attempted.append("tavily无高相关结果 ");

            // 2) Direct structured weather resolver (Open-Meteo) — 零密钥直出实时温湿度与 5 日预报，绕过一切搜索引擎反爬与天气站 JS 空壳
            if (results.length() == 0 && isDirectWeatherQuery(q)) {
                JSONObject wDirect = tryFetchWeatherDirect(ctx, q);
                if (wDirect != null && wDirect.optBoolean("ok", false)) {
                    return wDirect;
                }
                attempted.append("直连气象源无响应 ");
            }

            // 3) 360 Search (www.so.com) — 国内中文检索干净直出（无 Bing TLS 反爬缓存投毒）
            if (results.length() == 0 && !intl) {
                try {
                    String soUrl = "https://www.so.com/s?ie=utf-8&q=" + URLEncoder.encode(q, "UTF-8");
                    if ("day".equalsIgnoreCase(freshness)) soUrl += "&adv_t=d";
                    else if ("week".equalsIgnoreCase(freshness)) soUrl += "&adv_t=w";
                    else if ("month".equalsIgnoreCase(freshness)) soUrl += "&adv_t=m";
                    String html = httpGetText(ctx, soUrl, DESKTOP_UA, "zh-CN,zh;q=0.9", 12000);
                    String[] blocks = html.split("(?is)<li[^>]*class=\"[^\"]*res-list[^\"]*\"[^>]*>");
                    Pattern h3P = Pattern.compile("(?is)<h3[^>]*class=\"[^\"]*res-title[^\"]*\"[^>]*>\\s*<a([^>]*)>(.*?)</a>");
                    Pattern mdurlP = Pattern.compile("(?is)data-mdurl=\"([^\"]+)\"");
                    Pattern hrefP = Pattern.compile("(?is)href=\"([^\"]+)\"");
                    Set<String> seen = new HashSet<String>();
                    List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
                    int rawParsed = 0;
                    for (int bi = 1; bi < blocks.length; bi++) {
                        String blk = blocks[bi];
                        Matcher hm = h3P.matcher(blk);
                        if (!hm.find()) continue;
                        String attrs = hm.group(1);
                        String u = "";
                        Matcher mdm = mdurlP.matcher(attrs);
                        if (mdm.find()) u = decodeHtmlEntities(mdm.group(1)).trim();
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(u)) {
                            Matcher hrm = hrefP.matcher(attrs);
                            if (hrm.find()) u = decodeHtmlEntities(hrm.group(1)).trim();
                        }
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || u.contains("so.com/link?") || seen.contains(u)) continue;
                        seen.add(u);
                        rawParsed++;
                        String title = stripTagsClean(hm.group(2));
                        String snippet = extract360Snippet(blk);
                        ScoredSearchItem sc = evaluateSearchCandidate(q, prof, title, snippet, u, bi);
                        if (sc != null) cands.add(sc);
                    }
                    boolean poisoned360 = rawParsed >= 3 && (cands.size() * 4 < rawParsed);
                    if (!poisoned360) {
                        rankAndAppendCandidates(cands, cap, minRelScore, results);
                        if (results.length() > 0) engine = "360";
                    }
                } catch (Exception e360) {
                    attempted.append("360请求失败(").append(e360 instanceof SocketTimeoutException ? "超时" : e360.getClass().getSimpleName()).append(") ");
                }
            }

            if (results.length() == 0 && !intl && attempted.indexOf("360请求失败") < 0) attempted.append("360无高相关结果 ");

            // 4) DuckDuckGo HTML (英文/国际/代理环境干净结果)
            if (results.length() == 0) {
                try {
                    String ddgUrl = "https://html.duckduckgo.com/html/?q=" + URLEncoder.encode(q, "UTF-8");
                    if ("day".equalsIgnoreCase(freshness)) ddgUrl += "&df=d";
                    else if ("week".equalsIgnoreCase(freshness)) ddgUrl += "&df=w";
                    else if ("month".equalsIgnoreCase(freshness)) ddgUrl += "&df=m";
                    String html = httpGetText(ctx, ddgUrl, DESKTOP_UA, intl ? "en-US,en;q=0.9" : "zh-CN,zh;q=0.9,en;q=0.8", 12000);
                    String[] blocks = html.split("(?is)<div[^>]*class=\"[^\"]*result\\b[^\"]*results_links[^\"]*\"[^>]*>");
                    Pattern aP = Pattern.compile("(?is)<a[^>]*class=\"[^\"]*result__a[^\"]*\"[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>");
                    Pattern sP = Pattern.compile("(?is)class=\"[^\"]*result__snippet[^\"]*\"[^>]*>(.*?)</(?:a|div|span)>");
                    Set<String> seen = new HashSet<String>();
                    List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
                    int rawParsed = 0;
                    for (int bi = 1; bi < blocks.length; bi++) {
                        String blk = blocks[bi];
                        Matcher am = aP.matcher(blk);
                        if (!am.find()) continue;
                        String u = unwrapDdgRedirect(am.group(1));
                        if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || seen.contains(u)) continue;
                        seen.add(u);
                        rawParsed++;
                        String title = stripTagsClean(am.group(2));
                        Matcher sm = sP.matcher(blk);
                        String snip = sm.find() ? stripTagsClean(sm.group(1)) : "";
                        ScoredSearchItem sc = evaluateSearchCandidate(q, prof, title, snip, u, bi);
                        if (sc != null) cands.add(sc);
                    }
                    boolean poisonedDdg = rawParsed >= 3 && (cands.size() * 4 < rawParsed);
                    if (!poisonedDdg) {
                        rankAndAppendCandidates(cands, cap, minRelScore, results);
                        if (results.length() > 0) engine = "duckduckgo";
                    }
                } catch (Exception eddg) {
                    attempted.append("duckduckgo请求失败(").append(eddg instanceof SocketTimeoutException ? "超时" : eddg.getClass().getSimpleName()).append(") ");
                }
            }

            if (results.length() == 0 && attempted.indexOf("duckduckgo请求失败") < 0) attempted.append("duckduckgo无高相关结果 ");

            // 5) Bing HTTP (严检模式：带硬核实体门控 + 整页反爬随机缓存投毒熔断，彻底杜绝返回 amazon.cn 等无关结果)
            if (results.length() == 0) {
                String[] bingUrls = intl
                        ? new String[]{
                            "https://www.bing.com/search?q=" + URLEncoder.encode(q, "UTF-8") + "&count=" + Math.max(10, cap + 4) + "&ensearch=1&setlang=en" + bingFreshnessParam(freshness),
                            "https://cn.bing.com/search?q=" + URLEncoder.encode(q, "UTF-8") + "&count=" + Math.max(10, cap + 4) + "&ensearch=1" + bingFreshnessParam(freshness)
                        }
                        : new String[]{
                            "https://cn.bing.com/search?q=" + URLEncoder.encode(q, "UTF-8") + "&count=" + Math.max(10, cap + 4) + "&setlang=zh-Hans" + bingFreshnessParam(freshness)
                        };
                String acceptLang = intl ? "en-US,en;q=0.9,zh-CN;q=0.6" : "zh-CN,zh;q=0.9,en;q=0.8";
                Pattern blockP = Pattern.compile("(?is)<li[^>]*class=\"[^\"]*b_algo[^\"]*\"[^>]*>(.*?)</li>");
                Pattern linkP = Pattern.compile("(?is)<h2[^>]*>\\s*<a[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>");
                for (int bi = 0; bi < bingUrls.length && results.length() == 0; bi++) {
                    try {
                        String html = httpGetText(ctx, bingUrls[bi], DESKTOP_UA, acceptLang, 12000);
                        Matcher bm = blockP.matcher(html);
                        Set<String> seen = new HashSet<String>();
                        List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
                        int rawParsed = 0;
                        int idx = 0;
                        while (bm.find()) {
                            String blk = bm.group(1);
                            Matcher lm = linkP.matcher(blk);
                            if (!lm.find()) continue;
                            String u = unwrapBingRedirect(lm.group(1));
                            if (!MirrorNativeKit.isHttpOrHttpsUrl(u) || seen.contains(u)) continue;
                            seen.add(u);
                            rawParsed++;
                            String title = stripTagsClean(lm.group(2));
                            String snippet = extractBingSnippet(blk);
                            ScoredSearchItem sc = evaluateSearchCandidate(q, prof, title, snippet, u, idx++);
                            if (sc != null) cands.add(sc);
                        }
                        // 关键防护：Bing 对 Java TLS 反爬会返回 200 OK 的随机缓存页（如亚马逊），命中率 <25% 整页作废！
                        boolean poisonedBing = rawParsed >= 3 && (cands.size() * 4 < rawParsed);
                        if (poisonedBing) {
                            attempted.append("bing反爬返回无关缓存已拦截 ");
                            continue;
                        }
                        rankAndAppendCandidates(cands, cap, minRelScore, results);
                        if (results.length() > 0) engine = intl && bi == 0 ? "bing-global" : "bing";
                    } catch (Exception ebing) {
                        if (bi == bingUrls.length - 1) attempted.append("bing请求失败(").append(ebing instanceof SocketTimeoutException ? "超时" : ebing.getClass().getSimpleName()).append(") ");
                    }
                }
            }

            if (results.length() == 0 && attempted.indexOf("bing请求失败") < 0) attempted.append("bing无高相关结果 ");

            // 6) Wikipedia API fallback — 仅限纯百科概念词且必须通过硬核实体门控与高分阈值
            if (results.length() == 0 && isEncyclopedicQuery(q)) {
                try {
                    String wikiHost = intl ? "en.wikipedia.org" : "zh.wikipedia.org";
                    String api = "https://" + wikiHost + "/w/api.php?action=query&list=search&srsearch="
                            + URLEncoder.encode(q, "UTF-8") + "&utf8=1&format=json&srlimit=" + cap;
                    String jsonTxt = httpGetText(ctx, api, DESKTOP_UA, intl ? "en-US,en;q=0.9" : "zh-CN,zh;q=0.9", 10000);
                    JSONObject j = new JSONObject(jsonTxt);
                    JSONArray sArr = j.optJSONObject("query") != null ? j.optJSONObject("query").optJSONArray("search") : null;
                    if (sArr != null) {
                        List<ScoredSearchItem> cands = new ArrayList<ScoredSearchItem>();
                        for (int i = 0; i < sArr.length(); i++) {
                            JSONObject it = sArr.optJSONObject(i); if (it == null) continue;
                            String t = it.optString("title", "");
                            if (t.length() == 0) continue;
                            String u = "https://" + wikiHost + "/wiki/" + URLEncoder.encode(t.replace(' ', '_'), "UTF-8");
                            String sn = stripTagsClean(it.optString("snippet", ""));
                            ScoredSearchItem sc = evaluateSearchCandidate(q, prof, t, sn, u, i);
                            if (sc != null) cands.add(sc);
                        }
                        rankAndAppendCandidates(cands, cap, 0.45, results);
                        if (results.length() > 0) engine = "wikipedia";
                    }
                } catch (Exception ignored) {}
            }

            out.put("ok", results.length() > 0);
            out.put("engine", engine);
            String failedSources = attempted.toString().trim();
            boolean degraded = failedSources.length() > 0 || "wikipedia".equals(engine);
            out.put("degraded", degraded);
            if (results.length() > 0 && degraded) {
                out.put("sourceNote", "搜索源已降级：" + (failedSources.length() > 0 ? (failedSources + "，") : "")
                        + "实际来源 " + engine + ("wikipedia".equals(engine) ? "（仅百科词条参考，非实时网页）" : ""));
            } else if (results.length() == 0) {
                out.put("sourceNote", "未命中高相关实时网页（" + (failedSources.length() > 0 ? failedSources : "无匹配结果") + "）");
            } else {
                out.put("sourceNote", "");
            }
            out.put("query", q);
            out.put("count", results.length());
            out.put("results", results);
            if (results.length() == 0) out.put("error", "未检索到高相关实时网页，请精简关键词、更换英文原词或使用 fetch_url 直读");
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
            String html = httpGetText(ctx, url.trim(), (webUa != null && webUa.length() > 0) ? webUa : DESKTOP_UA, "zh-CN,zh;q=0.9,en;q=0.8", 16000);
            String title = "";
            Matcher tm = Pattern.compile("(?is)<title[^>]*>(.*?)</title>").matcher(html);
            if (tm.find()) title = stripTagsClean(tm.group(1));
            String clean = extractMainHtmlFragment(html);
            if (clean.length() < 120) clean = stripTagsClean(html, false);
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
            boolean intlImg = isInternationalOrTechQuery(q, "auto");
            JSONArray images = new JSONArray();
            String engine = "";

            // 1) Bing Images Async HTML (英文/国际词优先 www.bing.com，中文词走 cn.bing.com)
            try {
                String imgHost = intlImg ? "https://www.bing.com/images/async?q=" : "https://cn.bing.com/images/async?q=";
                String html = httpGetText(ctx,
                        imgHost + URLEncoder.encode(q, "UTF-8") + "&first=1&count=" + Math.max(12, cap * 2) + "&mmasync=1",
                        DESKTOP_UA, intlImg ? "en-US,en;q=0.9,zh-CN;q=0.6" : "zh-CN,zh;q=0.9,en;q=0.8", 14000);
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

    private static boolean isImageFileForAttach(String lowName, String mime) {
        if (lowName != null && (lowName.endsWith(".svg") || lowName.endsWith(".svgz"))) return false;
        if (mime != null && mime.toLowerCase(Locale.US).startsWith("image/")) {
            return !mime.toLowerCase(Locale.US).contains("svg");
        }
        if (lowName == null) return false;
        return lowName.endsWith(".png") || lowName.endsWith(".jpg") || lowName.endsWith(".jpeg")
                || lowName.endsWith(".webp") || lowName.endsWith(".gif") || lowName.endsWith(".bmp")
                || lowName.endsWith(".heic") || lowName.endsWith(".heif") || lowName.endsWith(".avif");
    }

    private static boolean looksLikeBinarySample(byte[] data, int len) {
        if (data == null || len <= 0) return false;
        int check = Math.min(len, 8192);
        int ctrl = 0;
        for (int i = 0; i < check; i++) {
            int b = data[i] & 0xFF;
            if (b == 0) return true;
            if (b < 0x09 || (b > 0x0D && b < 0x20)) ctrl++;
        }
        return check >= 32 && ((ctrl * 100) / check) > 20;
    }

    private static String bytesToHex(byte[] bytes, int maxLen) {
        if (bytes == null || bytes.length == 0) return "";
        int n = Math.min(bytes.length, maxLen);
        StringBuilder sb = new StringBuilder(n * 2);
        for (int i = 0; i < n; i++) {
            int v = bytes[i] & 0xFF;
            sb.append("0123456789abcdef".charAt(v >>> 4));
            sb.append("0123456789abcdef".charAt(v & 0x0F));
        }
        return sb.toString();
    }

    private static String formatBytesBriefJava(long sz) {
        if (sz < 0) return "未知大小";
        if (sz < 1024L) return sz + " B";
        if (sz < 1024L * 1024L) return String.format(Locale.US, "%.1f KB", sz / 1024.0);
        return String.format(Locale.US, "%.2f MB", sz / (1024.0 * 1024.0));
    }

    private static String inspectZipPreviewText(File zipFile, boolean extractSmallText) {
        StringBuilder sb = new StringBuilder();
        ZipInputStream zis = null;
        try {
            zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile), 16384));
            ZipEntry ze;
            int totalEntries = 0;
            int listed = 0;
            int previewedFiles = 0;
            int previewChars = 0;
            StringBuilder listSb = new StringBuilder();
            StringBuilder textSb = new StringBuilder();
            long zipDeadline = System.currentTimeMillis() + 5000L;
            while ((ze = zis.getNextEntry()) != null) {
                if (System.currentTimeMillis() > zipDeadline) break;
                totalEntries++;
                String en = ze.getName();
                if (en != null && !ze.isDirectory() && listed < 50) {
                    listed++;
                    listSb.append("  - ").append(en);
                    if (ze.getSize() >= 0) listSb.append(" (").append(formatBytesBriefJava(ze.getSize())).append(")");
                    listSb.append('\n');
                }
                if (extractSmallText && en != null && !ze.isDirectory()
                        && !isBinaryFileName(en) && previewedFiles < 5 && previewChars < 16000) {
                    byte[] raw = readZipEntryBytesLimited(zis, 12288);
                    if (raw.length > 0 && !looksLikeBinarySample(raw, raw.length)) {
                        String txt = new String(raw, "UTF-8");
                        if (txt.length() > 4000) txt = txt.substring(0, 4000) + "\n...[截断]";
                        textSb.append("\n--- 压缩包内文件: ").append(en).append(" ---\n").append(txt).append('\n');
                        previewedFiles++;
                        previewChars += txt.length();
                    }
                }
                if (ze.getSize() > 64L * 1024L * 1024L || System.currentTimeMillis() > zipDeadline) break;
                zis.closeEntry();
                if (totalEntries >= 500) break;
            }
            sb.append("压缩包内含 ").append(totalEntries).append(totalEntries >= 500 ? "+ 个条目" : " 个条目");
            if (listSb.length() > 0) {
                sb.append("，目录清单：\n").append(listSb);
            }
            if (textSb.length() > 0) {
                sb.append(textSb);
            }
        } catch (Exception ignored) {
        } finally {
            if (zis != null) try { zis.close(); } catch (Exception ignored) {}
        }
        return sb.toString().trim();
    }

    private static byte[] readZipEntryBytesLimited(ZipInputStream zis, int maxBytes) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        int total = 0;
        while ((n = zis.read(buf)) != -1) {
            int allow = Math.min(n, maxBytes - total);
            if (allow > 0) {
                bos.write(buf, 0, allow);
                total += allow;
            }
            if (total >= maxBytes) break;
        }
        return bos.toByteArray();
    }

    private static JSONObject saveAnyBinaryAttachToWorkspace(Context ctx, ContentResolver cr, Uri uri, String wsId, String name, String mime, long reportedSize) throws Exception {
        String targetWsId = DEFAULT_WS_ID;
        if (wsId != null && wsId.trim().length() > 0) {
            JSONObject meta = findWorkspaceMeta(ctx, wsId.trim());
            if (meta != null && "local".equals(meta.optString("kind", ""))) {
                targetWsId = wsId.trim();
            }
        }
        if (DEFAULT_WS_ID.equals(targetWsId)) {
            ensureDefaultWorkstation(ctx);
        }
        File wsRoot = getPrivateWsDir(ctx, targetWsId);
        File upDir = new File(wsRoot, "uploads");
        if (!upDir.exists()) upDir.mkdirs();

        String safeName = sanitizeDownloadName(name, ".bin");
        File dst = allocateUniqueFile(upDir, safeName);
        safeName = dst.getName();

        long maxBinBytes = 32L * 1024L * 1024L;
        InputStream is = cr.openInputStream(uri);
        if (is == null) throw new Exception("无法打开所选文件");
        MessageDigest sha = null;
        try { sha = MessageDigest.getInstance("SHA-256"); } catch (Exception ignored) {}
        ByteArrayOutputStream headBos = new ByteArrayOutputStream();
        long savedBytes = 0L;
        boolean truncated = false;
        FileOutputStream fos = new FileOutputStream(dst);
        try {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) != -1) {
                if (savedBytes + n > maxBinBytes) {
                    int allow = (int) Math.max(0L, maxBinBytes - savedBytes);
                    if (allow > 0) {
                        fos.write(buf, 0, allow);
                        if (sha != null) sha.update(buf, 0, allow);
                        if (headBos.size() < 32) headBos.write(buf, 0, Math.min(allow, 32 - headBos.size()));
                        savedBytes += allow;
                    }
                    truncated = true;
                    break;
                }
                fos.write(buf, 0, n);
                if (sha != null) sha.update(buf, 0, n);
                if (headBos.size() < 32) headBos.write(buf, 0, Math.min(n, 32 - headBos.size()));
                savedBytes += n;
            }
            fos.flush();
        } finally {
            try { fos.close(); } catch (Exception ignored) {}
            try { is.close(); } catch (Exception ignored) {}
        }

        String relPath = "uploads/" + safeName;
        String effMime = (mime != null && mime.trim().length() > 0) ? mime.trim() : guessMimeByExt(safeName);
        String shaHex = sha != null ? bytesToHex(sha.digest(), 32) : "";
        byte[] headBytes = headBos.toByteArray();
        String headHex = bytesToHex(headBytes, 24);
        String lowName = safeName.toLowerCase(Locale.US);
        boolean isPkZip = headBytes.length >= 4 && headBytes[0] == 0x50 && headBytes[1] == 0x4B
                && (headBytes[2] == 0x03 || headBytes[2] == 0x05);
        boolean isZipLike = isPkZip && (lowName.endsWith(".zip") || lowName.endsWith(".jar") || lowName.endsWith(".apk") || lowName.endsWith(".epub"));

        StringBuilder summary = new StringBuilder();
        summary.append("文件名: ").append(name)
                .append("\n工作区路径: ").append(relPath)
                // P1-20: never send local absolute path to model; relative wsPath only
                .append("\n大小: ").append(formatBytesBriefJava(savedBytes))
                .append(truncated ? "（已截断至 32MB 上限）" : "")
                .append("\n类型: ").append(effMime);
        if (shaHex.length() > 0) summary.append("\nSHA-256: ").append(shaHex);
        if (headHex.length() > 0) summary.append("\n文件头(Hex): ").append(headHex);
        if (isZipLike) {
            String zipInfo = inspectZipPreviewText(dst, !lowName.endsWith(".apk"));
            if (zipInfo.length() > 0) {
                summary.append("\n\n").append(zipInfo);
            }
        }

        JSONObject item = new JSONObject();
        item.put("ok", true);
        item.put("isBinary", true);
        item.put("name", name);
        item.put("wsPath", relPath);
        item.put("wsId", targetWsId);
        item.put("mime", effMime);
        item.put("docType", isZipLike ? "zip" : "binary");
        item.put("size", reportedSize >= 0 ? reportedSize : savedBytes);
        item.put("lines", 0);
        item.put("truncated", truncated);
        item.put("content", summary.toString());
        return item;
    }

    public static JSONObject readAttachUri(Context ctx, Uri uri) {
        return readAttachUri(ctx, uri, null);
    }

    public static JSONObject readAttachUri(Context ctx, Uri uri, String wsId) {
        JSONObject item = new JSONObject();
        try {
            ContentResolver cr = ctx.getContentResolver();
            String name = "file.bin";
            long size = -1L;
            String mime = null;
            try { mime = cr.getType(uri); } catch (Exception ignored) {}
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

            // 1) 图片文件自动转入视觉识图通道
            if (isImageFileForAttach(lowName, mime)) {
                JSONObject imgRes = readImageAttachUri(ctx, uri);
                if (imgRes != null && imgRes.optBoolean("ok", false)) {
                    JSONArray imgs = imgRes.optJSONArray("items");
                    if (imgs != null && imgs.length() > 0) {
                        item.put("ok", true);
                        item.put("isImages", true);
                        item.put("name", name);
                        item.put("size", size >= 0 ? size : 0);
                        item.put("images", imgs);
                        return item;
                    }
                }
            }

            // 2) Office 文档（Word / Excel / PPT）直接提取正文
            if (lowName.endsWith(".docx") || lowName.endsWith(".xlsx") || lowName.endsWith(".pptx")) {
                try {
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
                } catch (Exception ignoredOffice) {
                    // 解析失败则无缝兜底按二进制附件存入工作区，绝不报错拦住用户
                    return saveAnyBinaryAttachToWorkspace(ctx, cr, uri, wsId, name, mime, size);
                }
            }

            // 3) PDF 自动转清晰页图进入视觉分析（若加密或渲染失败则自动兜底直存工作区）
            if (lowName.endsWith(".pdf") || "application/pdf".equalsIgnoreCase(mime)) {
                JSONObject pdfRes = renderPdfUriAsAttachments(ctx, cr, uri, name, size);
                if (pdfRes != null && pdfRes.optBoolean("ok", false)) {
                    return pdfRes;
                }
                return saveAnyBinaryAttachToWorkspace(ctx, cr, uri, wsId, name, mime, size);
            }

            // 4) 已知二进制后缀直接保存到工作区 uploads/ 并附带摘要/ZIP清单
            if (isBinaryFileName(name)) {
                return saveAnyBinaryAttachToWorkspace(ctx, cr, uri, wsId, name, mime, size);
            }

            // 5) 先读入缓冲并嗅探是否实为二进制文件（如无后缀或 .db/.bin/.dat/.doc）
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
            byte[] rawBytes = bos.toByteArray();
            if (looksLikeBinarySample(rawBytes, rawBytes.length)) {
                return saveAnyBinaryAttachToWorkspace(ctx, cr, uri, wsId, name, mime, size);
            }
            String content = new String(rawBytes, "UTF-8");
            int lineCount = content.length() == 0 ? 0 : content.split("\\r?\\n", -1).length;
            item.put("ok", true); item.put("name", name); item.put("size", size >= 0 ? size : rawBytes.length);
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

    private static String readZipEntryUtf8Limited(ZipInputStream zis, int maxBytes, long[] totalBudgetRemaining, long deadlineMs) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        while ((n = zis.read(buf)) != -1) {
            if (System.currentTimeMillis() > deadlineMs) throw new Exception("文档解析超时，已中止");
            totalBudgetRemaining[0] -= n;
            if (totalBudgetRemaining[0] < 0) throw new Exception("文档解压总体积超过 24MB 安全上限");
            if (total + n > maxBytes) {
                int allow = Math.max(0, maxBytes - total);
                if (allow > 0) bos.write(buf, 0, allow);
                throw new Exception("文档单个内容节超过体积上限，已终止解析");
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
        long[] budget = new long[]{24L * 1024L * 1024L};
        long deadlineMs = System.currentTimeMillis() + 6000L;
        int entryCnt = 0;
        final int MAX_OFFICE_ENTRIES = 500;
        try {
            if (lowName.endsWith(".docx")) {
                String docXml = null;
                TreeMap<String, String> extras = new TreeMap<String, String>();
                ZipEntry ze;
                while ((ze = zis.getNextEntry()) != null) {
                    if (++entryCnt > MAX_OFFICE_ENTRIES) throw new Exception("Word 文档内部条目数超限");
                    if (System.currentTimeMillis() > deadlineMs) throw new Exception("Word 文档解析超时");
                    String en = ze.getName();
                    if ("word/document.xml".equals(en)) {
                        docXml = readZipEntryUtf8Limited(zis, 4 * 1024 * 1024, budget, deadlineMs);
                    } else if (en != null && (en.startsWith("word/header") || en.startsWith("word/footer")) && en.endsWith(".xml") && extras.size() < 16) {
                        extras.put(en, readZipEntryUtf8Limited(zis, 256 * 1024, budget, deadlineMs));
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
                    if (++entryCnt > MAX_OFFICE_ENTRIES) throw new Exception("Excel 文档内部条目数超限");
                    if (System.currentTimeMillis() > deadlineMs) throw new Exception("Excel 文档解析超时");
                    String en = ze.getName();
                    if ("xl/sharedStrings.xml".equals(en)) {
                        sharedXml = readZipEntryUtf8Limited(zis, 4 * 1024 * 1024, budget, deadlineMs);
                    } else if (en != null && en.startsWith("xl/worksheets/sheet") && en.endsWith(".xml")) {
                        int idx = trailingNumber(en);
                        if (sheets.size() < 6) sheets.put(idx, readZipEntryUtf8Limited(zis, 3 * 1024 * 1024, budget, deadlineMs));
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
                    if (++entryCnt > MAX_OFFICE_ENTRIES) throw new Exception("PPT 文档内部条目数超限");
                    if (System.currentTimeMillis() > deadlineMs) throw new Exception("PPT 文档解析超时");
                    String en = ze.getName();
                    if (en != null && en.startsWith("ppt/slides/slide") && en.endsWith(".xml")) {
                        int idx = trailingNumber(en);
                        if (slides.size() < 40) slides.put(idx, readZipEntryUtf8Limited(zis, 512 * 1024, budget, deadlineMs));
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
        synchronized (WS_LOCK) { return readIndexArr(ctx).toString(); }
    }

    private static JSONArray readIndexArr(Context ctx) {
        try {
            android.content.SharedPreferences sp = MirrorNativeKit.nativePrefs(ctx);
            String dec = MirrorNativeKit.decryptAndMigratePref(ctx, sp, KEY_WS_INDEX,
                    sp.getString(KEY_WS_INDEX, "[]"));
            return new JSONArray(dec == null ? "[]" : dec);
        } catch (Exception e) { return new JSONArray(); }
    }

    private static void saveIndexArr(Context ctx, JSONArray arr) {
        try {
            MirrorNativeKit.nativePrefs(ctx).edit()
                    .putString(KEY_WS_INDEX, MirrorNativeKit.encryptPrefValue(ctx, arr.toString()))
                    .apply();
        } catch (Exception ignored) {}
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
                DELETED_WS_IDS.remove(DEFAULT_WS_ID);
                WS_ARCHIVE_GEN.put(DEFAULT_WS_ID, WS_ARCHIVE_GEN_SEQ.incrementAndGet());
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
                String safeNew = sanitizeId(id);
                DELETED_WS_IDS.remove(safeNew);
                WS_ARCHIVE_GEN.put(safeNew, WS_ARCHIVE_GEN_SEQ.incrementAndGet());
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
                String safeSaf = sanitizeId(id);
                DELETED_WS_IDS.remove(safeSaf);
                WS_ARCHIVE_GEN.put(safeSaf, WS_ARCHIVE_GEN_SEQ.incrementAndGet());
                out.put("ok", true); out.put("workspace", meta);
            } catch (Exception e) {
                try { out.put("ok", false); out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
            }
        }
        return out;
    }

    private static boolean isWorkspaceActiveLocked(Context ctx, String wsId, String safeId) {
        if (DEFAULT_WS_ID.equals(safeId)) return true;
        JSONArray arr = readIndexArr(ctx);
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            String oid = o.optString("id", "");
            if (oid.equals(wsId) || sanitizeId(oid).equals(safeId)) return true;
        }
        return false;
    }

    public static void markWorkspaceDeletedTombstone(String wsId) {
        if (wsId == null || wsId.trim().length() == 0) return;
        String safe = sanitizeId(wsId);
        if (DEFAULT_WS_ID.equals(safe)) return;
        synchronized (WS_LOCK) { DELETED_WS_IDS.add(safe); WS_ARCHIVE_GEN.put(safe, WS_ARCHIVE_GEN_SEQ.incrementAndGet()); }
    }

    public static long captureWorkspaceArchiveToken(Context ctx, String wsId) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0) return -1L;
        String safe = sanitizeId(wsId);
        synchronized (WS_LOCK) {
            if (DELETED_WS_IDS.contains(safe)) return -1L;
            if (!isWorkspaceActiveLocked(ctx, wsId, safe)) return -1L;
            Long cur = WS_ARCHIVE_GEN.get(safe);
            if (cur == null) { cur = WS_ARCHIVE_GEN_SEQ.incrementAndGet(); WS_ARCHIVE_GEN.put(safe, cur); }
            return cur.longValue();
        }
    }

    public static JSONObject deleteWorkspace(Context ctx, String wsId) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                String safe = sanitizeId(wsId);
                if (DEFAULT_WS_ID.equals(safe)) throw new Exception("默认工作区不可删除");
                DELETED_WS_IDS.add(safe);
                WS_ARCHIVE_GEN.put(safe, WS_ARCHIVE_GEN_SEQ.incrementAndGet());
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
                    String normZipEntry = name.replace('\\', '/');
                    String[] zSegs = normZipEntry.split("/");
                    if (zSegs.length > 32) throw new Exception("安全拦截：ZIP 目录嵌套深度超限 (>32)");
                    boolean forbiddenZipSeg = false;
                    for (String zs : zSegs) {
                        if ("..".equals(zs)) throw new Exception("安全拦截：ZIP 含上级路径片段 " + name);
                        if (SNAPSHOT_DIR_NAME.equalsIgnoreCase(zs) || ".git".equalsIgnoreCase(zs)
                                || ".hg".equalsIgnoreCase(zs) || ".svn".equalsIgnoreCase(zs)) {
                            forbiddenZipSeg = true;
                            break;
                        }
                    }
                    if (forbiddenZipSeg) { zis.closeEntry(); continue; }
                    File dst = new File(targetDir, normZipEntry);
                    String canonDst = dst.getCanonicalPath();
                    if (!canonDst.startsWith(canonicalRoot) && !canonDst.equals(targetDir.getCanonicalPath())) {
                        throw new Exception("安全拦截：ZIP 含越权路径 " + name);
                    }
                    if (++fileCount > MAX_ZIP_IMPORT_FILES) throw new Exception("ZIP 内条目数量超过上限 (" + MAX_ZIP_IMPORT_FILES + ")");
                    if (ze.isDirectory()) { if (!dst.exists()) dst.mkdirs(); }
                    else {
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
            synchronized (WS_LOCK) {
                JSONArray arr = readIndexArr(ctx); arr.put(meta); saveIndexArr(ctx, arr);
                String safeZip = sanitizeId(id);
                DELETED_WS_IDS.remove(safeZip);
                WS_ARCHIVE_GEN.put(safeZip, WS_ARCHIVE_GEN_SEQ.incrementAndGet());
            }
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
                zipSafDir(ctx.getContentResolver(), treeUri, DocumentsContract.getTreeDocumentId(treeUri), "", zos, 0, new int[]{0});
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

    private static void zipSafDir(ContentResolver cr, Uri treeUri, String parentDocId, String prefix, ZipOutputStream zos, int depth, int[] fileCounter) throws Exception {
        if (depth > 32 || fileCounter[0] >= MAX_ZIP_IMPORT_FILES) return;
        Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId), new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE
        }, null, null, null);
        if (c == null) return;
        byte[] buf = new byte[8192];
        try {
            while (c.moveToNext()) {
                if (fileCounter[0] >= MAX_ZIP_IMPORT_FILES) break;
                String docId = c.getString(0), name = c.getString(1), mime = c.getString(2);
                if (name == null || name.length() == 0) continue;
                String rel = prefix.length() == 0 ? name : (prefix + "/" + name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (SNAPSHOT_DIR_NAME.equals(name) || ".git".equals(name)) continue;
                    zipSafDir(cr, treeUri, docId, rel, zos, depth + 1, fileCounter);
                } else {
                    fileCounter[0]++;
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
            if (patStr.length() > 256) throw new Exception("Glob 模式过长（上限 256 字符）");
            int ddIdx = 0, ddCnt = 0;
            while ((ddIdx = patStr.indexOf("**", ddIdx)) >= 0) { ddCnt++; ddIdx += 2; }
            if (ddCnt > 2 || patStr.contains("***")) throw new Exception("安全拦截：Glob 含过多递归通配符");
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
        } catch (Throwable e) {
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
            if (isRegex) {
                if (query.length() > 512) throw new Exception("正则表达式过长（上限 512 字符）");
                if (Pattern.compile("\\([^()]*[+*][^()]*\\)[+*?{]").matcher(query).find()
                        || Pattern.compile("\\([^()]*\\|[^()]*\\)[+*]{1,}").matcher(query).find()
                        || Pattern.compile("\\(\\([^()]*[+*][^()]*\\)[^()]*\\)[+*?{]").matcher(query).find()
                        || Pattern.compile("[+*]\\)[+*?{]").matcher(query).find()
                        || query.contains(".*.*") || query.contains(".+.+")) {
                    throw new Exception("安全拦截：正则表达式存在高回溯风险（ReDoS），请简化模式或关闭正则");
                }
            }
            Pattern pat = isRegex ? Pattern.compile(query, Pattern.CASE_INSENSITIVE) : null;
            String qLow = query.toLowerCase(Locale.US);
            long deadlineMs = System.currentTimeMillis() + 4500L;
            boolean timedOut = false;
            JSONObject listing = listFiles(ctx, wsId, "", 1500);
            if (!listing.optBoolean("ok", false)) return listing;
            JSONArray files = listing.optJSONArray("files");
            JSONArray hits = new JSONArray();
            if (files != null) {
                for (int i = 0; i < files.length() && hits.length() < cap; i++) {
                    if (System.currentTimeMillis() > deadlineMs) { timedOut = true; break; }
                    JSONObject fObj = files.optJSONObject(i);
                    if (fObj == null || fObj.optBoolean("binary", false)) continue;
                    if (fObj.optLong("size", 0L) > 2L * 1024L * 1024L) continue;
                    String rel = fObj.optString("path", "");
                    String content = readWholeTextInternal(ctx, wsId, rel);
                    if (content == null) continue;
                    String[] lines = content.split("\\r?\\n", -1);
                    for (int ln = 0; ln < lines.length && hits.length() < cap; ln++) {
                        if ((ln & 63) == 0 && System.currentTimeMillis() > deadlineMs) { timedOut = true; break; }
                        String line = lines[ln];
                        String scanLine = (pat != null && line.length() > 4096) ? line.substring(0, 4096) : line;
                        boolean matched = pat != null ? pat.matcher(scanLine).find() : line.toLowerCase(Locale.US).contains(qLow);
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
            out.put("ok", true); out.put("hits", hits); out.put("count", hits.length()); out.put("truncated", hits.length() >= cap || timedOut);
        } catch (Throwable e) {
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
            boolean useCrlf = oldText.contains("\r\n");
            String normOld = oldText.replace("\r\n", "\n");
            String normNeedle = searchStr.replace("\r\n", "\n");
            String normRep = rep.replace("\r\n", "\n");
            if (!normOld.contains(normNeedle)) throw new Exception("未在 " + norm + " 中找到精确匹配的 SEARCH 片段，请先 read_file 核对行内容");
            int occurrences = countOccurrences(normOld, normNeedle);
            if (occurrences > 1 && !replaceAll) throw new Exception("在 " + norm + " 中匹配到 " + occurrences + " 处相同片段，请补充更多上下文行以精确定位");
            String updatedNorm = replaceAll ? normOld.replace(normNeedle, normRep) : replaceFirstLiteral(normOld, normNeedle, normRep);
            String updated = useCrlf ? updatedNorm.replace("\n", "\r\n") : updatedNorm;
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
        synchronized (WS_LOCK) {
        JSONObject out = new JSONObject();
        try {
            if (snapshotId == null || snapshotId.trim().length() == 0) throw new Exception("快照 ID 不能为空");
            File snapDir = getSnapshotDir(ctx, wsId, snapshotId);
            File manifestFile = new File(snapDir, "manifest.json");
            if (!manifestFile.exists()) throw new Exception("未找到对应修改快照，无法撤回");
            JSONObject manifest = new JSONObject(readFileBytesUtf8(manifestFile));
            JSONArray entries = manifest.optJSONArray("entries");
            int restored = 0;
            int totalEntries = 0;
            JSONArray remainingEntries = new JSONArray();
            JSONArray failedErrors = new JSONArray();
            if (entries != null) {
                for (int i = entries.length() - 1; i >= 0; i--) {
                    JSONObject ent = entries.optJSONObject(i); if (ent == null) continue;
                    String path = ent.optString("path", ""); boolean existed = ent.optBoolean("existed", false); String blobName = ent.optString("blob", "");
                    if (path.length() == 0) continue;
                    totalEntries++;
                    try {
                        String safeRel = normalizeRelPath(path);
                        if (safeRel.length() == 0) throw new Exception("快照目标路径非法: " + path);
                        if (existed) {
                            if (blobName == null || blobName.length() == 0
                                    || blobName.contains("/") || blobName.contains("\\") || blobName.contains("..")) {
                                throw new Exception("安全拦截：快照备份路径非法");
                            }
                            File blob = new File(snapDir, blobName);
                            String canonSnap = snapDir.getCanonicalPath() + File.separator;
                            String canonBlob = blob.getCanonicalPath();
                            if (!canonBlob.startsWith(canonSnap)) {
                                throw new Exception("安全拦截：快照备份文件越界");
                            }
                            if (!blob.exists() || !blob.isFile()) {
                                throw new Exception("备份文件缺失: " + safeRel);
                            }
                            String origData = readFileBytesUtf8(blob);
                            writeWholeTextInternal(ctx, wsId, safeRel, origData);
                            restored++;
                        } else {
                            deleteFileInternal(ctx, wsId, safeRel);
                            restored++;
                        }
                    } catch (Exception itemEx) {
                        remainingEntries.put(ent);
                        failedErrors.put(path + ": " + (itemEx.getMessage() != null ? itemEx.getMessage() : String.valueOf(itemEx)));
                    }
                }
            }
            if (totalEntries == 0) {
                throw new Exception("快照清单为空，无可撤回记录");
            }
            if (failedErrors.length() == 0) {
                deleteRecursive(snapDir);
                out.put("ok", true);
                out.put("restored", restored);
                out.put("total", totalEntries);
                out.put("failedCount", 0);
            } else {
                try {
                    JSONArray reversedRem = new JSONArray();
                    for (int ri = remainingEntries.length() - 1; ri >= 0; ri--) reversedRem.put(remainingEntries.get(ri));
                    manifest.put("entries", reversedRem);
                    writeFileBytesUtf8(manifestFile, manifest.toString());
                } catch (Exception ignoredKeep) {}
                out.put("ok", false);
                out.put("restored", restored);
                out.put("total", totalEntries);
                out.put("failedCount", failedErrors.length());
                out.put("errors", failedErrors);
                out.put("error", (restored > 0 ? ("部分撤回失败（已恢复 " + restored + "/" + totalEntries + " 项）：") : "撤回失败：") + failedErrors.optString(0, "文件恢复出错"));
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
        }
    }

    private static File getSnapshotDir(Context ctx, String wsId, String snapshotId) throws Exception {
        JSONObject meta = findWorkspaceMeta(ctx, wsId);
        if (meta == null) throw new Exception("工作区不存在");
        String sid = snapshotId == null ? "" : snapshotId.trim();
        if (sid.length() < 2 || sid.length() > 80 || !sid.matches("^[A-Za-z0-9_\\-]+$")) {
            throw new Exception("安全拦截：快照 ID 格式非法");
        }
        File base = "local".equals(meta.optString("kind", "")) ? new File(getPrivateWsDir(ctx, wsId), SNAPSHOT_DIR_NAME) : getSafSnapshotsRoot(ctx, wsId);
        File dir = new File(base, sid);
        String canonBase = base.getCanonicalPath() + File.separator;
        if (!dir.getCanonicalPath().startsWith(canonBase)) {
            throw new Exception("安全拦截：快照目录越界");
        }
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static void recordSnapshotBeforeChange(Context ctx, String wsId, String snapshotId, String relPath, boolean existed, String oldText) throws Exception {
        synchronized (WS_LOCK) {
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
        File parent = f.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        File tmp = new File(parent != null ? parent : f.getAbsoluteFile().getParentFile(),
                "." + f.getName() + ".tmp." + System.nanoTime());
        FileOutputStream fos = new FileOutputStream(tmp);
        try {
            fos.write(s.getBytes("UTF-8"));
            fos.flush();
            try { fos.getFD().sync(); } catch (Exception ignoredSync) {}
        } catch (Exception e) {
            try { fos.close(); } catch (Exception ignored) {}
            try { tmp.delete(); } catch (Exception ignored) {}
            throw e;
        }
        fos.close();
        if (!tmp.renameTo(f)) {
            FileOutputStream fallback = new FileOutputStream(f);
            try { fallback.write(s.getBytes("UTF-8")); fallback.flush(); }
            finally {
                try { fallback.close(); } catch (Exception ignored) {}
                try { tmp.delete(); } catch (Exception ignored) {}
            }
        }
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

    private static String connectorOriginVaultKey(String provider) {
        return connectorVaultKey(provider) + ":origin";
    }

    public static void saveConnectorToken(Context ctx, String provider, String token) {
        saveConnectorToken(ctx, provider, token, "");
    }

    public static void saveConnectorToken(Context ctx, String provider, String token, String boundBaseUrl) {
        String k = connectorVaultKey(provider);
        String okKey = connectorOriginVaultKey(provider);
        if (token == null || token.trim().length() == 0) {
            MirrorNativeKit.vaultRemove(ctx, k);
            MirrorNativeKit.vaultRemove(ctx, okKey);
        } else {
            MirrorNativeKit.vaultWrite(ctx, k, token.trim());
            String p = provider == null ? "" : provider.trim().toLowerCase(Locale.US);
            String orig = "";
            if ("github".equals(p)) orig = "https://api.github.com";
            else if ("gitee".equals(p)) orig = "https://gitee.com";
            else if (boundBaseUrl != null && boundBaseUrl.trim().length() > 0) orig = MirrorNativeKit.originOfUrl(boundBaseUrl.trim());
            if (orig.length() > 0) MirrorNativeKit.vaultWrite(ctx, okKey, orig);
            else MirrorNativeKit.vaultRemove(ctx, okKey);
        }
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
            else { if (effBase.length() == 0) throw new Exception("请先配置自定义连接器基址（Base URL）"); }
            String fullUrl, pClean = pathOrUrl == null ? "" : pathOrUrl.trim();
            if (MirrorNativeKit.isHttpOrHttpsUrl(pClean)) {
                if (!MirrorNativeKit.originOfUrl(effBase).equals(MirrorNativeKit.originOfUrl(pClean))) throw new Exception("连接器跨源请求已拦截");
                fullUrl = pClean;
            } else {
                if (!pClean.startsWith("/") && pClean.length() > 0) pClean = "/" + pClean;
                fullUrl = effBase + pClean;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(fullUrl) || !fullUrl.toLowerCase(Locale.US).startsWith("https://")) {
                throw new Exception("安全拦截：连接器接口仅允许使用 HTTPS 协议");
            }
            String reqUrl = fullUrl, m = (method == null || method.trim().length() == 0) ? "GET" : method.trim().toUpperCase(Locale.US);
            String origConnOrigin = MirrorNativeKit.originOfUrl(reqUrl);
            String boundConnOrigin = MirrorNativeKit.vaultRead(ctx, connectorOriginVaultKey(p));
            if (token != null && token.length() > 0) {
                if (boundConnOrigin != null && boundConnOrigin.length() > 0 && !boundConnOrigin.equalsIgnoreCase(origConnOrigin)) {
                    throw new Exception("安全拦截：连接器令牌已绑定源 (" + boundConnOrigin + ")，拒绝向其他源 (" + origConnOrigin + ") 发送");
                }
                if ((boundConnOrigin == null || boundConnOrigin.length() == 0) && origConnOrigin.length() > 0) {
                    if (!origConnOrigin.toLowerCase(Locale.US).startsWith("https://")) {
                        throw new Exception("安全拦截：拒绝将连接器令牌绑定到非 HTTPS 源");
                    }
                    MirrorNativeKit.vaultWrite(ctx, connectorOriginVaultKey(p), origConnOrigin);
                }
            }
            String curBody = body;
            int code = 0;
            for (int hop = 0; hop < 3; hop++) {
                conn = openPublicHttpConnection(ctx, reqUrl, 15000, 28000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(m);
                conn.setRequestProperty("Accept", "github".equals(p) ? "application/vnd.github+json" : "application/json");
                conn.setRequestProperty("User-Agent", (webUa != null && webUa.length() > 0) ? webUa : ("MirrorStation/" + MirrorNativeKit.getAppVersionName(ctx)));
                boolean sameConnOrig = origConnOrigin.length() > 0 && origConnOrigin.equals(MirrorNativeKit.originOfUrl(reqUrl));
                if (sameConnOrig) {
                    if ("github".equals(p)) { conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28"); if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token); }
                    else if ("gitlab".equals(p)) { if (token != null && token.length() > 0) conn.setRequestProperty("PRIVATE-TOKEN", token); }
                    else if ("gitea".equals(p)) { if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "token " + token); }
                    else { if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token); }
                }
                if (curBody != null && curBody.length() > 0 && !"GET".equals(m) && !"HEAD".equals(m)) {
                    conn.setDoOutput(true); conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    OutputStream os = conn.getOutputStream();
                    try { os.write(curBody.getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
                }
                code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) break;
                    String nextUrl = new URL(new URL(reqUrl), loc).toString();
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(nextUrl) || !origConnOrigin.equals(MirrorNativeKit.originOfUrl(nextUrl))) throw new SecurityException("连接器跨源重定向已拦截");
                    reqUrl = nextUrl;
                    if (code == 303 || ((code == 301 || code == 302) && "POST".equals(m))) { m = "GET"; curBody = null; }
                    continue;
                }
                break;
            }
            if (conn == null) throw new Exception("连接器重定向次数过多");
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
            try { res.put("ok", false); res.put("status", 0); res.put("error", MirrorNativeKit.redact(e.getMessage() != null ? e.getMessage() : String.valueOf(e))); } catch (Exception ignored) {}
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
        // 中途断连（SocketException: Connection abort/reset、Broken pipe 等）
        // 与建连失败同属网络类：JS 侧据此触发重试/续写/转移，不能漏判。
        StringBuilder sb = new StringBuilder();
        Throwable cur = e;
        for (int depth = 0; cur != null && depth < 6; depth++) {
            if (cur instanceof UnknownHostException
                    || cur instanceof ConnectException
                    || cur instanceof SocketException
                    || cur instanceof SocketTimeoutException
                    || cur instanceof InterruptedIOException
                    || cur instanceof EOFException
                    || cur instanceof SSLException) {
                return true;
            }
            sb.append(String.valueOf(cur)).append(' ');
            cur = cur.getCause();
        }
        String s = sb.toString().toLowerCase(Locale.US);
        return s.contains("unknownhost") || s.contains("enetunreach") || s.contains("ehostunreach")
                || s.contains("econnrefused") || s.contains("econnreset") || s.contains("econnaborted")
                || s.contains("connection abort") || s.contains("connection reset")
                || s.contains("connection closed") || s.contains("connection refused")
                || s.contains("broken pipe") || s.contains("socket")
                || s.contains("unexpected end of stream") || s.contains("premature")
                || s.contains("network is unreachable") || s.contains("network unreachable")
                || s.contains("failed to connect") || s.contains("timed out") || s.contains("dns");
    }

    public static JSONObject httpRequestFull(Context ctx, String url, String method,
                                             String headersJson, String body,
                                             int timeoutMs, String webUa) {
        return httpRequestFull(ctx, url, method, headersJson, body, timeoutMs, webUa, null);
    }

    public static JSONObject httpRequestFull(Context ctx, String url, String method,
                                             String headersJson, String body,
                                             int timeoutMs, String webUa, String reqId) {
        JSONObject out = new JSONObject();
        HttpURLConnection conn = null;
        InputStream is = null;
        FullHttpHandle fh = (reqId != null && reqId.length() > 0) ? new FullHttpHandle() : null;
        if (fh != null) ACTIVE_FULL_HTTP.put(reqId, fh);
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
                if (fh != null && fh.cancelled.get()) {
                    out.put("ok", false); out.put("status", 0); out.put("cancelled", true); out.put("error", "已停止");
                    return out;
                }
                boolean allowLan = (hop == 0 && isUserConfiguredStationUrl(ctx, curUrl));
                conn = openHttpConnectionWithPolicy(ctx, curUrl, 25000, effReadTimeout, allowLan);
                if (fh != null) {
                    fh.conn = conn;
                    if (fh.cancelled.get()) {
                        try { conn.disconnect(); } catch (Exception ignored) {}
                        out.put("ok", false); out.put("status", 0); out.put("cancelled", true); out.put("error", "已停止");
                        return out;
                    }
                }
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(25000);
                conn.setReadTimeout(effReadTimeout);
                conn.setRequestMethod(curMethod);
                conn.setRequestProperty("Connection", "close");
                boolean sameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(curUrl));
                boolean callerSetUa = false;
                if (parsedHeaders != null) {
                    Iterator<String> keys = parsedHeaders.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        String kl = k.toLowerCase(Locale.US);
                        if (!sameOrig && isSensitiveHeaderName(kl)) continue;
                        if ("user-agent".equals(kl)) callerSetUa = true;
                        conn.setRequestProperty(k, parsedHeaders.optString(k, ""));
                    }
                }
                if (!callerSetUa && webUa != null && webUa.length() > 0 && conn.getRequestProperty("User-Agent") == null) {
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
                    boolean nextSameOrig = origOrigin.length() > 0 && origOrigin.equals(MirrorNativeKit.originOfUrl(nextUrl));
                    if (!nextSameOrig && (status == 307 || status == 308)) {
                        throw new SecurityException("安全拦截：禁止跨源 307/308 转发请求体");
                    }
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
                while ((fh == null || !fh.cancelled.get()) && (n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_FULL_HTTP_BYTES) break;
                    bos.write(buf, 0, n);
                }
                if (fh != null && fh.cancelled.get()) {
                    out.put("ok", false); out.put("status", 0); out.put("cancelled", true); out.put("error", "已停止");
                    return out;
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
                boolean wasCancelled = (fh != null && fh.cancelled.get());
                out.put("ok", false);
                out.put("status", 0);
                if (wasCancelled) {
                    out.put("cancelled", true);
                    out.put("isNetworkErr", false);
                    out.put("error", "已停止");
                } else {
                    out.put("isNetworkErr", isNetworkThrowable(e));
                    out.put("error", MirrorNativeKit.redact(e.getMessage() != null ? e.getMessage() : String.valueOf(e)));
                }
            } catch (Exception ignored) {}
        } finally {
            if (fh != null && reqId != null) ACTIVE_FULL_HTTP.remove(reqId, fh);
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
                String encDraft = MirrorNativeKit.encryptPrefValue(ctx, jsonStr);
                writeFileBytesUtf8(tmp, encDraft);
                if (!tmp.renameTo(dst)) {
                    writeFileBytesUtf8(dst, encDraft);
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
                String raw = readFileBytesUtf8(f);
                String dec = MirrorNativeKit.decryptPrefValue(ctx, raw);
                if (dec != null && raw != null && !raw.startsWith("enc:v1:")
                        && dec.trim().startsWith("{")) {
                    try { writeFileBytesUtf8(f, MirrorNativeKit.encryptPrefValue(ctx, dec)); }
                    catch (Exception ignoredMigDraft) {}
                }
                return dec == null ? "" : dec;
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
                        String dec = MirrorNativeKit.decryptPrefValue(ctx, raw);
                        if (dec != null && raw != null && !raw.startsWith("enc:v1:")
                                && dec.trim().startsWith("{")) {
                            try { writeFileBytesUtf8(f, MirrorNativeKit.encryptPrefValue(ctx, dec)); }
                            catch (Exception ignoredMigDraft2) {}
                        }
                        if (dec != null && dec.length() > 2) arr.put(new JSONObject(dec));
                    } catch (Exception ignored) {}
                }
            } catch (Exception ignored) {}
        }
        return arr.toString();
    }

    private static final SecureRandom SAFE_ATT_RNG = new SecureRandom();
    private static final AtomicLong SAFE_ATT_SEQ = new AtomicLong(0L);

    private static String nextUniqueAttachId(String prefix) {
        long seq = SAFE_ATT_SEQ.incrementAndGet();
        long rnd = SAFE_ATT_RNG.nextLong() & 0x7FFFFFFFFFFFFFFFL;
        return prefix + "_" + Long.toString(System.currentTimeMillis(), 36)
                + "_" + Long.toString(seq, 36) + "_" + Long.toString(rnd % 1679616L, 36);
    }

    private static synchronized File allocateUniqueFile(File dir, String desiredName) throws IOException {
        if (!dir.exists()) dir.mkdirs();
        File dst = new File(dir, desiredName);
        if (!dst.exists() && dst.createNewFile()) return dst;
        int dot = desiredName.lastIndexOf('.');
        String stem = dot > 0 ? desiredName.substring(0, dot) : desiredName;
        String ext = dot > 0 ? desiredName.substring(dot) : "";
        for (int attempt = 0; attempt < 64; attempt++) {
            long seq = SAFE_ATT_SEQ.incrementAndGet();
            int rnd = SAFE_ATT_RNG.nextInt(46656);
            String candidate = stem + "_" + Long.toString(System.currentTimeMillis() % 1679616L, 36)
                    + "_" + Long.toString(seq, 36) + "_" + Integer.toString(rnd, 36) + ext;
            dst = new File(dir, candidate);
            if (!dst.exists() && dst.createNewFile()) return dst;
        }
        throw new IOException("无法分配唯一附件文件名");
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
        String imgId = nextUniqueAttachId("img");
        File dst = allocateUniqueFile(getChatAttachmentsDir(ctx), sanitizeId(imgId) + ".jpg");
        imgId = dst.getName().replaceAll("(?i)\\.jpg$", "");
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
            if (raw.length() > 28 * 1024 * 1024) throw new Exception("图像数据超过安全上限 (20MB)");
            byte[] bytes = Base64.decode(raw, Base64.DEFAULT);
            if (bytes != null && bytes.length > MAX_IMAGE_SOURCE_BYTES) throw new Exception("图像解码体积超过 20MB 上限");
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
                String imgId = nextUniqueAttachId("img");
                File dst = allocateUniqueFile(getChatAttachmentsDir(ctx), sanitizeId(imgId) + ".jpg");
                imgId = dst.getName().replaceAll("(?i)\\.jpg$", "");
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

            InputStream is1 = cr.openInputStream(uri);
            if (is1 == null) throw new Exception("无法读取所选图片（权限或路径无效）");
            byte[] imgBytes;
            try {
                ByteArrayOutputStream rawBos = new ByteArrayOutputStream();
                byte[] rbuf = new byte[16384];
                int rn;
                long rtot = 0L;
                while ((rn = is1.read(rbuf)) != -1) {
                    rtot += rn;
                    if (rtot > MAX_IMAGE_SOURCE_BYTES) throw new Exception("单张图片超过 20MB 限制");
                    rawBos.write(rbuf, 0, rn);
                }
                imgBytes = rawBos.toByteArray();
            } finally {
                try { is1.close(); } catch (Exception ignored) {}
            }
            if (imgBytes == null || imgBytes.length < 16) throw new Exception("图片内容为空");

            int srcW = 0, srcH = 0;
            boolean isTallScreenshot = false;
            if (Build.VERSION.SDK_INT >= 28) {
                try {
                    ImageDecoder.Source src = ImageDecoder.createSource(ByteBuffer.wrap(imgBytes));
                    decoded = ImageDecoder.decodeBitmap(src, new ImageDecoder.OnHeaderDecodedListener() {
                        @Override
                        public void onHeaderDecoded(ImageDecoder decoder, ImageDecoder.ImageInfo info, ImageDecoder.Source source) {
                            int iw = info.getSize().getWidth();
                            int ih = info.getSize().getHeight();
                            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                            if (iw > 0 && ih > 0) {
                                boolean tall = ((float) ih / (float) iw) > 2.5f;
                                if (tall && iw > 1024) {
                                    int tw = 1024;
                                    int th = Math.max(1, Math.round((float) ih * ((float) tw / (float) iw)));
                                    decoder.setTargetSize(tw, Math.min(th, 4800));
                                } else if (!tall && Math.max(iw, ih) > 1536) {
                                    float sc = 1536.0f / (float) Math.max(iw, ih);
                                    decoder.setTargetSize(Math.max(1, Math.round(iw * sc)), Math.max(1, Math.round(ih * sc)));
                                }
                            }
                        }
                    });
                    if (decoded != null) {
                        srcW = decoded.getWidth();
                        srcH = decoded.getHeight();
                        isTallScreenshot = srcW > 0 && ((float) srcH / (float) srcW) > 2.5f;
                    }
                } catch (Throwable ignoredDec) {
                    decoded = null;
                }
            }
            if (decoded == null) {
                BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
                boundsOpts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(imgBytes, 0, imgBytes.length, boundsOpts);
                srcW = boundsOpts.outWidth;
                srcH = boundsOpts.outHeight;
                if (srcW <= 0 || srcH <= 0) throw new Exception("不支持的图片格式或图片已损坏");
                isTallScreenshot = ((float) srcH / (float) srcW) > 2.5f;
                int sample = 1;
                if (isTallScreenshot) {
                    while ((srcW / (sample * 2)) >= 1024 && (srcH / (sample * 2)) >= 1600) sample *= 2;
                } else {
                    while (Math.max(srcW / (sample * 2), srcH / (sample * 2)) >= 1536) sample *= 2;
                }
                BitmapFactory.Options decOpts = new BitmapFactory.Options();
                decOpts.inSampleSize = Math.max(1, sample);
                decOpts.inPreferredConfig = Bitmap.Config.ARGB_8888;
                decoded = BitmapFactory.decodeByteArray(imgBytes, 0, imgBytes.length, decOpts);
            }
            if (decoded == null) throw new Exception("图片解码失败，请尝试换一张 JPG/PNG 图片");
            if (decoded.hasAlpha()) {
                Bitmap flat = Bitmap.createBitmap(decoded.getWidth(), decoded.getHeight(), Bitmap.Config.ARGB_8888);
                Canvas cv = new Canvas(flat);
                cv.drawColor(Color.WHITE);
                cv.drawBitmap(decoded, 0f, 0f, null);
                decoded.recycle();
                decoded = flat;
            }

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
            if (bytes.length > 64 * 1024 * 1024) {
                throw new Exception("文件超过单次 64MB 下载安全上限");
            }
            String safeName = sanitizeDownloadName(filename, ".bin");
            String lowSafeName = safeName.toLowerCase(Locale.US);
            if (lowSafeName.endsWith(".apk") || lowSafeName.endsWith(".dex") || lowSafeName.endsWith(".so")
                    || lowSafeName.endsWith(".exe") || lowSafeName.endsWith(".sh") || lowSafeName.endsWith(".bat")) {
                safeName = safeName + ".txt";
                lowSafeName = safeName.toLowerCase(Locale.US);
            }
            String guessedMime = guessMimeByExt(safeName);
            String reqMime = (mimeType != null && mimeType.trim().length() > 0) ? mimeType.trim().toLowerCase(Locale.US) : "";
            boolean dangerousMime = reqMime.contains("android.package-archive") || reqMime.contains("x-msdownload")
                    || reqMime.contains("x-executable") || reqMime.contains("x-sh")
                    || (reqMime.contains("html") && !(lowSafeName.endsWith(".html") || lowSafeName.endsWith(".htm")))
                    || (reqMime.contains("svg") && !lowSafeName.endsWith(".svg"));
            String mime = (reqMime.length() > 0 && !dangerousMime && !"application/octet-stream".equals(reqMime)) ? reqMime : guessedMime;
            // Active-content types are stored as plain text so a saved
            // .html/.svg cannot run script when opened from Downloads.
            if (lowSafeName.endsWith(".html") || lowSafeName.endsWith(".htm")
                    || lowSafeName.endsWith(".svg")) {
                mime = "text/plain";
            }
            if (bytes.length >= 4 && bytes[0] == 0x7F && bytes[1] == 'E' && bytes[2] == 'L' && bytes[3] == 'F') {
                mime = "application/octet-stream";
            }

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
            if (raw.length() > 22 * 1024 * 1024) throw new Exception("文件超过单次 16MB 下载安全上限");
            byte[] decoded = Base64.decode(raw, Base64.DEFAULT);
            if (decoded != null && decoded.length > 16 * 1024 * 1024) throw new Exception("解码体积超过 16MB 下载安全上限");
            return saveBytesToDownloads(ctx, filename, mimeType, decoded);
        } catch (Exception e) {
            JSONObject err = new JSONObject();
            try { err.put("ok", false); err.put("error", "Base64 解码失败: " + e.getMessage()); } catch (Exception ignored) {}
            return err;
        }
    }

    private static JSONObject saveStreamToDownloads(Context ctx, String filename, String mimeType, InputStream is, long maxBytes) {
        JSONObject out = new JSONObject();
        try {
            String safeName = (filename == null ? "" : filename.trim()).replaceAll("[\\/:*?\"<>|]", "_");
            if (safeName.length() == 0) safeName = "jingzhan-export-" + System.currentTimeMillis() + ".bin";
            String effMime = (mimeType != null && mimeType.trim().length() > 0) ? mimeType.trim() : "application/octet-stream";
            if (Build.VERSION.SDK_INT >= 29) {
                android.content.ContentValues values = new android.content.ContentValues();
                values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, safeName);
                values.put(android.provider.MediaStore.Downloads.MIME_TYPE, effMime);
                values.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = ctx.getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("无法创建下载目录文件");
                OutputStream os = ctx.getContentResolver().openOutputStream(uri);
                if (os == null) throw new Exception("无法写入下载文件");
                try {
                    byte[] buf = new byte[16384]; int n; long total = 0L;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > maxBytes) throw new Exception("文件超过 " + (maxBytes / (1024 * 1024)) + "MB 限制");
                        os.write(buf, 0, n);
                    }
                    os.flush();
                } catch (Exception ex) {
                    try { os.close(); } catch (Exception ignored) {}
                    try { ctx.getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                    throw ex;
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
                    byte[] buf = new byte[16384]; int n; long total = 0L;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > maxBytes) throw new Exception("文件超过 " + (maxBytes / (1024 * 1024)) + "MB 限制");
                        fos.write(buf, 0, n);
                    }
                    fos.flush();
                } catch (Exception ex) {
                    try { fos.close(); } catch (Exception ignored) {}
                    try { target.delete(); } catch (Exception ignored) {}
                    throw ex;
                } finally {
                    try { fos.close(); } catch (Exception ignored) {}
                }
                out.put("ok", true);
                out.put("filename", target.getName());
                out.put("path", target.getAbsolutePath());
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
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
                try {
                    return saveStreamToDownloads(ctx, baseName, null, is, 32L * 1024L * 1024L);
                } finally { try { is.close(); } catch (Exception ignored) {} }
            } else {
                File f = resolveLocalFile(ctx, wsId, norm);
                if (f == null || !f.exists() || !f.isFile()) throw new Exception("文件不存在: " + norm);
                if (f.length() > 32L * 1024L * 1024L) throw new Exception("单文件超过 32MB 限制");
                FileInputStream fis = new FileInputStream(f);
                try {
                    return saveStreamToDownloads(ctx, baseName, null, fis, 32L * 1024L * 1024L);
                } finally { try { fis.close(); } catch (Exception ignored) {} }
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
            String curUrl = url.trim();
            String initOrig = MirrorNativeKit.originOfUrl(curUrl);
            for (int hop = 0; hop < 5; hop++) {
                conn = openPublicHttpConnection(ctx, curUrl, 15000, 30000);
                if (webUa != null && webUa.length() > 0) conn.setRequestProperty("User-Agent", webUa);
                if (referer != null && referer.length() > 0 && initOrig.equals(MirrorNativeKit.originOfUrl(curUrl))) conn.setRequestProperty("Referer", referer);
                int code = conn.getResponseCode();
                lastStatus = code;
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    try { conn.disconnect(); } catch (Exception ignored) {}
                    conn = null;
                    if (loc == null || loc.length() == 0) throw new Exception("重定向地址为空");
                    curUrl = new URL(new URL(curUrl), loc).toString();
                    if (!MirrorNativeKit.isHttpOrHttpsUrl(curUrl)) throw new SecurityException("重定向目标协议不受支持");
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
                try {
                    return saveStreamToDownloads(ctx, fname, mime, is, 32L * 1024L * 1024L);
                } finally { try { is.close(); } catch (Exception ignored) {} }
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
    // 8. v4.0.45 Mobile Archive Workspaces (Isolated Per-Workspace Storage & Export/Import)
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

    public static boolean saveWorkspaceArchiveData(Context ctx, String wsId, String jsonStr) { return saveWorkspaceArchiveData(ctx, wsId, jsonStr, -1L); }

    public static boolean saveWorkspaceArchiveData(Context ctx, String wsId, String jsonStr, long expectedToken) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0 || jsonStr == null) return false;
        String safe = sanitizeId(wsId);
        synchronized (WS_LOCK) {
            if (DELETED_WS_IDS.contains(safe)) return false;
            if (!isWorkspaceActiveLocked(ctx, wsId, safe)) return false;
            if (expectedToken > 0L) {
                Long cur = WS_ARCHIVE_GEN.get(safe);
                if (cur == null || cur.longValue() != expectedToken) return false;
            }
            synchronized (ARCHIVE_LOCK) {
                try {
                    File dir = getWsArchivesDir(ctx);
                    File dst = new File(dir, safe + ".json");
                    File tmp = new File(dir, safe + ".json.tmp");
                    String encPayload = MirrorNativeKit.encryptPrefValue(ctx, jsonStr);
                    writeFileBytesUtf8(tmp, encPayload);
                    if (!tmp.renameTo(dst)) { writeFileBytesUtf8(dst, encPayload); tmp.delete(); }
                    return true;
                } catch (Exception e) { return false; }
            }
        }
    }

    public static String loadWorkspaceArchiveData(Context ctx, String wsId) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0) return "";
        String safe = sanitizeId(wsId);
        synchronized (WS_LOCK) {
            if (DELETED_WS_IDS.contains(safe)) return "";
            if (!isWorkspaceActiveLocked(ctx, wsId, safe)) return "";
            synchronized (ARCHIVE_LOCK) {
                try {
                    File f = new File(getWsArchivesDir(ctx), safe + ".json");
                    if (!f.exists() || !f.isFile()) return "";
                    String raw = readFileBytesUtf8(f);
                    if (raw == null || raw.length() == 0) return "";
                    String dec = MirrorNativeKit.decryptPrefValue(ctx, raw);
                    if (dec == null) return "";
                    if (!raw.startsWith("enc:v1:") && dec.trim().startsWith("{")) {
                        try {
                            String reEnc = MirrorNativeKit.encryptPrefValue(ctx, dec);
                            writeFileBytesUtf8(f, reEnc);
                        } catch (Exception ignoredMigArc) {}
                    }
                    return dec;
                } catch (Exception e) { return ""; }
            }
        }
    }

    public static void deleteWorkspaceArchiveData(Context ctx, String wsId) {
        if (ctx == null || wsId == null || wsId.trim().length() == 0) return;
        String safe = sanitizeId(wsId);
        synchronized (WS_LOCK) {
            synchronized (ARCHIVE_LOCK) {
                try {
                    File dir = getWsArchivesDir(ctx);
                    File f = new File(dir, safe + ".json"); if (f.exists()) f.delete();
                    File tmp = new File(dir, safe + ".json.tmp"); if (tmp.exists()) tmp.delete();
                } catch (Exception ignored) {}
            }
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
                if (total > 64L * 1024L * 1024L) throw new Exception("存档文件超过 64MB 限制");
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

    // =========================================================================
    // 9. v4.0.48 High-Speed Vision-Guided Root Phone Control Engine (su)
    //    - Hard native kill switch (PHONE_CTRL_ENABLED + ACTIVE_PHONE_PROCS)
    //    - Parallel screencap + uiautomator dump (2.5s cap) + crisp 480px preview (zero blur)
    //    - Fast single-su input_text & batch multi-action execution
    // =========================================================================

    private static final AtomicBoolean PHONE_CTRL_ENABLED = new AtomicBoolean(false);
    private static final Set<Process> ACTIVE_PHONE_PROCS = Collections.newSetFromMap(new ConcurrentHashMap<Process, Boolean>());

    public static void setPhoneControlEnabled(boolean enabled) {
        PHONE_CTRL_ENABLED.set(enabled);
        if (!enabled) cancelAllPhoneControl();
    }

    public static void setPhoneControlEnabled(Context ctx, boolean enabled) {
        PHONE_CTRL_ENABLED.set(enabled);
        MirrorNativeKit.setPhoneControlPolicy(ctx, enabled);
        if (!enabled) cancelAllPhoneControl();
    }

    public static void syncPhoneControlFromPrefs(Context ctx) {
        if (ctx != null) PHONE_CTRL_ENABLED.set(MirrorNativeKit.isPhoneControlPolicyEnabled(ctx));
    }

    public static boolean isPhoneControlEnabled() {
        return PHONE_CTRL_ENABLED.get();
    }

    public static void cancelAllPhoneControl() {
        for (Process p : new ArrayList<Process>(ACTIVE_PHONE_PROCS)) {
            ACTIVE_PHONE_PROCS.remove(p);
            destroyProcess(p);
        }
    }

    private static void ensurePhoneEnabledOrThrow() throws Exception {
        if (!PHONE_CTRL_ENABLED.get()) {
            throw new Exception("Root 控屏已关闭，已立即中止操作");
        }
    }

    private static final class RootCmdRes {
        int exitCode;
        byte[] stdout;
        String stderr;
    }

    private static RootCmdRes execRootBytes(String cmd, int timeoutMs, boolean requirePhoneEnabled) throws Exception {
        if (requirePhoneEnabled) ensurePhoneEnabledOrThrow();
        Process proc = null;
        try {
            ProcessBuilder pb = new ProcessBuilder("su", "-c", cmd);
            proc = pb.start();
            ACTIVE_PHONE_PROCS.add(proc);
            if (requirePhoneEnabled && !PHONE_CTRL_ENABLED.get()) {
                destroyProcess(proc);
                throw new Exception("Root 控屏已关闭，已立即中止操作");
            }
            try { proc.getOutputStream().close(); } catch (Exception ignored) {}
            final Process fProc = proc;
            final AtomicBoolean timedOut = new AtomicBoolean(false);
            final ByteArrayOutputStream outBos = new ByteArrayOutputStream();
            final ByteArrayOutputStream errBos = new ByteArrayOutputStream();
            final InputStream isOut = proc.getInputStream();
            final InputStream isErr = proc.getErrorStream();
            Thread tOut = new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        byte[] buf = new byte[16384];
                        int n;
                        int tot = 0;
                        while ((n = isOut.read(buf)) != -1) {
                            tot += n;
                            if (tot <= 16 * 1024 * 1024) outBos.write(buf, 0, n);
                        }
                    } catch (Exception ignored) {} finally { try { isOut.close(); } catch (Exception ignored) {} }
                }
            });
            Thread tErr = new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        byte[] buf = new byte[2048];
                        int n;
                        int tot = 0;
                        while ((n = isErr.read(buf)) != -1) {
                            tot += n;
                            if (tot <= 64 * 1024) errBos.write(buf, 0, n);
                        }
                    } catch (Exception ignored) {} finally { try { isErr.close(); } catch (Exception ignored) {} }
                }
            });
            Thread watchdog = new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        Thread.sleep(Math.max(1200, timeoutMs));
                        timedOut.set(true);
                        destroyProcess(fProc);
                    } catch (InterruptedException ignored) {}
                }
            });
            tOut.start();
            tErr.start();
            watchdog.start();
            int code = -1;
            try { code = proc.waitFor(); } catch (InterruptedException ignored) {}
            watchdog.interrupt();
            try { tOut.join(1200); } catch (InterruptedException ignored) {}
            try { tErr.join(1200); } catch (InterruptedException ignored) {}
            if (requirePhoneEnabled && !PHONE_CTRL_ENABLED.get()) {
                throw new Exception("Root 控屏已关闭，已立即中止操作");
            }
            if (timedOut.get()) throw new Exception("Root 命令执行超时 (" + timeoutMs + "ms)");
            RootCmdRes res = new RootCmdRes();
            res.exitCode = code;
            res.stdout = outBos.toByteArray();
            res.stderr = new String(errBos.toByteArray(), "UTF-8").trim();
            return res;
        } finally {
            if (proc != null) ACTIVE_PHONE_PROCS.remove(proc);
            destroyProcess(proc);
        }
    }

    private static String execRootText(String cmd, int timeoutMs, boolean requirePhoneEnabled) throws Exception {
        RootCmdRes r = execRootBytes(cmd, timeoutMs, requirePhoneEnabled);
        String out = new String(r.stdout, "UTF-8");
        if (r.exitCode != 0 && out.trim().length() == 0 && r.stderr.length() > 0) {
            throw new Exception(r.stderr);
        }
        return out;
    }

    private static void sleepAbortable(int totalMs) throws Exception {
        int left = Math.max(0, Math.min(8000, totalMs));
        while (left > 0) {
            ensurePhoneEnabledOrThrow();
            int step = Math.min(100, left);
            try { Thread.sleep(step); } catch (InterruptedException e) { throw new Exception("操作已中止"); }
            left -= step;
        }
        ensurePhoneEnabledOrThrow();
    }

    private static String shellSingleQuote(String s) {
        if (s == null) return "''";
        return "'" + s.replace("'", "'\"'\"'") + "'";
    }

    private static boolean setClipboardOnMainThread(final Context ctx, final String text) {
        if (ctx == null || text == null) return false;
        final AtomicBoolean ok = new AtomicBoolean(false);
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override public void run() {
                try {
                    ClipboardManager cm = (ClipboardManager) ctx.getApplicationContext().getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("jz_root", text));
                        ok.set(true);
                    }
                } catch (Exception ignored) {}
                latch.countDown();
            }
        });
        try { latch.await(1000, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        return ok.get();
    }

    private static String encodeCrispThumbDataUri(Bitmap bmp, int maxEdge, int quality) {
        if (bmp == null) return "";
        try {
            int w = bmp.getWidth(), h = bmp.getHeight();
            if (w <= 0 || h <= 0) return "";
            float scale = Math.min(1.0f, (float) maxEdge / (float) Math.max(w, h));
            int tw = Math.max(1, Math.round(w * scale));
            int th = Math.max(1, Math.round(h * scale));
            Bitmap thumb = (scale < 0.99f) ? Bitmap.createScaledBitmap(bmp, tw, th, true) : bmp;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            thumb.compress(Bitmap.CompressFormat.JPEG, quality, bos);
            if (thumb != bmp) thumb.recycle();
            return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    private static JSONObject saveScreenBitmapAttachment(Context ctx, Bitmap bmp, String dispName) throws Exception {
        String imgId = nextUniqueAttachId("img");
        File dst = allocateUniqueFile(getChatAttachmentsDir(ctx), sanitizeId(imgId) + ".jpg");
        imgId = dst.getName().replaceAll("(?i)\\.jpg$", "");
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
        // Crisp 560px preview thumbnail (NOT 140px!) so chat cards never look blurred!
        meta.put("thumb", encodeCrispThumbDataUri(bmp, 560, 82));
        return meta;
    }

    public static JSONObject phoneCheckRoot(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            ensurePhoneEnabledOrThrow();
            String combined = execRootText("id && wm size", 4000, true);
            boolean isRoot = combined.contains("uid=0");
            out.put("ok", isRoot);
            if (!isRoot) {
                out.put("error", "未获得 Root(su) 权限，请在 Magisk / KernelSU / APatch 中授予镜站超级用户权限");
                return out;
            }
            Matcher m = Pattern.compile("(\\d+)x(\\d+)").matcher(combined);
            int sw = 0, sh = 0;
            while (m.find()) {
                sw = Integer.parseInt(m.group(1));
                sh = Integer.parseInt(m.group(2));
            }
            if (sw > 0 && sh > 0) {
                out.put("screenWidth", sw);
                out.put("screenHeight", sh);
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("abortedByDisabled", !PHONE_CTRL_ENABLED.get()); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static JSONObject phoneListApps(Context ctx, String query) {
        JSONObject out = new JSONObject();
        try {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(ctx)) throw new Exception("安全拦截：应用已锁定，拒绝执行 Root 控屏操作");
            ensurePhoneEnabledOrThrow();
            String qLow = query == null ? "" : query.trim().toLowerCase(Locale.US);
            PackageManager pm = ctx.getPackageManager();
            LinkedHashMap<String, String> pkgLabels = new LinkedHashMap<String, String>();
            try {
                List<ApplicationInfo> installed = pm.getInstalledApplications(0);
                if (installed != null) {
                    for (ApplicationInfo ai : installed) {
                        if (ai == null || ai.packageName == null) continue;
                        String lbl = "";
                        try { CharSequence cs = pm.getApplicationLabel(ai); if (cs != null) lbl = cs.toString(); } catch (Exception ignored) {}
                        pkgLabels.put(ai.packageName, lbl);
                    }
                }
            } catch (Exception ignored) {}

            try {
                String pmOut = execRootText("pm list packages -3", 6000, true);
                for (String ln : pmOut.split("\\r?\\n")) {
                    String tr = ln.trim();
                    if (tr.startsWith("package:")) {
                        String pkg = tr.substring(8).trim();
                        if (pkg.length() > 0 && !pkgLabels.containsKey(pkg)) {
                            String lbl = "";
                            try {
                                ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
                                CharSequence cs = pm.getApplicationLabel(ai);
                                if (cs != null) lbl = cs.toString();
                            } catch (Exception ignored2) {}
                            pkgLabels.put(pkg, lbl);
                        }
                    }
                }
            } catch (Exception ignoredRootPm) {}

            JSONArray apps = new JSONArray();
            for (Map.Entry<String, String> ent : pkgLabels.entrySet()) {
                String pkg = ent.getKey();
                String lbl = ent.getValue() == null ? "" : ent.getValue();
                if (qLow.length() > 0) {
                    if (!pkg.toLowerCase(Locale.US).contains(qLow) && !lbl.toLowerCase(Locale.US).contains(qLow)) continue;
                }
                JSONObject item = new JSONObject();
                item.put("packageName", pkg);
                if (lbl.length() > 0) item.put("label", lbl);
                apps.put(item);
                if (apps.length() >= 80) break;
            }
            out.put("ok", true);
            out.put("count", apps.length());
            out.put("apps", apps);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("abortedByDisabled", !PHONE_CTRL_ENABLED.get()); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    private static String resolvePackageName(Context ctx, String pkgOrQuery) {
        String raw = pkgOrQuery == null ? "" : pkgOrQuery.trim();
        if (raw.length() == 0) return "";
        if (raw.contains(".") && !raw.contains(" ")) return raw;
        JSONObject listed = phoneListApps(ctx, raw);
        JSONArray apps = listed.optJSONArray("apps");
        if (apps != null && apps.length() > 0) {
            String low = raw.toLowerCase(Locale.US);
            for (int i = 0; i < apps.length(); i++) {
                JSONObject a = apps.optJSONObject(i);
                if (a == null) continue;
                String lbl = a.optString("label", "").toLowerCase(Locale.US);
                String pkg = a.optString("packageName", "").toLowerCase(Locale.US);
                if (lbl.equals(low) || pkg.equals(low) || pkg.endsWith("." + low)) return a.optString("packageName", "");
            }
            JSONObject first = apps.optJSONObject(0);
            if (first != null) return first.optString("packageName", "");
        }
        return raw;
    }

    private static JSONArray parseUiAutomatorXmlNodes(String xmlStr) {
        JSONArray nodes = new JSONArray();
        if (xmlStr == null || xmlStr.indexOf("<node") < 0) return nodes;
        Pattern bPat = Pattern.compile("\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]");
        try {
            XmlPullParser xp = Xml.newPullParser();
            xp.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false);
            xp.setInput(new StringReader(xmlStr));
            int ev = xp.getEventType();
            int idx = 0;
            while (ev != XmlPullParser.END_DOCUMENT && nodes.length() < 80) {
                if (ev == XmlPullParser.START_TAG && "node".equals(xp.getName())) {
                    String text = xp.getAttributeValue(null, "text");
                    String desc = xp.getAttributeValue(null, "content-desc");
                    String rid = xp.getAttributeValue(null, "resource-id");
                    String cls = xp.getAttributeValue(null, "class");
                    String bounds = xp.getAttributeValue(null, "bounds");
                    boolean clickable = "true".equals(xp.getAttributeValue(null, "clickable"));
                    boolean focused = "true".equals(xp.getAttributeValue(null, "focused"));
                    boolean scrollable = "true".equals(xp.getAttributeValue(null, "scrollable"));
                    boolean editable = cls != null && (cls.contains("EditText") || cls.contains("AutoComplete"));
                    String tClean = text == null ? "" : text.replace('\n', ' ').trim();
                    String dClean = desc == null ? "" : desc.replace('\n', ' ').trim();
                    boolean keep = editable || clickable || focused || tClean.length() > 0 || dClean.length() > 0;
                    if (keep && bounds != null) {
                        Matcher bm = bPat.matcher(bounds);
                        if (bm.find()) {
                            int l = Integer.parseInt(bm.group(1));
                            int t = Integer.parseInt(bm.group(2));
                            int r = Integer.parseInt(bm.group(3));
                            int b = Integer.parseInt(bm.group(4));
                            if (r > l + 4 && b > t + 4) {
                                int cx = (l + r) / 2;
                                int cy = (t + b) / 2;
                                JSONObject n = new JSONObject();
                                n.put("i", ++idx);
                                if (tClean.length() > 0) n.put("t", tClean.length() > 50 ? tClean.substring(0, 50) : tClean);
                                if (dClean.length() > 0 && !dClean.equals(tClean)) n.put("d", dClean.length() > 40 ? dClean.substring(0, 40) : dClean);
                                if (rid != null && rid.length() > 0) {
                                    int sl = rid.indexOf('/');
                                    n.put("id", sl >= 0 ? rid.substring(sl + 1) : rid);
                                }
                                if (editable) n.put("edit", true);
                                if (clickable) n.put("click", true);
                                if (focused) n.put("focus", true);
                                if (scrollable) n.put("scroll", true);
                                n.put("x", cx);
                                n.put("y", cy);
                                nodes.put(n);
                            }
                        }
                    }
                }
                ev = xp.next();
            }
        } catch (Exception ignored) {}
        return nodes;
    }

    public static JSONObject phoneCaptureScreen(Context ctx, final boolean withUiTree) {
        JSONObject out = new JSONObject();
        Bitmap bmp = null;
        try {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(ctx)) {
                throw new Exception("安全拦截：应用已锁定，拒绝执行 Root 控屏操作");
            }
            ensurePhoneEnabledOrThrow();
            final File privUiDump = new File(ctx.getApplicationContext().getCacheDir(), "jz_ui_" + System.nanoTime() + ".xml");
            final String privUiPath = privUiDump.getAbsolutePath().replace("'", "");
            // Run screencap -p, dumpsys focus, and uiautomator dump IN PARALLEL for 2x-3x speed!
            final RootCmdRes[] capRef = new RootCmdRes[1];
            final Exception[] capErr = new Exception[1];
            final String[] focusRef = new String[]{""};
            final JSONArray[] uiRef = new JSONArray[]{new JSONArray()};

            Thread tCap = new Thread(new Runnable() {
                @Override public void run() {
                    try { capRef[0] = execRootBytes("screencap -p", 7000, true); }
                    catch (Exception e) { capErr[0] = e; }
                }
            });
            Thread tMeta = new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        focusRef[0] = execRootText("dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp' | head -n 1", 2000, true).trim();
                    } catch (Exception ignored) {}
                    if (withUiTree && PHONE_CTRL_ENABLED.get()) {
                        try {
                            // Tight 2.6s timeout so animated screens never block for 9 seconds
                            String xml = execRootText("umask 077; uiautomator dump '" + privUiPath + "' >/dev/null 2>&1 && cat '" + privUiPath + "'; rm -f '" + privUiPath + "'", 2600, true);
                            uiRef[0] = parseUiAutomatorXmlNodes(xml);
                        } catch (Exception ignoredUi) {}
                    }
                }
            });
            tCap.start();
            tMeta.start();
            tCap.join(7500);
            tMeta.join(2800);

            ensurePhoneEnabledOrThrow();
            if (capErr[0] != null) throw capErr[0];
            RootCmdRes cap = capRef[0];
            if (cap == null || cap.exitCode != 0 || cap.stdout == null || cap.stdout.length < 100) {
                throw new Exception("Root 截屏失败（请确认已授予镜站 su 权限）" + (cap != null && cap.stderr.length() > 0 ? (": " + cap.stderr) : ""));
            }

            BitmapFactory.Options bo = new BitmapFactory.Options();
            bo.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(cap.stdout, 0, cap.stdout.length, bo);
            int screenW = bo.outWidth;
            int screenH = bo.outHeight;
            if (screenW <= 0 || screenH <= 0) throw new Exception("截屏 PNG 解码失败");

            // Scale cleanly to ~680px width (crisp text for vision LLM + small fast upload ~60KB)
            int targetW = Math.min(screenW, 680);
            int targetH = Math.max(1, Math.round((float) screenH * ((float) targetW / (float) screenW)));
            int sample = 1;
            while ((screenW / (sample * 2)) >= targetW) sample *= 2;
            BitmapFactory.Options decOpts = new BitmapFactory.Options();
            decOpts.inSampleSize = sample;
            decOpts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            bmp = BitmapFactory.decodeByteArray(cap.stdout, 0, cap.stdout.length, decOpts);
            if (bmp == null) throw new Exception("截屏图像渲染失败");

            Bitmap target = bmp;
            if (bmp.getWidth() > targetW + 16) {
                target = Bitmap.createScaledBitmap(bmp, targetW, targetH, true);
            }
            JSONObject imgMeta;
            try {
                imgMeta = saveScreenBitmapAttachment(ctx, target, "screen-" + (System.currentTimeMillis() % 100000) + ".jpg");
            } finally {
                if (target != bmp && !target.isRecycled()) { try { target.recycle(); } catch (Exception ignored) {} }
            }

            out.put("ok", true);
            out.put("screenWidth", screenW);
            out.put("screenHeight", screenH);
            out.put("focus", focusRef[0]);
            out.put("image", imgMeta);
            out.put("uiNodes", uiRef[0]);
            out.put("uiNodeCount", uiRef[0].length());
        } catch (Exception e) {
            try { out.put("ok", false); out.put("abortedByDisabled", !PHONE_CTRL_ENABLED.get()); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        } finally {
            if (bmp != null && !bmp.isRecycled()) { try { bmp.recycle(); } catch (Exception ignored) {} }
        }
        return out;
    }

    public static JSONObject phoneLaunchApp(Context ctx, String pkgOrQuery, int waitMs, boolean captureAfter) {
        JSONObject out = new JSONObject();
        try {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(ctx)) throw new Exception("安全拦截：应用已锁定，拒绝执行 Root 控屏操作");
            ensurePhoneEnabledOrThrow();
            String pkg = resolvePackageName(ctx, pkgOrQuery);
            if (pkg.length() == 0) throw new Exception("未找到匹配的应用：" + pkgOrQuery);
            String res = execRootText("monkey -p " + shellSingleQuote(pkg) + " -c android.intent.category.LAUNCHER 1 2>&1", 5000, true);
            if (res.contains("No activities found") || res.contains("monkey aborted")) {
                String comp = execRootText("cmd package resolve-activity --brief -c android.intent.category.LAUNCHER " + shellSingleQuote(pkg) + " 2>/dev/null | tail -n 1", 4000, true).trim();
                if (comp.contains("/")) {
                    execRootText("am start -n " + shellSingleQuote(comp), 5000, true);
                } else {
                    throw new Exception("无法启动应用 " + pkg + "：" + res.trim());
                }
            }
            int effWait = (waitMs >= 200 && waitMs <= 6000) ? waitMs : 900;
            sleepAbortable(effWait);
            out.put("ok", true);
            out.put("packageName", pkg);
            if (captureAfter) {
                JSONObject cap = phoneCaptureScreen(ctx, true);
                if (cap.optBoolean("ok", false)) {
                    out.put("screenWidth", cap.optInt("screenWidth"));
                    out.put("screenHeight", cap.optInt("screenHeight"));
                    out.put("focus", cap.optString("focus", ""));
                    out.put("image", cap.optJSONObject("image"));
                    out.put("uiNodes", cap.optJSONArray("uiNodes"));
                    out.put("uiNodeCount", cap.optInt("uiNodeCount"));
                }
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("abortedByDisabled", !PHONE_CTRL_ENABLED.get()); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    private static boolean isPurePrintableAscii(String s) {
        if (s == null || s.length() == 0) return false;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            boolean safeAlphaNum = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
            boolean safePunct = (ch == '.' || ch == ':' || ch == '/' || ch == '_' || ch == '-' || ch == '@' || ch == '=' || ch == '?');
            if (!safeAlphaNum && !safePunct) return false;
        }
        return true;
    }

    private static int resolveKeyCode(String key) {
        if (key == null) return -1;
        String k = key.trim().toUpperCase(Locale.US);
        if ("BACK".equals(k)) return 4;
        if ("HOME".equals(k)) return 3;
        if ("ENTER".equals(k) || "RETURN".equals(k)) return 66;
        if ("DEL".equals(k) || "BACKSPACE".equals(k)) return 67;
        if ("TAB".equals(k)) return 61;
        if ("PASTE".equals(k)) return 279;
        if ("APP_SWITCH".equals(k) || "RECENTS".equals(k)) return 187;
        if ("ESCAPE".equals(k) || "ESC".equals(k)) return 111;
        if ("MOVE_END".equals(k)) return 123;
        try { return Integer.parseInt(k); } catch (Exception ignored) { return -1; }
    }

    private static String executeSinglePhoneStep(Context ctx, JSONObject act) throws Exception {
        ensurePhoneEnabledOrThrow();
        String type = act.optString("type", "").trim().toLowerCase(Locale.US);
        if ("tap".equals(type)) {
            int x = act.optInt("x", -1), y = act.optInt("y", -1);
            if (x < 0 || y < 0) throw new Exception("tap 需要有效的 x, y 坐标");
            execRootText("input tap " + x + " " + y, 4000, true);
            return "tap(" + x + "," + y + ")";
        } else if ("long_press".equals(type)) {
            int x = act.optInt("x", -1), y = act.optInt("y", -1);
            int dur = Math.max(400, Math.min(2500, act.optInt("duration_ms", 700)));
            if (x < 0 || y < 0) throw new Exception("long_press 需要有效的 x, y 坐标");
            execRootText("input swipe " + x + " " + y + " " + x + " " + y + " " + dur, 5000, true);
            return "long_press(" + x + "," + y + ")";
        } else if ("swipe".equals(type)) {
            int x1 = act.optInt("x1", -1), y1 = act.optInt("y1", -1);
            int x2 = act.optInt("x2", -1), y2 = act.optInt("y2", -1);
            int dur = Math.max(80, Math.min(1800, act.optInt("duration_ms", 280)));
            if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0) throw new Exception("swipe 需要有效的起点与终点坐标");
            execRootText("input swipe " + x1 + " " + y1 + " " + x2 + " " + y2 + " " + dur, 5000, true);
            return "swipe(" + x1 + "," + y1 + "->" + x2 + "," + y2 + ")";
        } else if ("key".equals(type)) {
            String kName = act.optString("key", "");
            int code = resolveKeyCode(kName);
            if (code <= 0) throw new Exception("不支持的按键：" + kName);
            execRootText("input keyevent " + code, 4000, true);
            return "key(" + kName + ")";
        } else if ("wait".equals(type)) {
            int ms = Math.max(150, Math.min(6000, act.optInt("wait_ms", 600)));
            sleepAbortable(ms);
            return "wait(" + ms + "ms)";
        } else if ("input_text".equals(type)) {
            String txt = act.optString("text", "");
            boolean clearFirst = act.optBoolean("clear_first", false);
            boolean useClip = act.optBoolean("use_clipboard", false);
            int tapX = act.optInt("tap_x", -1), tapY = act.optInt("tap_y", -1);
            setClipboardOnMainThread(ctx, txt);
            // Combine tap + fast Ctrl+A clear + input into ONE single su invocation (~0.3s total!)
            StringBuilder cmd = new StringBuilder();
            if (tapX >= 0 && tapY >= 0) {
                cmd.append("input tap ").append(tapX).append(" ").append(tapY).append("; sleep 0.16; ");
            }
            if (clearFirst) {
                cmd.append("(input keycombination 113 29 2>/dev/null && input keyevent 67) || (input keyevent 123 && for _i in 1 2 3 4 5; do input keyevent 67 67 67 67 67 67 67 67 67 67 67 67 67 67 67 67; done); sleep 0.08; ");
            }
            if (!useClip && isPurePrintableAscii(txt) && txt.length() <= 300) {
                cmd.append("input text ").append(shellSingleQuote(txt));
            } else {
                cmd.append("input keyevent 279");
            }
            execRootText(cmd.toString(), 6000, true);
            return "input(" + txt.length() + "字)";
        } else {
            throw new Exception("未知手机操控动作：" + type);
        }
    }

    public static JSONObject phoneAction(Context ctx, String actionJson) {
        JSONObject out = new JSONObject();
        try {
            if (MirrorNativeKit.isSensitiveActionBlockedByLock(ctx)) throw new Exception("安全拦截：应用已锁定，拒绝执行 Root 控屏操作");
            ensurePhoneEnabledOrThrow();
            JSONObject act = new JSONObject(actionJson == null ? "{}" : actionJson);
            String type = act.optString("type", "").trim().toLowerCase(Locale.US);
            int defWait = "input_text".equals(type) ? 250 : ("wait".equals(type) ? 0 : 350);
            int waitMs = act.has("wait_ms") ? act.optInt("wait_ms", defWait) : defWait;
            boolean capAfter = act.optBoolean("capture_after", true);

            if ("batch".equals(type)) {
                JSONArray seq = act.optJSONArray("actions");
                if (seq == null || seq.length() == 0) throw new Exception("batch 需要非空 actions 数组");
                int cap = Math.min(8, seq.length());
                StringBuilder log = new StringBuilder();
                for (int i = 0; i < cap; i++) {
                    ensurePhoneEnabledOrThrow();
                    JSONObject sub = seq.optJSONObject(i);
                    if (sub == null) continue;
                    String r = executeSinglePhoneStep(ctx, sub);
                    if (log.length() > 0) log.append(" → ");
                    log.append(r);
                    int subWait = sub.has("wait_ms") ? sub.optInt("wait_ms", 200) : 200;
                    if (i < cap - 1 && subWait > 0) sleepAbortable(subWait);
                }
                out.put("action", log.toString());
            } else {
                out.put("action", executeSinglePhoneStep(ctx, act));
            }

            if (waitMs > 0) sleepAbortable(waitMs);
            out.put("ok", true);
            if (capAfter) {
                JSONObject cap = phoneCaptureScreen(ctx, true);
                if (cap.optBoolean("ok", false)) {
                    out.put("screenWidth", cap.optInt("screenWidth"));
                    out.put("screenHeight", cap.optInt("screenHeight"));
                    out.put("focus", cap.optString("focus", ""));
                    out.put("image", cap.optJSONObject("image"));
                    out.put("uiNodes", cap.optJSONArray("uiNodes"));
                    out.put("uiNodeCount", cap.optInt("uiNodeCount"));
                } else if (cap.optBoolean("abortedByDisabled", false)) {
                    out.put("ok", false);
                    out.put("abortedByDisabled", true);
                    out.put("error", cap.optString("error", "Root 控屏已关闭"));
                }
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("abortedByDisabled", !PHONE_CTRL_ENABLED.get()); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }
}


