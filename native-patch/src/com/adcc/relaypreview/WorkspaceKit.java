package com.adcc.relaypreview;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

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
import java.net.HttpURLConnection;
import java.net.URL;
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
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * v4.0.30 Native Codex Workspace, Streaming SSE, Multi-Platform Connectors (GitHub/Gitee/GitLab/Gitea/Custom),
 * Task File Attachments, and Local/Root Shell Engine.
 * Zero AndroidX dependencies; compiles directly with Java 1.8 + android.jar (API 24-34).
 */
public final class WorkspaceKit {

    private static final String KEY_WS_INDEX = "ws_index_json";
    private static final String SNAPSHOT_DIR_NAME = ".jz_snapshots";
    private static final long MAX_ZIP_IMPORT_BYTES = 256L * 1024L * 1024L;
    private static final int MAX_ZIP_IMPORT_FILES = 5000;
    private static final long MAX_READ_FILE_BYTES = 4L * 1024L * 1024L;
    private static final long MAX_ATTACH_FILE_BYTES = 512L * 1024L;
    private static final int MAX_SHELL_OUTPUT_BYTES = 256 * 1024;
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
                    int effReadTimeout = (timeoutMs >= 5000 && timeoutMs <= 300000) ? timeoutMs : 150000;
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
                                if (!sameOrig && ("authorization".equals(kl) || "cookie".equals(kl) || "x-api-key".equals(kl))) continue;
                                conn.setRequestProperty(k, parsedHeaders.optString(k, ""));
                            }
                        }
                        if (webUa != null && webUa.length() > 0 && conn.getRequestProperty("User-Agent") == null) {
                            conn.setRequestProperty("User-Agent", webUa);
                        }
                        if (body != null && body.length() > 0 && !"GET".equals(curMethod) && !"HEAD".equals(curMethod)) {
                            conn.setDoOutput(true);
                            byte[] bytes = body.getBytes("UTF-8");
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
                    JSONObject openEv = new JSONObject();
                    openEv.put("type", "open");
                    openEv.put("status", status);
                    openEv.put("contentType", ct == null ? "" : ct);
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
                        emitSimple(sink, streamId, "error", 0,
                                e.getMessage() != null ? e.getMessage() : String.valueOf(e));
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
    // 2. Local Shell / Root Shell Streaming Runner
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
                    ProcessBuilder pb = new ProcessBuilder(useRoot ? "su" : "sh", "-c", command);
                    pb.directory(cwd);
                    pb.redirectErrorStream(true);
                    proc = pb.start();
                    handle.proc = proc;

                    final Process fProc = proc;
                    final int effTo = (timeoutMs >= 2000 && timeoutMs <= 300000) ? timeoutMs : 60000;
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
                    int totalOut = 0;
                    boolean truncated = false;
                    int n;
                    try {
                        while (!handle.cancelled.get() && (n = is.read(buf)) != -1) {
                            if (totalOut + n > MAX_SHELL_OUTPUT_BYTES) {
                                int allow = Math.max(0, MAX_SHELL_OUTPUT_BYTES - totalOut);
                                if (allow > 0) {
                                    JSONObject ch = new JSONObject();
                                    ch.put("type", "chunk");
                                    ch.put("data", new String(buf, 0, allow, "UTF-8"));
                                    sink.emit(streamId, ch);
                                    totalOut += allow;
                                }
                                truncated = true;
                                continue;
                            }
                            totalOut += n;
                            JSONObject ch = new JSONObject();
                            ch.put("type", "chunk");
                            ch.put("data", new String(buf, 0, n, "UTF-8"));
                            sink.emit(streamId, ch);
                        }
                    } finally { try { is.close(); } catch (Exception ignored) {} }
                    int exitCode = -1;
                    try { exitCode = proc.waitFor(); } catch (InterruptedException ignored) {}
                    watchdog.interrupt();

                    JSONObject done = new JSONObject();
                    if (handle.cancelled.get()) {
                        done.put("type", "cancelled");
                    } else if (timedOut.get()) {
                        done.put("type", "done");
                        done.put("exitCode", -1);
                        done.put("timedOut", true);
                        done.put("truncated", truncated);
                    } else {
                        done.put("type", "done");
                        done.put("exitCode", exitCode);
                        done.put("truncated", truncated);
                    }
                    sink.emit(streamId, done);
                } catch (Exception e) {
                    if (handle.cancelled.get()) {
                        emitSimple(sink, streamId, "cancelled", -1, "cancelled");
                    } else {
                        emitSimple(sink, streamId, "error", -1,
                                (useRoot ? "Root Shell 执行失败（请确认已授权 su）: " : "Shell 执行失败: ")
                                        + (e.getMessage() != null ? e.getMessage() : String.valueOf(e)));
                    }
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
        try {
            if (Build.VERSION.SDK_INT >= 26) p.destroyForcibly();
            else p.destroy();
        } catch (Exception ignored) {}
    }

    // =========================================================================
    // 3. Task Mode Phone File Attachments (Multi-file picker reader)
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
            if (isBinaryFileName(name)) {
                item.put("ok", false);
                item.put("name", name);
                item.put("error", "不支持直接附加二进制文件: " + name);
                return item;
            }
            InputStream is = cr.openInputStream(uri);
            if (is == null) throw new Exception("无法打开所选文件");
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            boolean truncated = false;
            try {
                byte[] buf = new byte[8192];
                int n;
                long total = 0L;
                while ((n = is.read(buf)) != -1) {
                    if (total + n > MAX_ATTACH_FILE_BYTES) {
                        int allow = (int) Math.max(0L, MAX_ATTACH_FILE_BYTES - total);
                        if (allow > 0) bos.write(buf, 0, allow);
                        truncated = true;
                        break;
                    }
                    bos.write(buf, 0, n);
                    total += n;
                }
            } finally { try { is.close(); } catch (Exception ignored) {} }
            String content = new String(bos.toByteArray(), "UTF-8");
            int lineCount = content.length() == 0 ? 0 : content.split("\\r?\\n", -1).length;
            item.put("ok", true);
            item.put("name", name);
            item.put("size", size >= 0 ? size : bos.size());
            item.put("lines", lineCount);
            item.put("truncated", truncated);
            item.put("content", content);
        } catch (Exception e) {
            try { item.put("ok", false); item.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return item;
    }

    // =========================================================================
    // 4. Workspace Management (Local / ZIP / SAF) + Glob / Search / Read / Patch / Rollback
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
        if (id == null) return "ws_default";
        String s = id.replaceAll("[^A-Za-z0-9_\\-]", "");
        return s.length() == 0 ? "ws_default" : s;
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

    public static JSONObject createPrivateWorkspace(Context ctx, String name) {
        JSONObject out = new JSONObject();
        synchronized (WS_LOCK) {
            try {
                String id = "ws_" + Long.toString(System.currentTimeMillis(), 36);
                File dir = getPrivateWsDir(ctx, id);
                if (!dir.exists()) dir.mkdirs();
                JSONObject meta = new JSONObject();
                meta.put("id", id);
                meta.put("kind", "local");
                meta.put("name", (name == null || name.trim().length() == 0) ? "新建工作区" : name.trim());
                meta.put("path", dir.getAbsolutePath());
                meta.put("createdAt", System.currentTimeMillis());
                JSONArray arr = readIndexArr(ctx);
                arr.put(meta);
                saveIndexArr(ctx, arr);
                out.put("ok", true);
                out.put("workspace", meta);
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
                arr.put(meta);
                saveIndexArr(ctx, arr);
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
                    if (wsId.equals(o.optString("id", ""))) removed = o;
                    else next.put(o);
                }
                saveIndexArr(ctx, next);
                if (removed != null) {
                    if ("local".equals(removed.optString("kind", ""))) deleteRecursive(getPrivateWsDir(ctx, wsId));
                    else if ("saf".equals(removed.optString("kind", ""))) deleteRecursive(getSafSnapshotsRoot(ctx, wsId));
                }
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
            int fileCount = 0;
            long totalBytes = 0L;
            ZipInputStream zis = new ZipInputStream(new BufferedInputStream(rawIn, 16384));
            try {
                ZipEntry ze;
                byte[] buf = new byte[8192];
                while ((ze = zis.getNextEntry()) != null) {
                    String name = ze.getName();
                    if (name == null || name.length() == 0) { zis.closeEntry(); continue; }
                    if (name.contains("__MACOSX/") || name.endsWith("/.DS_Store")) { zis.closeEntry(); continue; }
                    File dst = new File(targetDir, name);
                    String canonDst = dst.getCanonicalPath();
                    if (!canonDst.startsWith(canonicalRoot) && !canonDst.equals(targetDir.getCanonicalPath())) {
                        throw new Exception("安全拦截：ZIP 含越权路径 " + name);
                    }
                    if (ze.isDirectory()) {
                        if (!dst.exists()) dst.mkdirs();
                    } else {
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
            String wsName = (displayName != null && displayName.trim().length() > 0)
                    ? displayName.trim().replaceAll("(?i)\\.zip$", "") : "导入工程";
            JSONObject meta = new JSONObject();
            meta.put("id", id); meta.put("kind", "local"); meta.put("name", wsName);
            meta.put("path", targetDir.getAbsolutePath()); meta.put("fileCount", fileCount);
            meta.put("createdAt", System.currentTimeMillis());
            synchronized (WS_LOCK) {
                JSONArray arr = readIndexArr(ctx);
                arr.put(meta);
                saveIndexArr(ctx, arr);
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
                zipLocalDir(root, root, zos);
            } else if ("saf".equals(meta.optString("kind", ""))) {
                Uri treeUri = Uri.parse(meta.getString("treeUri"));
                zipSafDir(ctx.getContentResolver(), treeUri, DocumentsContract.getTreeDocumentId(treeUri), "", zos);
            }
            zos.finish(); zos.flush();
        } finally { try { zos.close(); } catch (Exception ignored) {} }
    }

    private static void zipLocalDir(File root, File cur, ZipOutputStream zos) throws Exception {
        File[] children = cur.listFiles();
        if (children == null) return;
        Arrays.sort(children, new Comparator<File>() { @Override public int compare(File a, File b) { return a.getName().compareTo(b.getName()); } });
        String rootPrefix = root.getCanonicalPath() + File.separator;
        byte[] buf = new byte[8192];
        for (File f : children) {
            if (f.isDirectory()) {
                if (SNAPSHOT_DIR_NAME.equals(f.getName()) || ".git".equals(f.getName())) continue;
                zipLocalDir(root, f, zos);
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
                q.add(startDir);
                while (!q.isEmpty()) {
                    File dir = q.poll();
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
                String startDocId = normSub.length() == 0
                        ? DocumentsContract.getTreeDocumentId(treeUri) : findSafDocId(cr, treeUri, normSub, false);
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
                    JSONObject f = files.optJSONObject(i);
                    if (f == null) continue;
                    String p = f.optString("path", "");
                    if (regex.matcher(p).matches() || p.toLowerCase(Locale.US).contains(patStr.replace("*", "").toLowerCase(Locale.US))) {
                        matched.put(f);
                    }
                }
            }
            out.put("ok", true); out.put("files", matched); out.put("count", matched.length());
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    private static Pattern globToRegex(String glob) {
        StringBuilder sb = new StringBuilder("^");
        int n = glob.length();
        for (int i = 0; i < n; i++) {
            char c = glob.charAt(i);
            if (c == '*') {
                if (i + 1 < n && glob.charAt(i + 1) == '*') {
                    sb.append(".*");
                    i++;
                    if (i + 1 < n && glob.charAt(i + 1) == '/') i++;
                } else {
                    sb.append("[^/]*");
                }
            } else if (c == '?') {
                sb.append("[^/]");
            } else if (".()+-|^$[]{}".indexOf(c) >= 0) {
                sb.append('\\').append(c);
            } else {
                sb.append(c);
            }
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
                            h.put("text", preview);
                            hits.put(h);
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

    public static JSONObject writeFileWithBackup(Context ctx, String wsId, String relPath, String content, String snapshotId) {
        JSONObject out = new JSONObject();
        try {
            String norm = normalizeRelPath(relPath);
            if (norm.length() == 0) throw new Exception("文件路径不能为空");
            String oldText = readWholeTextInternal(ctx, wsId, norm);
            boolean existed = oldText != null;
            if (snapshotId != null && snapshotId.length() > 0) {
                recordSnapshotBeforeChange(ctx, wsId, snapshotId, norm, existed, oldText);
            }
            writeWholeTextInternal(ctx, wsId, norm, content == null ? "" : content);
            out.put("ok", true); out.put("path", norm); out.put("created", !existed);
            out.put("snapshotId", snapshotId == null ? "" : snapshotId);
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
                String normOld = oldText.replace("\r\n", "\n");
                String normNeedle = searchStr.replace("\r\n", "\n");
                String normRep = rep.replace("\r\n", "\n");
                if (!normOld.contains(normNeedle)) {
                    throw new Exception("未在 " + norm + " 中找到精确匹配的 SEARCH 片段，请先 read_file 核对行内容");
                }
                working = normOld; needle = normNeedle; rep = normRep;
            }
            int occurrences = countOccurrences(working, needle);
            if (occurrences > 1 && !replaceAll) {
                throw new Exception("在 " + norm + " 中匹配到 " + occurrences + " 处相同片段，请补充更多上下文行以精确定位");
            }
            String updated = replaceAll ? working.replace(needle, rep) : replaceFirstLiteral(working, needle, rep);
            if (useCrlf && !updated.contains("\r\n") && updated.contains("\n")) updated = updated.replace("\n", "\r\n");
            if (snapshotId != null && snapshotId.length() > 0) {
                recordSnapshotBeforeChange(ctx, wsId, snapshotId, norm, true, oldText);
            }
            writeWholeTextInternal(ctx, wsId, norm, updated);
            out.put("ok", true); out.put("path", norm); out.put("replacedCount", replaceAll ? occurrences : 1);
            out.put("snapshotId", snapshotId == null ? "" : snapshotId);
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
                    JSONObject ent = entries.optJSONObject(i);
                    if (ent == null) continue;
                    String path = ent.optString("path", "");
                    boolean existed = ent.optBoolean("existed", false);
                    String blobName = ent.optString("blob", "");
                    if (path.length() == 0) continue;
                    if (existed) {
                        File blob = new File(snapDir, blobName);
                        if (blob.exists()) { writeWholeTextInternal(ctx, wsId, path, readFileBytesUtf8(blob)); restored++; }
                    } else {
                        try { deleteFileInternal(ctx, wsId, path); restored++; } catch (Exception ignored) {}
                    }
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
        File base = "local".equals(meta.optString("kind", ""))
                ? new File(getPrivateWsDir(ctx, wsId), SNAPSHOT_DIR_NAME) : getSafSnapshotsRoot(ctx, wsId);
        File dir = new File(base, sanitizeId(snapshotId));
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static void recordSnapshotBeforeChange(Context ctx, String wsId, String snapshotId,
                                                   String relPath, boolean existed, String oldText) throws Exception {
        File snapDir = getSnapshotDir(ctx, wsId, snapshotId);
        File manifestFile = new File(snapDir, "manifest.json");
        JSONObject manifest = manifestFile.exists() ? new JSONObject(readFileBytesUtf8(manifestFile)) : new JSONObject();
        JSONArray entries = manifest.optJSONArray("entries");
        if (entries == null) entries = new JSONArray();
        for (int i = 0; i < entries.length(); i++) {
            JSONObject e = entries.optJSONObject(i);
            if (e != null && relPath.equals(e.optString("path", ""))) return;
        }
        String blobName = "b_" + entries.length() + ".bak";
        if (existed && oldText != null) writeFileBytesUtf8(new File(snapDir, blobName), oldText);
        JSONObject item = new JSONObject();
        item.put("path", relPath); item.put("existed", existed); item.put("blob", blobName);
        entries.put(item);
        manifest.put("entries", entries); manifest.put("at", System.currentTimeMillis());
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
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_READ_FILE_BYTES) throw new Exception("文件超过 4MB 读取上限");
                    bos.write(buf, 0, n);
                }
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
            if (docId != null) {
                docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
            } else {
                int slash = normRel.lastIndexOf('/');
                String parentPath = slash > 0 ? normRel.substring(0, slash) : "";
                String fileName = slash >= 0 ? normRel.substring(slash + 1) : normRel;
                String parentDocId = parentPath.length() == 0
                        ? DocumentsContract.getTreeDocumentId(treeUri) : findSafDocId(cr, treeUri, parentPath, true);
                if (parentDocId == null) throw new Exception("无法创建父目录: " + parentPath);
                docUri = DocumentsContract.createDocument(cr, DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId), "application/octet-stream", fileName);
                if (docUri == null) throw new Exception("无法在 SAF 目录创建文件: " + normRel);
            }
            OutputStream os = cr.openOutputStream(docUri, "wt");
            if (os == null) os = cr.openOutputStream(docUri, "w");
            if (os == null) throw new Exception("无法写入 SAF 文件: " + normRel);
            try { os.write(text.getBytes("UTF-8")); os.flush(); }
            finally { try { os.close(); } catch (Exception ignored) {} }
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
        try { fos.write(s.getBytes("UTF-8")); fos.flush(); }
        finally { try { fos.close(); } catch (Exception ignored) {} }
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
    // 5. Multi-Platform Connectors Engine (GitHub / Gitee / GitLab / Gitea / Custom)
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
            if ("github".equals(p)) {
                effBase = "https://api.github.com";
            } else if ("gitee".equals(p)) {
                effBase = "https://gitee.com/api/v5";
            } else if ("gitlab".equals(p)) {
                if (effBase.length() == 0) effBase = "https://gitlab.com";
                if (!effBase.endsWith("/api/v4")) effBase = effBase + "/api/v4";
            } else if ("gitea".equals(p)) {
                if (effBase.length() == 0) throw new Exception("请填写 Gitea / Forgejo 实例地址");
                if (!effBase.endsWith("/api/v1")) effBase = effBase + "/api/v1";
            } else {
                if (effBase.length() == 0 && (pathOrUrl == null || !MirrorNativeKit.isHttpOrHttpsUrl(pathOrUrl))) {
                    throw new Exception("请填写自定义连接器地址");
                }
            }
            String fullUrl;
            String pClean = pathOrUrl == null ? "" : pathOrUrl.trim();
            if (MirrorNativeKit.isHttpOrHttpsUrl(pClean)) {
                // Only allow exact same origin as connector base when full URL is passed
                if (effBase.length() > 0 && !MirrorNativeKit.originOfUrl(effBase).equals(MirrorNativeKit.originOfUrl(pClean))) {
                    throw new Exception("连接器跨源请求已拦截");
                }
                fullUrl = pClean;
            } else {
                if (!pClean.startsWith("/") && pClean.length() > 0) pClean = "/" + pClean;
                fullUrl = effBase + pClean;
            }
            if (!MirrorNativeKit.isHttpOrHttpsUrl(fullUrl)) throw new Exception("无效的连接器接口地址");
            // Gitee v5 accepts access_token query or Bearer header; attach access_token query on GET for max compat
            String reqUrl = fullUrl;
            String m = (method == null || method.trim().length() == 0) ? "GET" : method.trim().toUpperCase(Locale.US);
            if ("gitee".equals(p) && token != null && token.length() > 0 && !reqUrl.contains("access_token=")) {
                reqUrl = reqUrl + (reqUrl.contains("?") ? "&" : "?") + "access_token=" + URLEncoder.encode(token, "UTF-8");
            }
            conn = MirrorNativeKit.openConnection(ctx, reqUrl);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(28000);
            conn.setRequestMethod(m);
            conn.setRequestProperty("Accept", "github".equals(p) ? "application/vnd.github+json" : "application/json");
            conn.setRequestProperty("User-Agent", (webUa != null && webUa.length() > 0) ? webUa : "MirrorStation/4.0.30");
            if ("github".equals(p)) {
                conn.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
                if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token);
            } else if ("gitlab".equals(p)) {
                if (token != null && token.length() > 0) conn.setRequestProperty("PRIVATE-TOKEN", token);
            } else if ("gitea".equals(p)) {
                if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "token " + token);
            } else if ("gitee".equals(p)) {
                if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token);
            } else {
                if (token != null && token.length() > 0) conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            if (body != null && body.length() > 0 && !"GET".equals(m) && !"HEAD".equals(m)) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                OutputStream os = conn.getOutputStream();
                try { os.write(body.getBytes("UTF-8")); os.flush(); } finally { try { os.close(); } catch (Exception ignored) {} }
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = "";
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                try {
                    byte[] buf = new byte[8192]; int n; int total = 0;
                    while ((n = is.read(buf)) != -1) {
                        total += n;
                        if (total > 8 * 1024 * 1024) break;
                        bos.write(buf, 0, n);
                    }
                } finally { try { is.close(); } catch (Exception ignored) {} }
                text = new String(bos.toByteArray(), "UTF-8");
            }
            res.put("ok", code >= 200 && code < 300);
            res.put("status", code);
            res.put("body", text);
        } catch (Exception e) {
            try {
                res.put("ok", false); res.put("status", 0);
                res.put("error", e.getMessage() != null ? e.getMessage() : String.valueOf(e));
            } catch (Exception ignored) {}
        } finally {
            if (conn != null) try { conn.disconnect(); } catch (Exception ignored) {}
        }
        return res;
    }

    public static JSONObject ghApiFetch(Context ctx, String url, String method, String body, String webUa) {
        return connectorApiFetch(ctx, "github", "https://api.github.com", url, method, body, webUa);
    }
}
