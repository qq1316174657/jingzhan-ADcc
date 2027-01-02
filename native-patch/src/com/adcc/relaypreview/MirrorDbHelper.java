package com.adcc.relaypreview;

import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantReadWriteLock;

/**
 * MirrorStation (镜站) Native SQLite Engine (v2 Revised Schema, Step 1 + Step 2).
 * - Uses Android built-in SQLite (zero extra binary dependency).
 * - WAL mode + foreign_keys=ON + busy_timeout=5000 for foreground/background concurrency.
 * - Hybrid structured columns + extra_json/meta_json so zero existing station/account/chat fields are lost.
 * - Secrets/keys/passwords NEVER enter SQLite (Keystore/Vault ref only).
 * - Strict semantic DAO commands via dispatch(cmd, payloadJson); no raw SQL exposed to WebView.
 */
public final class MirrorDbHelper extends SQLiteOpenHelper {

    public static final String DB_NAME = "mirror_station.db";
    public static final int DB_VERSION = 1;

    private static final String GUARD_PREFS = "mirror_db_guard";
    private static final String GUARD_FUTURE_VER = "downgrade_future_version";
    /* 文件级互斥闸门（最小正确方案）: 普通 DB 使用（dispatch 写/读、
       applyBackgroundUpdates、直读入口）持共享锁，彼此仍可并发（WAL 语义
       不变）；整库导出/恢复的文件拷贝与换文件持独占锁，与一切 DB 使用
       互斥，防换文件窗口内写入落到旧 inode、读打开新建空库掩盖 .bak。
       导出/恢复的解密与临时库校验在锁外，只锁文件段。共享锁不可升级
       为独占锁，故 dispatch 对 export/restore 命令不取共享锁，由 handler
       的文件段自取独占锁。fair=true 防独占段被连续读饿死。锁序:
       RW 锁 -> MirrorDbHelper.class -> this(openDbForRead)，无逆序路径。 */
    private static final ReentrantReadWriteLock DB_FILE_RW_LOCK =
            new ReentrantReadWriteLock(true);

    private static final class DowngradeBlockedException extends RuntimeException {
        final int futureVersion;
        DowngradeBlockedException(int futureVer) {
            super("数据库版本 (v" + futureVer + ") 高于当前应用支持版本 (v" + DB_VERSION + ")，已保护为只读模式");
            this.futureVersion = futureVer;
        }
    }

    private static volatile MirrorDbHelper instance;
    private static volatile boolean readOnlyDowngrade = false;
    private static volatile int detectedFutureVersion = 0;
    private SQLiteDatabase downgradeRoDb = null;
    private volatile long cachedGuardMtime = -1L;
    private volatile long cachedGuardLen = -1L;
    private volatile int cachedGuardDiskVer = -1;
    private volatile boolean preexistingScrubbed = false;

    private final Context appCtx;

    private MirrorDbHelper(Context ctx) {
        super(ctx.getApplicationContext(), DB_NAME, null, DB_VERSION);
        this.appCtx = ctx.getApplicationContext();
        recoverMissingMainDbFromBak();
        refreshDowngradeGuardState();
    }

    private int readDiskUserVersion(File f) {
        if (f == null || !f.exists() || !f.isFile() || f.length() < 100) return 0;
        FileInputStream fis = null;
        try {
            fis = new FileInputStream(f);
            byte[] hdr = new byte[64];
            int off = 0;
            while (off < 64) {
                int r = fis.read(hdr, off, 64 - off);
                if (r <= 0) return 0;
                off += r;
            }
            byte[] magic = "SQLite format 3\0".getBytes("US-ASCII");
            for (int i = 0; i < magic.length; i++) {
                if (hdr[i] != magic[i]) return 0;
            }
            return ((hdr[60] & 0xFF) << 24) | ((hdr[61] & 0xFF) << 16) | ((hdr[62] & 0xFF) << 8) | (hdr[63] & 0xFF);
        } catch (Throwable ignored) {
            return 0;
        } finally {
            if (fis != null) try { fis.close(); } catch (Exception ignored) {}
        }
    }

    private void persistDowngradeGuard(int futureVer) {
        readOnlyDowngrade = futureVer > DB_VERSION;
        detectedFutureVersion = readOnlyDowngrade ? futureVer : 0;
        try {
            SharedPreferences sp = appCtx.getSharedPreferences(GUARD_PREFS, Context.MODE_PRIVATE);
            if (readOnlyDowngrade) sp.edit().putInt(GUARD_FUTURE_VER, futureVer).commit();
            else sp.edit().remove(GUARD_FUTURE_VER).commit();
        } catch (Throwable ignored) {}
    }

    private void refreshDowngradeGuardState() {
        File dbFile = appCtx.getDatabasePath(DB_NAME);
        long mtime = (dbFile != null && dbFile.exists()) ? dbFile.lastModified() : -1L;
        long flen = (dbFile != null && dbFile.exists()) ? dbFile.length() : -1L;
        if (mtime == cachedGuardMtime && flen == cachedGuardLen && cachedGuardDiskVer >= 0) {
            return;
        }
        int diskVer = readDiskUserVersion(dbFile);
        cachedGuardMtime = mtime;
        cachedGuardLen = flen;
        cachedGuardDiskVer = diskVer;
        if (diskVer > DB_VERSION) { persistDowngradeGuard(diskVer); return; }
        int savedFuture = 0;
        try { savedFuture = appCtx.getSharedPreferences(GUARD_PREFS, Context.MODE_PRIVATE).getInt(GUARD_FUTURE_VER, 0); } catch (Throwable ignored) {}
        if (diskVer > 0 && diskVer <= DB_VERSION) {
            if (savedFuture > DB_VERSION) persistDowngradeGuard(0);
        } else if (savedFuture > DB_VERSION && dbFile != null && dbFile.exists()) {
            readOnlyDowngrade = true;
            detectedFutureVersion = savedFuture;
        }
    }

    private synchronized void closeDowngradeRoDb() {
        if (downgradeRoDb != null) {
            try { downgradeRoDb.close(); } catch (Throwable ignored) {}
            downgradeRoDb = null;
        }
    }

    public static MirrorDbHelper getInstance(Context ctx) {
        MirrorDbHelper h = instance;
        if (h == null) {
            synchronized (MirrorDbHelper.class) {
                h = instance;
                if (h == null) {
                    h = new MirrorDbHelper(ctx);
                    instance = h;
                }
            }
        }
        return h;
    }

    public static boolean isReadOnlyDowngrade() {
        return readOnlyDowngrade;
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        try {
            db.setForeignKeyConstraintsEnabled(true);
        } catch (Throwable ignored) {}
        try {
            db.enableWriteAheadLogging();
        } catch (Throwable ignored) {}
        Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA busy_timeout = 5000", null);
            if (c != null) c.moveToFirst();
        } catch (Throwable ignored) {
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS stations ("
                + "id TEXT PRIMARY KEY, "
                + "name TEXT, "
                + "base_url TEXT, "
                + "kind TEXT, "
                + "currency TEXT, "
                + "sort_order INTEGER DEFAULT 0, "
                + "pinned INTEGER DEFAULT 0, "
                + "note TEXT, "
                + "extra_json TEXT, "
                + "created_at INTEGER, "
                + "updated_at INTEGER, "
                + "deleted_at INTEGER)");

        db.execSQL("CREATE TABLE IF NOT EXISTS accounts ("
                + "id TEXT PRIMARY KEY, "
                + "station_id TEXT NOT NULL, "
                + "acct_id TEXT NOT NULL, "
                + "label TEXT, "
                + "auth_modes TEXT, "
                + "vault_ref TEXT, "
                + "balance REAL, "
                + "balance_currency TEXT, "
                + "balance_at INTEGER, "
                + "checkin_status TEXT, "
                + "checkin_day TEXT, "
                + "last_checkin_at INTEGER, "
                + "relogin_cooldown_until INTEGER, "
                + "extra_json TEXT, "
                + "created_at INTEGER, "
                + "updated_at INTEGER, "
                + "deleted_at INTEGER, "
                + "FOREIGN KEY(station_id) REFERENCES stations(id) ON DELETE CASCADE)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_accounts_station ON accounts(station_id)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_accounts_st_acct ON accounts(station_id, acct_id)");

        db.execSQL("CREATE TABLE IF NOT EXISTS models_cache ("
                + "account_id TEXT NOT NULL, "
                + "station_id TEXT NOT NULL, "
                + "model_id TEXT NOT NULL, "
                + "kind TEXT, "
                + "blacklisted INTEGER DEFAULT 0, "
                + "fetched_at INTEGER, "
                + "PRIMARY KEY(account_id, model_id))");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_models_cache_station ON models_cache(station_id)");

        db.execSQL("CREATE TABLE IF NOT EXISTS checkin_ledger ("
                + "id TEXT PRIMARY KEY, "
                + "station_id TEXT, "
                + "account_id TEXT, "
                + "acct_key TEXT, "
                + "day TEXT, "
                + "orig_amt REAL, "
                + "usd_equiv REAL, "
                + "currency TEXT, "
                + "source TEXT, "
                + "extra_json TEXT, "
                + "created_at INTEGER)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ledger_day ON checkin_ledger(day)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ledger_st_day ON checkin_ledger(station_id, day)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ledger_ak_day ON checkin_ledger(acct_key, day)");

        db.execSQL("CREATE TABLE IF NOT EXISTS chat_sessions ("
                + "id TEXT PRIMARY KEY, "
                + "ws_id TEXT, "
                + "title TEXT, "
                + "station_id TEXT, "
                + "acct_id TEXT, "
                + "model_id TEXT, "
                + "model_b_id TEXT, "
                + "mode TEXT, "
                + "ratio TEXT, "
                + "web_search INTEGER DEFAULT 0, "
                + "thinking TEXT, "
                + "draft TEXT, "
                + "extra_json TEXT, "
                + "created_at INTEGER, "
                + "updated_at INTEGER, "
                + "deleted_at INTEGER)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sess_ws_upd ON chat_sessions(ws_id, updated_at DESC)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_sess_upd ON chat_sessions(updated_at DESC)");

        db.execSQL("CREATE TABLE IF NOT EXISTS chat_messages ("
                + "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                + "session_id TEXT NOT NULL, "
                + "seq INTEGER NOT NULL, "
                + "role TEXT, "
                + "content TEXT, "
                + "model_id TEXT, "
                + "station_id TEXT, "
                + "tokens_in INTEGER, "
                + "tokens_out INTEGER, "
                + "latency_ms INTEGER, "
                + "meta_json TEXT, "
                + "created_at INTEGER, "
                + "FOREIGN KEY(session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE)");
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_chat_msg_sess_seq ON chat_messages(session_id, seq)");

        db.execSQL("CREATE TABLE IF NOT EXISTS model_health ("
                + "station_id TEXT NOT NULL, "
                + "model_id TEXT NOT NULL, "
                + "status TEXT, "
                + "latency_ms INTEGER, "
                + "speed_tps REAL, "
                + "breaker_until INTEGER, "
                + "checked_at INTEGER, "
                + "fail_reason TEXT, "
                + "extra_json TEXT, "
                + "PRIMARY KEY(station_id, model_id))");

        db.execSQL("CREATE TABLE IF NOT EXISTS route_cache ("
                + "cache_key TEXT PRIMARY KEY, "
                + "station_id TEXT, "
                + "model_id TEXT, "
                + "endpoint TEXT, "
                + "stream INTEGER, "
                + "identity TEXT, "
                + "extra_json TEXT, "
                + "verified_at INTEGER, "
                + "expires_at INTEGER)");

        db.execSQL("CREATE TABLE IF NOT EXISTS model_pricing ("
                + "station_id TEXT NOT NULL, "
                + "model_id TEXT NOT NULL, "
                + "price_in REAL, "
                + "price_out REAL, "
                + "currency TEXT, "
                + "extra_json TEXT, "
                + "fetched_at INTEGER, "
                + "PRIMARY KEY(station_id, model_id))");

        db.execSQL("CREATE TABLE IF NOT EXISTS workspace_memories ("
                + "ws_id TEXT PRIMARY KEY, "
                + "payload_json TEXT, "
                + "updated_at INTEGER)");

        db.execSQL("CREATE TABLE IF NOT EXISTS kv_settings ("
                + "key TEXT PRIMARY KEY, "
                + "value TEXT, "
                + "updated_at INTEGER)");

        db.execSQL("CREATE TABLE IF NOT EXISTS migration_meta ("
                + "key TEXT PRIMARY KEY, "
                + "value TEXT)");
    }

    /* 流畅度：常用查询索引补齐。onCreate 建、onOpen 对存量库幂等补建
       （CREATE INDEX IF NOT EXISTS，空转成本可忽略），不升 DB_VERSION。 */
    private void ensurePerfIndexes(SQLiteDatabase db) {
        String[] idx = {
            // 总览/详情装载：未删站点按排序、未删账号
            "CREATE INDEX IF NOT EXISTS idx_stations_alive_sort ON stations(deleted_at, sort_order)",
            "CREATE INDEX IF NOT EXISTS idx_accounts_alive ON accounts(deleted_at, station_id)",
            // 签到账本：最近 300 条倒序、按账号倒序
            "CREATE INDEX IF NOT EXISTS idx_ledger_created ON checkin_ledger(created_at DESC)",
            "CREATE INDEX IF NOT EXISTS idx_ledger_ak_created ON checkin_ledger(acct_key, created_at DESC)",
            // 会话列表：未删按更新倒序
            "CREATE INDEX IF NOT EXISTS idx_chat_sess_alive_upd ON chat_sessions(deleted_at, updated_at DESC)",
            // 模型缓存按账号、健康按检查时间、路由按过期清理
            "CREATE INDEX IF NOT EXISTS idx_models_cache_acct ON models_cache(account_id)",
            "CREATE INDEX IF NOT EXISTS idx_model_health_checked ON model_health(checked_at)",
            "CREATE INDEX IF NOT EXISTS idx_route_cache_exp ON route_cache(expires_at)"
        };
        for (String sql : idx) {
            try { db.execSQL(sql); } catch (Throwable ignored) {}
        }
    }

    @Override
    public void onOpen(SQLiteDatabase db) {
        super.onOpen(db);
        try { ensurePerfIndexes(db); } catch (Throwable ignored) {}
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        // Step-by-step schema migrations go here (never skip versions).
        for (int v = oldVersion + 1; v <= newVersion; v++) {
            // Future versions: if (v == 2) { ... }
        }
    }

    @Override
    public void onDowngrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        persistDowngradeGuard(oldVersion);
        throw new DowngradeBlockedException(oldVersion);
    }

    /* 恢复换文件崩溃窗口: 主库已改名 .bak.<stamp>、新库未就位时进程被杀，
       下次启动主库缺失。若直接打开会新建空库掩盖 .bak（原数据看似全丢），
       故构造期（实例发布前、单进程无并发恢复）先把最新有效 .bak 还原。
       WAL/SHM 先搬（主侧已有=原库 WAL 未搬走，保留主侧；bak 侧有而主侧
       无才搬），再搬主库；中途再崩下次启动仍可续还原。rename 失败走
       拷贝到临时名再改名，.bak 保留到主库就位。 */
    private void recoverMissingMainDbFromBak() {
        try {
            File dbFile = appCtx.getDatabasePath(DB_NAME);
            if (dbFile == null || dbFile.exists()) return;
            File parent = dbFile.getParentFile();
            if (parent == null || !parent.isDirectory()) return;
            File[] files = parent.listFiles();
            if (files == null) return;
            String prefix = DB_NAME + ".bak.";
            File best = null;
            for (File f : files) {
                String n = f.getName();
                if (!n.startsWith(prefix) || n.endsWith("-wal") || n.endsWith("-shm")) continue;
                if (!f.isFile() || f.length() < 100 || readDiskUserVersion(f) <= 0) continue;
                if (best == null || f.lastModified() > best.lastModified()) best = f;
            }
            if (best == null) return;
            restoreDbSidecar(best, dbFile, "-wal");
            restoreDbSidecar(best, dbFile, "-shm");
            if (best.renameTo(dbFile)) return;
            File tmp = new File(parent, DB_NAME + ".recover.tmp");
            FileInputStream fis = new FileInputStream(best);
            try {
                FileOutputStream fos = new FileOutputStream(tmp);
                try {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = fis.read(buf)) != -1) fos.write(buf, 0, n);
                    fos.flush();
                    try { fos.getFD().sync(); } catch (Throwable ignoredSync) {}
                } finally {
                    try { fos.close(); } catch (Exception ignoredClose) {}
                }
            } finally {
                try { fis.close(); } catch (Exception ignoredClose) {}
            }
            if (tmp.renameTo(dbFile)) best.delete();
            else tmp.delete();
        } catch (Throwable ignored) {}
    }

    private void restoreDbSidecar(File bak, File dbFile, String suffix) {
        try {
            File src = new File(bak.getPath() + suffix);
            File dst = new File(dbFile.getPath() + suffix);
            if (src.isFile() && !dst.exists()) src.renameTo(dst);
        } catch (Throwable ignored) {}
    }

    /* 统一 upsert: UPDATE 命中只改入参列（未入参列保留旧值，不整行
       REPLACE 冲掉关联字段/触发级联删除）；未命中 insertOrThrow。
       insertOnlyCols 只在新建行写入（如 created_at、breaker-only 的
       latency/extra_json 占位），更新时不覆盖旧值。 */
    private static void upsertRow(SQLiteDatabase db, String table, ContentValues cv,
                                  String where, String[] whereArgs,
                                  String... insertOnlyCols) {
        ContentValues upd = cv;
        if (insertOnlyCols != null && insertOnlyCols.length > 0) {
            upd = new ContentValues(cv);
            for (String col : insertOnlyCols) upd.remove(col);
        }
        if (db.update(table, upd, where, whereArgs) <= 0) {
            db.insertOrThrow(table, null, cv);
        }
    }

    /** 只读读入口（降级只读 guard 内）: 外部调用方禁止直接
        getReadableDatabase() 绕 guard、或在恢复换文件窗口新建空库。
        共享锁只罩打开动作（打开会被恢复独占段挡住）；返回后恢复可能
        close 该库，调用方查询须自带异常兜底（现有调用方已兜）。 */
    public SQLiteDatabase openReadableDbGuarded() {
        DB_FILE_RW_LOCK.readLock().lock();
        try {
            return openDbForRead();
        } finally {
            DB_FILE_RW_LOCK.readLock().unlock();
        }
    }

    private SQLiteDatabase openDbForWrite() throws Exception {
        refreshDowngradeGuardState();
        if (readOnlyDowngrade) {
            throw new IllegalStateException("数据库版本 (v" + detectedFutureVersion + ") 高于当前应用支持版本 (v" + DB_VERSION + ")，已保护为只读模式");
        }
        try {
            SQLiteDatabase db = getWritableDatabase();
            if (readOnlyDowngrade) {
                throw new IllegalStateException("数据库版本 (v" + detectedFutureVersion + ") 高于当前应用支持版本 (v" + DB_VERSION + ")，已保护为只读模式");
            }
            return db;
        } catch (DowngradeBlockedException e) {
            throw new IllegalStateException(e.getMessage(), e);
        }
    }

    private synchronized SQLiteDatabase openDbForRead() {
        refreshDowngradeGuardState();
        if (readOnlyDowngrade) {
            if (downgradeRoDb != null && downgradeRoDb.isOpen()) return downgradeRoDb;
            File dbFile = appCtx.getDatabasePath(DB_NAME);
            downgradeRoDb = SQLiteDatabase.openDatabase(dbFile.getPath(), null, SQLiteDatabase.OPEN_READONLY);
            return downgradeRoDb;
        }
        try {
            return getReadableDatabase();
        } catch (DowngradeBlockedException e) {
            File dbFile = appCtx.getDatabasePath(DB_NAME);
            downgradeRoDb = SQLiteDatabase.openDatabase(dbFile.getPath(), null, SQLiteDatabase.OPEN_READONLY);
            return downgradeRoDb;
        }
    }

    public String dispatch(String cmd, String payloadJson) {
        String c = cmd == null ? "" : cmd.trim();
        // export/restore 的文件段自取独占锁；共享锁不可升级，故此处不罩。
        boolean fileCmd = "db.exportEncryptedDb".equals(c)
                || "db.restoreEncryptedDb".equals(c);
        if (!fileCmd) DB_FILE_RW_LOCK.readLock().lock();
        try {
            return dispatchInternal(c, payloadJson);
        } finally {
            if (!fileCmd) DB_FILE_RW_LOCK.readLock().unlock();
        }
    }

    private String dispatchInternal(String c, String payloadJson) {
        try {
            JSONObject p = (payloadJson != null && payloadJson.trim().startsWith("{"))
                    ? new JSONObject(payloadJson) : new JSONObject();
            if ("db.status".equals(c)) {
                return handleStatus().toString();
            } else if ("db.bootstrap".equals(c)) {
                return handleBootstrap().toString();
            } else if ("db.migrateFromLocalStorage".equals(c)) {
                return handleMigrateFromLocalStorage(p).toString();
            } else if ("db.syncStations".equals(c)) {
                return handleSyncStations(p).toString();
            } else if ("db.syncLedger".equals(c)) {
                return handleSyncLedger(p).toString();
            } else if ("db.clearLedger".equals(c)) {
                return handleClearLedger(p).toString();
            } else if ("db.syncChatSessions".equals(c)) {
                return handleSyncChatSessions(p).toString();
            } else if ("db.exportChatSessions".equals(c)) {
                return handleExportChatSessions().toString();
            } else if ("db.listMessages".equals(c)) {
                return handleListMessages(p).toString();
            } else if ("db.putDraft".equals(c)) {
                return handlePutDraft(p).toString();
            } else if ("db.putKv".equals(c)) {
                return handlePutKv(p).toString();
            } else if ("db.putKvBatch".equals(c)) {
                return handlePutKvBatch(p).toString();
            } else if ("db.getKv".equals(c)) {
                return handleGetKv(p).toString();
            } else if ("db.syncTelemetry".equals(c)) {
                return handleSyncTelemetry(p).toString();
            } else if ("db.checkpoint".equals(c)) {
                return handleCheckpoint().toString();
            } else if ("db.setStorageMode".equals(c)) {
                return handleSetStorageMode(p).toString();
            } else if ("db.exportEncryptedDb".equals(c)) {
                return handleExportEncryptedDb(p).toString();
            } else if ("db.restoreEncryptedDb".equals(c)) {
                return handleRestoreEncryptedDb(p).toString();
            }
            return errJson("unknown db cmd: " + c);
        } catch (Throwable t) {
            MirrorNativeKit.appendDiagLogEx(appCtx, "WARN", "sqlite", c, 0,
                    MirrorNativeKit.formatThrowableBrief(t), false);
            return errJson(t.getMessage() != null ? t.getMessage() : String.valueOf(t));
        }
    }

    private static String errJson(String msg) {
        try {
            return new JSONObject().put("ok", false).put("error", msg == null ? "db error" : msg).toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"db error\"}";
        }
    }

    private long countActiveRows(SQLiteDatabase db, String table, boolean hasSoftDelete) {
        try { return countActiveRowsStrict(db, table, hasSoftDelete); } catch (Throwable ignored) { return 0L; }
    }

    private long countActiveRowsStrict(SQLiteDatabase db, String table, boolean hasSoftDelete) throws Exception {
        Cursor c = null;
        try {
            String sql = hasSoftDelete ? ("SELECT COUNT(*) FROM " + table + " WHERE deleted_at IS NULL") : ("SELECT COUNT(*) FROM " + table);
            c = db.rawQuery(sql, null);
            if (c != null && c.moveToFirst()) return c.getLong(0);
            throw new IllegalStateException("查询表 " + table + " 行数返回空结果");
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }

    private int queryPragmaUserVersion(SQLiteDatabase db) {
        Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA user_version", null);
            return (c != null && c.moveToFirst()) ? c.getInt(0) : 0;
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }

    private void verifySqliteDbIntegrity(SQLiteDatabase db, int expectedUserVersion) throws Exception {
        Cursor ic = null;
        try {
            ic = db.rawQuery("PRAGMA integrity_check", null);
            if (ic == null || !ic.moveToFirst()) throw new IllegalStateException("数据库完整性校验无返回");
            String first = ic.getString(0);
            if (!"ok".equalsIgnoreCase(first == null ? "" : first.trim()) || ic.moveToNext()) {
                throw new IllegalStateException("数据库完整性校验失败: " + (first == null ? "corrupt" : first));
            }
        } finally {
            if (ic != null) try { ic.close(); } catch (Exception ignored) {}
        }
        int actualVer = queryPragmaUserVersion(db);
        if (actualVer <= 0 || actualVer > DB_VERSION) throw new IllegalStateException("数据库实际版本 (v" + actualVer + ") 不受当前应用支持 (v" + DB_VERSION + ")");
        if (expectedUserVersion > 0 && actualVer != expectedUserVersion) throw new IllegalStateException("数据库实际版本 (v" + actualVer + ") 与备份封套版本 (v" + expectedUserVersion + ") 不一致");
        String[] requiredTables = new String[]{"stations", "accounts", "chat_sessions", "chat_messages", "kv_settings", "migration_meta"};
        Set<String> found = new HashSet<String>();
        Cursor tc = null;
        try {
            tc = db.rawQuery("SELECT name FROM sqlite_master WHERE type = 'table'", null);
            while (tc != null && tc.moveToNext()) { String tName = tc.getString(0); if (tName != null) found.add(tName); }
        } finally {
            if (tc != null) try { tc.close(); } catch (Exception ignored) {}
        }
        for (int i = 0; i < requiredTables.length; i++) {
            if (!found.contains(requiredTables[i])) throw new IllegalStateException("备份库缺少必需数据表: " + requiredTables[i]);
        }
    }

    private String getMetaValue(SQLiteDatabase db, String key) {
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT value FROM migration_meta WHERE key = ?", new String[]{key});
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Throwable ignored) {
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
        return null;
    }

    private void putMetaValue(SQLiteDatabase db, String key, String value) {
        ContentValues cv = new ContentValues();
        cv.put("key", key);
        cv.put("value", value == null ? "" : value);
        upsertRow(db, "migration_meta", cv, "key = ?", new String[]{key});
    }

    private JSONObject handleStatus() throws Exception {
        SQLiteDatabase db = openDbForRead();
        File f = appCtx.getDatabasePath(DB_NAME);
        String migratedAt = getMetaValue(db, "migrated_from_ls_at");
        String verifyCounts = getMetaValue(db, "verify_counts");
        JSONObject counts = new JSONObject();
        counts.put("stations", countActiveRows(db, "stations", true));
        counts.put("accounts", countActiveRows(db, "accounts", true));
        counts.put("models_cache", countActiveRows(db, "models_cache", false));
        counts.put("checkin_ledger", countActiveRows(db, "checkin_ledger", false));
        counts.put("chat_sessions", countActiveRows(db, "chat_sessions", true));
        counts.put("chat_messages", countActiveRows(db, "chat_messages", false));
        counts.put("workspace_memories", countActiveRows(db, "workspace_memories", false));
        counts.put("kv_settings", countActiveRows(db, "kv_settings", false));

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("schemaVersion", DB_VERSION);
        out.put("readOnly", readOnlyDowngrade);
        String sMode = getMetaValue(db, "storage_mode");
        if (sMode == null || sMode.length() == 0 || "dual".equals(sMode)) sMode = "sqlite_only";
        out.put("storageMode", sMode);
        out.put("migrated", migratedAt != null && migratedAt.length() > 0);
        out.put("migratedAt", migratedAt == null ? "" : migratedAt);
        out.put("dbBytes", f != null && f.exists() ? f.length() : 0L);
        out.put("counts", counts);
        if (verifyCounts != null && verifyCounts.length() > 0) out.put("verifyCounts", verifyCounts);
        return out;
    }

    /* 批一: 备份用全量聊天导出。bootstrap 只给最近 120 会话×50 条,
       拿它冒充全量备份会静默丢旧会话。超 8MB 明说 truncated。 */
    private JSONObject handleExportChatSessions() throws Exception {
        SQLiteDatabase db = openDbForRead();
        JSONObject out = new JSONObject();
        JSONArray sessArr = new JSONArray();
        long totalChars = 0;
        boolean truncated = false;
        Cursor cch = null;
        try {
            cch = db.rawQuery(
                    "SELECT id, extra_json FROM chat_sessions WHERE deleted_at IS NULL ORDER BY updated_at DESC",
                    null);
            while (cch != null && cch.moveToNext()) {
                String sid = cch.getString(0);
                String sExtra = cch.getString(1);
                JSONObject sObj = (sExtra != null && sExtra.startsWith("{")) ? new JSONObject(sExtra) : new JSONObject();
                sObj.put("id", sid);
                JSONArray msgs = new JSONArray();
                Cursor cm = null;
                try {
                    cm = db.rawQuery(
                            "SELECT seq, role, content, model_id, station_id, meta_json FROM chat_messages WHERE session_id = ? ORDER BY seq ASC",
                            new String[]{sid});
                    while (cm != null && cm.moveToNext()) {
                        String mMeta = cm.getString(5);
                        JSONObject mObj = (mMeta != null && mMeta.startsWith("{")) ? new JSONObject(mMeta) : new JSONObject();
                        mObj.put("_seq", cm.getInt(0));
                        if (!cm.isNull(1)) mObj.put("role", cm.getString(1));
                        if (!cm.isNull(2)) mObj.put("content", cm.getString(2));
                        if (!cm.isNull(3) && !mObj.has("model")) mObj.put("model", cm.getString(3));
                        if (!cm.isNull(4) && !mObj.has("stId")) mObj.put("stId", cm.getString(4));
                        msgs.put(mObj);
                    }
                } finally {
                    if (cm != null) try { cm.close(); } catch (Exception ignored) {}
                }
                sObj.put("messages", msgs);
                sObj.put("_hasMoreMessages", false);
                totalChars += sObj.toString().length();
                if (totalChars > 8L * 1024 * 1024) { truncated = true; break; }
                sessArr.put(sObj);
            }
        } finally {
            if (cch != null) try { cch.close(); } catch (Exception ignored) {}
        }
        out.put("ok", true);
        out.put("chatSessions", sessArr);
        out.put("truncated", truncated);
        return out;
    }

    private JSONObject handleBootstrap() throws Exception {
        SQLiteDatabase db = openDbForRead();
        String migratedAt = getMetaValue(db, "migrated_from_ls_at");
        boolean migrated = migratedAt != null && migratedAt.length() > 0;
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("schemaVersion", DB_VERSION);
        String bMode = getMetaValue(db, "storage_mode");
        if (bMode == null || bMode.length() == 0 || "dual".equals(bMode)) bMode = "sqlite_only";
        out.put("storageMode", bMode);
        out.put("readOnly", readOnlyDowngrade);
        out.put("migrated", migrated);
        if (!migrated) return out;

        // 1. Reconstruct full stations array faithfully from stations + accounts + extra_json
        JSONArray stArr = new JSONArray();
        Cursor cs = null;
        try {
            cs = db.rawQuery(
                    "SELECT id, name, base_url, kind, currency, sort_order, pinned, note, extra_json, created_at "
                            + "FROM stations WHERE deleted_at IS NULL ORDER BY sort_order ASC, created_at ASC", null);
            while (cs != null && cs.moveToNext()) {
                String stId = cs.getString(0);
                String extra = cs.getString(8);
                JSONObject stObj = (extra != null && extra.startsWith("{")) ? new JSONObject(extra) : new JSONObject();
                stObj.put("id", stId);
                if (!cs.isNull(1)) stObj.put("name", cs.getString(1));
                if (!cs.isNull(2)) stObj.put("siteUrl", cs.getString(2));
                if (!cs.isNull(7) && !stObj.has("remark")) stObj.put("remark", cs.getString(7));

                JSONArray accts = new JSONArray();
                Cursor ca = null;
                try {
                    ca = db.rawQuery(
                            "SELECT acct_id, label, extra_json FROM accounts "
                                    + "WHERE station_id = ? AND deleted_at IS NULL ORDER BY created_at ASC",
                            new String[]{stId});
                    while (ca != null && ca.moveToNext()) {
                        String aExtra = ca.getString(2);
                        JSONObject aObj = (aExtra != null && aExtra.startsWith("{")) ? new JSONObject(aExtra) : new JSONObject();
                        aObj.put("id", ca.getString(0));
                        if (!ca.isNull(1)) aObj.put("label", ca.getString(1));
                        accts.put(aObj);
                    }
                } finally {
                    if (ca != null) try { ca.close(); } catch (Exception ignored) {}
                }
                if (accts.length() > 0) stObj.put("accounts", accts);
                stArr.put(stObj);
            }
        } finally {
            if (cs != null) try { cs.close(); } catch (Exception ignored) {}
        }
        out.put("stations", stArr);

        // 2. Checkin ledger (latest 2000 entries, matching the JS cap)
        JSONArray ledgerArr = new JSONArray();
        Cursor cl = null;
        try {
            cl = db.rawQuery(
                    "SELECT extra_json FROM ("
                            + "SELECT extra_json, created_at FROM checkin_ledger ORDER BY created_at DESC LIMIT 2000"
                            + ") ORDER BY created_at ASC", null);
            while (cl != null && cl.moveToNext()) {
                String raw = cl.getString(0);
                if (raw != null && raw.startsWith("{")) ledgerArr.put(new JSONObject(raw));
            }
        } finally {
            if (cl != null) try { cl.close(); } catch (Exception ignored) {}
        }
        out.put("ckLedger", ledgerArr);

        // 3. Chat sessions (with messages attached, ordered by updated_at DESC, capped at recent 120 sessions)
        int totalChatSessCnt = 0;
        Cursor cchCnt = null;
        try {
            cchCnt = db.rawQuery("SELECT COUNT(*) FROM chat_sessions WHERE deleted_at IS NULL", null);
            if (cchCnt != null && cchCnt.moveToFirst()) totalChatSessCnt = cchCnt.getInt(0);
        } finally {
            if (cchCnt != null) try { cchCnt.close(); } catch (Exception ignored) {}
        }
        JSONArray sessArr = new JSONArray();
        java.util.ArrayList<String> sessIds = new java.util.ArrayList<String>();
        java.util.HashMap<String, JSONObject> sessById = new java.util.HashMap<String, JSONObject>();
        Cursor cch = null;
        try {
            cch = db.rawQuery(
                    "SELECT id, extra_json, draft FROM chat_sessions WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 120",
                    null);
            while (cch != null && cch.moveToNext()) {
                String sid = cch.getString(0);
                String sExtra = cch.getString(1);
                String sDraft = cch.isNull(2) ? null : cch.getString(2);
                JSONObject sObj = (sExtra != null && sExtra.startsWith("{")) ? new JSONObject(sExtra) : new JSONObject();
                sObj.put("id", sid);
                if (sDraft != null && sDraft.length() > 0) sObj.put("draft", sDraft);
                sessArr.put(sObj);
                sessIds.add(sid);
                sessById.put(sid, sObj);
            }
        } finally {
            if (cch != null) try { cch.close(); } catch (Exception ignored) {}
        }
        // S-P0-1: 用 2 次批量查询替代最多 240 次 N+1 逐会话查询，大幅缩短冷启主线程阻塞
        if (!sessIds.isEmpty()) {
            StringBuilder inPh = new StringBuilder();
            String[] inArgs = new String[sessIds.size()];
            for (int si = 0; si < sessIds.size(); si++) {
                if (si > 0) inPh.append(',');
                inPh.append('?');
                inArgs[si] = sessIds.get(si);
            }
            java.util.HashMap<String, Integer> msgCounts = new java.util.HashMap<String, Integer>();
            Cursor ccAll = null;
            try {
                ccAll = db.rawQuery(
                        "SELECT session_id, COUNT(*) FROM chat_messages WHERE session_id IN (" + inPh + ") GROUP BY session_id",
                        inArgs);
                while (ccAll != null && ccAll.moveToNext()) {
                    msgCounts.put(ccAll.getString(0), ccAll.getInt(1));
                }
            } finally {
                if (ccAll != null) try { ccAll.close(); } catch (Exception ignored) {}
            }
            java.util.HashMap<String, java.util.ArrayList<JSONObject>> msgsBySess = new java.util.HashMap<String, java.util.ArrayList<JSONObject>>();
            java.util.HashMap<String, Integer> oldestSeqBySess = new java.util.HashMap<String, Integer>();
            Cursor cmAll = null;
            try {
                cmAll = db.rawQuery(
                        "SELECT session_id, seq, role, content, model_id, station_id, meta_json, created_at "
                                + "FROM chat_messages WHERE session_id IN (" + inPh + ") ORDER BY session_id ASC, seq DESC",
                        inArgs);
                while (cmAll != null && cmAll.moveToNext()) {
                    String sid = cmAll.getString(0);
                    java.util.ArrayList<JSONObject> list = msgsBySess.get(sid);
                    if (list == null) { list = new java.util.ArrayList<JSONObject>(); msgsBySess.put(sid, list); }
                    if (list.size() >= 50) continue;
                    int seq = cmAll.getInt(1);
                    Integer curOld = oldestSeqBySess.get(sid);
                    if (curOld == null || seq < curOld) oldestSeqBySess.put(sid, seq);
                    String mMeta = cmAll.getString(6);
                    JSONObject mObj = (mMeta != null && mMeta.startsWith("{")) ? new JSONObject(mMeta) : new JSONObject();
                    mObj.put("_seq", seq);
                    if (!cmAll.isNull(2)) mObj.put("role", cmAll.getString(2));
                    if (!cmAll.isNull(3)) mObj.put("content", cmAll.getString(3));
                    if (!cmAll.isNull(4) && !mObj.has("model")) mObj.put("model", cmAll.getString(4));
                    if (!cmAll.isNull(5) && !mObj.has("stId")) mObj.put("stId", cmAll.getString(5));
                    list.add(mObj);
                }
            } finally {
                if (cmAll != null) try { cmAll.close(); } catch (Exception ignored) {}
            }
            for (String sid : sessIds) {
                JSONObject sObj = sessById.get(sid);
                if (sObj == null) continue;
                java.util.ArrayList<JSONObject> revList = msgsBySess.get(sid);
                JSONArray msgs = new JSONArray();
                if (revList != null) {
                    for (int ri = revList.size() - 1; ri >= 0; ri--) msgs.put(revList.get(ri));
                }
                int totalMsgCnt = msgCounts.containsKey(sid) ? msgCounts.get(sid) : msgs.length();
                int oldestSeq = oldestSeqBySess.containsKey(sid) ? oldestSeqBySess.get(sid) : Integer.MAX_VALUE;
                sObj.put("messages", msgs);
                if (totalMsgCnt > msgs.length() && oldestSeq > 0 && oldestSeq < Integer.MAX_VALUE) {
                    sObj.put("_hasMoreMessages", true);
                    sObj.put("_oldestSeq", oldestSeq);
                    sObj.put("_totalMessages", totalMsgCnt);
                } else {
                    sObj.put("_hasMoreMessages", false);
                    sObj.put("_oldestSeq", 0);
                    sObj.put("_totalMessages", msgs.length());
                }
            }
        }
        out.put("chatSessions", sessArr);
        out.put("chatSessionsTotal", totalChatSessCnt);
        out.put("chatSessionsTruncated", totalChatSessCnt > sessArr.length());
        long nextPageEpoch;
        synchronized (this) {
            nextPageEpoch = ++currentPageEpoch;
        }
        out.put("pageEpoch", nextPageEpoch);

        // 4. KV settings & workspace memories
        JSONObject kvMap = new JSONObject();
        Cursor ck = null;
        try {
            ck = db.rawQuery("SELECT key, value FROM kv_settings", null);
            while (ck != null && ck.moveToNext()) {
                kvMap.put(ck.getString(0), ck.getString(1));
            }
        } finally {
            if (ck != null) try { ck.close(); } catch (Exception ignored) {}
        }
        out.put("kv", kvMap);

        JSONObject wsMem = new JSONObject();
        Cursor cw = null;
        try {
            cw = db.rawQuery("SELECT ws_id, payload_json FROM workspace_memories", null);
            while (cw != null && cw.moveToNext()) {
                String raw = cw.getString(1);
                if (raw != null && raw.startsWith("{")) wsMem.put(cw.getString(0), new JSONObject(raw));
            }
        } finally {
            if (cw != null) try { cw.close(); } catch (Exception ignored) {}
        }
        out.put("wsMemories", wsMem);

        JSONObject rcMap = new JSONObject();
        Cursor crc = null;
        try {
            crc = db.rawQuery("SELECT cache_key, extra_json FROM route_cache", null);
            while (crc != null && crc.moveToNext()) {
                String raw = crc.getString(1);
                if (raw != null && raw.startsWith("{")) rcMap.put(crc.getString(0), new JSONObject(raw));
            }
        } finally {
            if (crc != null) try { crc.close(); } catch (Exception ignored) {}
        }
        out.put("routeCache", rcMap);

        JSONObject mpMap = new JSONObject();
        Cursor cmp = null;
        try {
            cmp = db.rawQuery("SELECT station_id, model_id, extra_json FROM model_pricing", null);
            while (cmp != null && cmp.moveToNext()) {
                String stId = cmp.getString(0);
                String mid = cmp.getString(1);
                String raw = cmp.getString(2);
                if (stId == null || mid == null || raw == null) continue;
                JSONObject stObj = mpMap.optJSONObject(stId);
                if (stObj == null) { stObj = new JSONObject(); mpMap.put(stId, stObj); }
                if (raw.startsWith("{")) stObj.put(mid, new JSONObject(raw));
                else stObj.put(mid, raw);
            }
        } finally {
            if (cmp != null) try { cmp.close(); } catch (Exception ignored) {}
        }
        out.put("modelPricing", mpMap);

        JSONObject mhObj = null;
        Cursor cmhKv = null;
        try {
            cmhKv = db.rawQuery("SELECT value FROM kv_settings WHERE key = ?", new String[]{"relayChatModelHealth_v1"});
            if (cmhKv != null && cmhKv.moveToFirst()) {
                String raw = cmhKv.getString(0);
                if (raw != null && raw.startsWith("{")) mhObj = new JSONObject(raw);
            }
        } catch (Exception ignoredMhRead) {
        } finally {
            if (cmhKv != null) try { cmhKv.close(); } catch (Exception ignored) {}
        }
        if (mhObj == null) {
            JSONObject hFallback = new JSONObject();
            JSONObject mbFallback = new JSONObject();
            Cursor cmh = null;
            try {
                cmh = db.rawQuery("SELECT station_id, model_id, status, latency_ms, breaker_until, checked_at, fail_reason, extra_json FROM model_health", null);
                while (cmh != null && cmh.moveToNext()) {
                    String stId = cmh.getString(0);
                    String mid = cmh.getString(1);
                    if (stId == null || mid == null) continue;
                    String k = (mid.contains("::") || stId.isEmpty()) ? mid : (stId + "|" + mid);
                    String rawEx = cmh.getString(7);
                    String status = cmh.getString(2);
                    long brUntil = cmh.getLong(4);
                    if ("breaker".equals(status) && brUntil > 0L) {
                        JSONObject bv = (rawEx != null && rawEx.startsWith("{")) ? new JSONObject(rawEx) : new JSONObject();
                        if (!bv.has("until")) bv.put("until", brUntil);
                        mbFallback.put(k, bv);
                    } else if (rawEx != null && rawEx.startsWith("{")) {
                        hFallback.put(k, new JSONObject(rawEx));
                    }
                }
            } catch (Exception ignoredMhTbl) {
            } finally {
                if (cmh != null) try { cmh.close(); } catch (Exception ignored) {}
            }
            if (hFallback.length() > 0 || mbFallback.length() > 0) {
                mhObj = new JSONObject();
                mhObj.put("health", hFallback);
                mhObj.put("mBreaker", mbFallback);
            }
        }
        if (mhObj != null) out.put("modelHealth", mhObj);
        return out;
    }

    private JSONObject handleMigrateFromLocalStorage(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        String existingMig = getMetaValue(db, "migrated_from_ls_at");
        if (existingMig != null && existingMig.length() > 0 && !p.optBoolean("force", false)) {
            JSONObject already = new JSONObject();
            already.put("ok", true);
            already.put("alreadyMigrated", true);
            already.put("migratedAt", existingMig);
            return already;
        }

        JSONArray stations = p.optJSONArray("stations");
        JSONArray ckLedger = p.optJSONArray("ckLedger");
        JSONArray lsSessions = p.optJSONArray("chatSessions");
        JSONObject kv = p.optJSONObject("kv");
        if (kv == null) kv = new JSONObject();
        JSONObject wsMemories = p.optJSONObject("wsMemories");
        if (wsMemories == null) wsMemories = new JSONObject();
        JSONObject telemetry = p.optJSONObject("telemetry");

        // Merge localStorage sessions + ALL native WorkspaceKit archived sessions (deduped by id)
        JSONArray chatSessions = new JSONArray();
        Set<String> mergedSessIds = new HashSet<String>();
        if (lsSessions != null) {
            for (int i = 0; i < lsSessions.length(); i++) {
                JSONObject s = lsSessions.optJSONObject(i);
                if (s == null) continue;
                String sid = s.optString("id", "").trim();
                if (sid.length() == 0 || !mergedSessIds.add(sid)) continue;
                chatSessions.put(s);
            }
        }
        try {
            JSONArray nativeArcs = WorkspaceKit.listAllWorkspaceArchivesForMigration(appCtx);
            for (int i = 0; i < nativeArcs.length(); i++) {
                JSONObject arc = nativeArcs.optJSONObject(i);
                if (arc == null) continue;
                String wid = arc.optString("wsId", "ws_workstation");
                JSONObject arcMem = arc.optJSONObject("memory");
                if (arcMem != null && !wsMemories.has(wid)) {
                    wsMemories.put(wid, arcMem);
                }
                JSONArray arcSess = arc.optJSONArray("sessions");
                if (arcSess != null) {
                    for (int j = 0; j < arcSess.length(); j++) {
                        JSONObject ps = arcSess.optJSONObject(j);
                        if (ps == null) continue;
                        String sid = ps.optString("id", "").trim();
                        if (sid.length() == 0 || !mergedSessIds.add(sid)) continue;
                        if (ps.optString("wsId", "").length() == 0) ps.put("wsId", wid);
                        chatSessions.put(ps);
                    }
                }
            }
        } catch (Throwable ignoredNativeArcs) {}

        // Collect all drafts (localStorage drafts map + native WorkspaceKit drafts)
        JSONObject mergedDrafts = new JSONObject();
        JSONObject lsDrafts = p.optJSONObject("drafts");
        if (lsDrafts != null) {
            Iterator<String> dit = lsDrafts.keys();
            while (dit.hasNext()) {
                String dk = dit.next();
                String dv = lsDrafts.optString(dk, "");
                if (dk != null && dk.length() > 0 && dv.length() > 0) mergedDrafts.put(dk, dv);
            }
        }
        try {
            String nativeDraftsRaw = WorkspaceKit.listChatDraftsJson(appCtx);
            if (nativeDraftsRaw != null && nativeDraftsRaw.startsWith("[")) {
                JSONArray ndArr = new JSONArray(nativeDraftsRaw);
                for (int i = 0; i < ndArr.length(); i++) {
                    JSONObject nd = ndArr.optJSONObject(i);
                    if (nd == null) continue;
                    String dsid = nd.optString("sessId", nd.optString("sessionId", "")).trim();
                    if (dsid.length() > 0) mergedDrafts.put(dsid, nd.toString());
                }
            }
        } catch (Throwable ignoredNativeDrafts) {}

        // Attach matching drafts to chatSessions; keep orphan drafts in kv_settings
        for (int i = 0; i < chatSessions.length(); i++) {
            JSONObject s = chatSessions.optJSONObject(i);
            if (s == null) continue;
            String sid = s.optString("id", "").trim();
            if (sid.length() > 0 && mergedDrafts.has(sid)) {
                s.put("draft", mergedDrafts.optString(sid, ""));
            }
        }
        Iterator<String> mdIt = mergedDrafts.keys();
        while (mdIt.hasNext()) {
            String dsid = mdIt.next();
            if (dsid != null && dsid.length() > 0 && !mergedSessIds.contains(dsid)) {
                kv.put("relayChatDraft_" + dsid, mergedDrafts.optString(dsid, ""));
            }
        }

        int expectStations = 0;
        int expectAccounts = 0;
        int expectLedger = 0;
        int expectSessions = 0;
        int expectMessages = 0;
        double expectBalSum = 0.0;
        double expectLedgerSum = 0.0;

        db.beginTransaction();
        try {
            if (stations != null) {
                int[] sa = upsertStationsInTx(db, stations, true);
                expectStations = sa[0];
                expectAccounts = sa[1];
                for (int i = 0; i < stations.length(); i++) {
                    JSONObject st = stations.optJSONObject(i);
                    if (st == null || st.optString("id", "").length() == 0) continue;
                    JSONArray accts = st.optJSONArray("accounts");
                    if (accts != null && accts.length() > 0) {
                        for (int j = 0; j < accts.length(); j++) {
                            JSONObject a = accts.optJSONObject(j);
                            JSONObject lv = a != null ? a.optJSONObject("live") : null;
                            if (lv != null && lv.has("balance") && !lv.isNull("balance")) {
                                double b = lv.optDouble("balance", Double.NaN);
                                if (!Double.isNaN(b) && !Double.isInfinite(b)) expectBalSum += b;
                            }
                        }
                    } else {
                        JSONObject lv = st.optJSONObject("live");
                        if (lv != null && lv.has("balance") && !lv.isNull("balance")) {
                            double b = lv.optDouble("balance", Double.NaN);
                            if (!Double.isNaN(b) && !Double.isInfinite(b)) expectBalSum += b;
                        }
                    }
                }
            }
            if (ckLedger != null) {
                expectLedger = upsertLedgerInTx(db, ckLedger);
                for (int i = 0; i < ckLedger.length(); i++) {
                    JSONObject e = ckLedger.optJSONObject(i);
                    if (e != null) {
                        double u = e.optDouble("usd", 0.0);
                        if (!Double.isNaN(u) && !Double.isInfinite(u)) expectLedgerSum += u;
                    }
                }
            }
            if (chatSessions != null) {
                int[] sm = upsertChatSessionsInTx(db, chatSessions, true);
                expectSessions = sm[0];
                expectMessages = sm[1];
            }
            if (wsMemories != null) {
                upsertWsMemoriesInTx(db, wsMemories);
            }
            if (telemetry != null) {
                upsertTelemetryInTx(db, telemetry);
            }
            if (kv != null) {
                upsertKvInTx(db, kv);
            }

            // Step 1 Verification: reconcile row counts AND numeric checksums inside the transaction!
            long actualStations = countActiveRows(db, "stations", true);
            long actualAccounts = countActiveRows(db, "accounts", true);
            long actualLedger = countActiveRows(db, "checkin_ledger", false);
            long actualSessions = countActiveRows(db, "chat_sessions", true);
            long actualMessages = countActiveRows(db, "chat_messages", false);

            if (actualStations < expectStations || actualAccounts < expectAccounts
                    || actualLedger < expectLedger || actualSessions < expectSessions
                    || actualMessages < expectMessages) {
                throw new Exception("迁移对账失败：写入行数与源数据不匹配 (st=" + actualStations + "/" + expectStations
                        + ", acct=" + actualAccounts + "/" + expectAccounts
                        + ", ledger=" + actualLedger + "/" + expectLedger
                        + ", sess=" + actualSessions + "/" + expectSessions
                        + ", msg=" + actualMessages + "/" + expectMessages + ")");
            }

            double actualBalSum = sumColumn(db, "SELECT COALESCE(SUM(balance), 0.0) FROM accounts WHERE deleted_at IS NULL AND balance IS NOT NULL");
            double actualLedgerSum = sumColumn(db, "SELECT COALESCE(SUM(usd_equiv), 0.0) FROM checkin_ledger");
            if (Math.abs(actualBalSum - expectBalSum) > 0.01) {
                throw new Exception("迁移余额校验不一致 (db=" + actualBalSum + ", src=" + expectBalSum + ")");
            }
            if (actualLedgerSum + 0.01 < expectLedgerSum) {
                throw new Exception("迁移账本总额校验不一致 (db=" + actualLedgerSum + ", src=" + expectLedgerSum + ")");
            }

            String nowStr = String.valueOf(System.currentTimeMillis());
            JSONObject verifyObj = new JSONObject();
            verifyObj.put("stations", actualStations);
            verifyObj.put("accounts", actualAccounts);
            verifyObj.put("checkin_ledger", actualLedger);
            verifyObj.put("chat_sessions", actualSessions);
            verifyObj.put("chat_messages", actualMessages);

            JSONObject sumObj = new JSONObject();
            sumObj.put("balanceSum", Math.round(actualBalSum * 10000.0) / 10000.0);
            sumObj.put("ledgerUsdSum", Math.round(actualLedgerSum * 10000.0) / 10000.0);

            putMetaValue(db, "migrated_from_ls_at", nowStr);
            putMetaValue(db, "storage_mode", "sqlite_only");
            putMetaValue(db, "source_version", p.optString("appVersion", "v4.2.2"));
            putMetaValue(db, "verify_counts", verifyObj.toString());
            putMetaValue(db, "verify_checksums", sumObj.toString());

            db.setTransactionSuccessful();

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("migratedAt", nowStr);
            out.put("counts", verifyObj);
            out.put("checksums", sumObj);
            return out;
        } finally {
            db.endTransaction();
        }
    }

    private double sumColumn(SQLiteDatabase db, String sql) {
        Cursor c = null;
        try {
            c = db.rawQuery(sql, null);
            return (c != null && c.moveToFirst()) ? c.getDouble(0) : 0.0;
        } catch (Throwable ignored) {
            return 0.0;
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }

    /** Soft-delete keeps only a tombstone (id + deleted_at): plaintext
     *  titles/drafts/extra_json and chat messages are scrubbed so a
     *  deleted row cannot leak content via DB file inspection. */
    private void scrubSoftDeleted(SQLiteDatabase db, String table, String id, long now) {
        ContentValues dcv = new ContentValues();
        dcv.put("deleted_at", now);
        dcv.put("updated_at", now);
        if ("chat_sessions".equals(table)) {
            dcv.putNull("title"); dcv.putNull("draft"); dcv.putNull("extra_json");
            dcv.putNull("station_id"); dcv.putNull("acct_id"); dcv.putNull("model_id");
            db.delete("chat_messages", "session_id = ?", new String[]{id});
        } else if ("stations".equals(table)) {
            dcv.putNull("name"); dcv.putNull("base_url"); dcv.putNull("note"); dcv.putNull("extra_json");
            db.delete("models_cache", "station_id = ?", new String[]{id});
        } else if ("accounts".equals(table)) {
            dcv.putNull("label"); dcv.putNull("vault_ref"); dcv.putNull("extra_json");
            dcv.putNull("balance"); dcv.putNull("checkin_status");
        }
        db.update(table, dcv, "id = ?", new String[]{id});
    }
    private void scrubPreexistingSoftDeleted(SQLiteDatabase db) {
        if (preexistingScrubbed) return;
        preexistingScrubbed = true;
        long now = System.currentTimeMillis();
        for (String table : new String[]{"chat_sessions", "stations", "accounts"}) {
            Cursor c = null;
            try {
                c = db.rawQuery("SELECT id FROM " + table
                        + " WHERE deleted_at IS NOT NULL AND extra_json IS NOT NULL", null);
                while (c != null && c.moveToNext()) scrubSoftDeleted(db, table, c.getString(0), now);
            } catch (Throwable ignored) {
            } finally { if (c != null) try { c.close(); } catch (Exception ignored) {} }
        }
    }

    private int[] upsertStationsInTx(SQLiteDatabase db, JSONArray stations, boolean softDeleteMissing) throws Exception {
        scrubPreexistingSoftDeleted(db);
        long now = System.currentTimeMillis();
        Set<String> seenStIds = new HashSet<String>();
        Set<String> seenAcctRowIds = new HashSet<String>();
        int stCnt = 0;
        int acctCnt = 0;

        for (int i = 0; i < stations.length(); i++) {
            JSONObject st = stations.optJSONObject(i);
            if (st == null) continue;
            String stId = st.optString("id", "").trim();
            if (stId.length() == 0) continue;
            seenStIds.add(stId);
            stCnt++;

            JSONObject stExtra = new JSONObject(st.toString());
            stExtra.remove("accounts"); // stored in accounts table

            ContentValues scv = new ContentValues();
            scv.put("name", st.optString("name", ""));
            scv.put("base_url", st.optString("siteUrl", ""));
            scv.put("kind", st.optString("adapterResolved", st.optString("type", "")));
            scv.put("currency", st.optString("voCurrency", st.optString("dispType", "USD")));
            scv.put("sort_order", i);
            scv.put("pinned", st.optBoolean("pinned", false) ? 1 : 0);
            scv.put("note", st.optString("remark", ""));
            scv.put("extra_json", stExtra.toString());
            scv.put("updated_at", now);
            scv.putNull("deleted_at");
            int stUpd = db.update("stations", scv, "id = ?", new String[]{stId});
            if (stUpd <= 0) {
                scv.put("id", stId);
                scv.put("created_at", st.optLong("addedAt", now));
                db.insertOrThrow("stations", null, scv);
            }

            JSONArray accts = st.optJSONArray("accounts");
            if (accts == null || accts.length() == 0) {
                accts = new JSONArray();
                JSONObject defA = new JSONObject(stExtra.toString());
                defA.put("id", st.optString("activeAcctId", "default"));
                defA.put("label", "主号");
                accts.put(defA);
            }

            for (int j = 0; j < accts.length(); j++) {
                JSONObject a = accts.optJSONObject(j);
                if (a == null) continue;
                String aid = a.optString("id", "default").trim();
                if (aid.length() == 0) aid = "default";
                String rowId = "default".equals(aid) ? stId : (stId + "__" + aid);
                seenAcctRowIds.add(rowId);
                acctCnt++;

                JSONObject live = a.optJSONObject("live");
                ContentValues acv = new ContentValues();
                acv.put("id", rowId);
                acv.put("station_id", stId);
                acv.put("acct_id", aid);
                acv.put("label", a.optString("label", "主号"));
                acv.put("auth_modes", st.optString("type", "newapi") + (st.optBoolean("webLogin", false) ? "+web" : ""));
                acv.put("vault_ref", "default".equals(aid) ? ("cred_" + stId) : ("cred_" + stId + "__" + aid));
                if (live != null && live.has("balance") && !live.isNull("balance")) {
                    double b = live.optDouble("balance", Double.NaN);
                    if (!Double.isNaN(b) && !Double.isInfinite(b)) acv.put("balance", b);
                    else acv.putNull("balance");
                } else {
                    acv.putNull("balance");
                }
                acv.put("balance_currency", st.optString("voCurrency", st.optString("dispType", "USD")));
                acv.put("balance_at", live != null ? live.optLong("updatedAt", 0L) : 0L);
                acv.put("checkin_status", a.optString("checkin", "pending"));
                acv.put("checkin_day", a.optString("checkinDay", ""));
                acv.put("last_checkin_at", a.optLong("lastKnownBalAt", 0L));
                acv.put("relogin_cooldown_until", a.optLong("reloginBlockAt", 0L));
                acv.put("extra_json", a.toString());
                acv.put("created_at", a.optLong("addedAt", now));
                acv.put("updated_at", now);
                acv.putNull("deleted_at");
                // created_at 只在新建行写入，更新不覆盖原创建时间。
                upsertRow(db, "accounts", acv, "id = ?", new String[]{rowId}, "created_at");

                // Sync per-account models_cache
                JSONArray models = a.optJSONArray("models");
                if (models != null) {
                    // kind 保留: 入参（对象条目 kind/type 或账号 modelKinds
                    // 映射）优先，其次沿用旧行 kind，都没有留空——不恒写
                    // chat 冒充已知类型。删行前先读旧值。
                    Map<String, String> oldKinds = new HashMap<String, String>();
                    Cursor ck = null;
                    try {
                        ck = db.rawQuery("SELECT model_id, kind FROM models_cache WHERE account_id = ?",
                                new String[]{rowId});
                        while (ck != null && ck.moveToNext()) {
                            String omid = ck.getString(0);
                            String okind = ck.getString(1);
                            if (omid != null && okind != null && okind.length() > 0) {
                                oldKinds.put(omid, okind);
                            }
                        }
                    } catch (Throwable ignoredKind) {
                    } finally {
                        if (ck != null) try { ck.close(); } catch (Exception ignored) {}
                    }
                    JSONObject kindMap = a.optJSONObject("modelKinds");
                    db.delete("models_cache", "account_id = ?", new String[]{rowId});
                    Set<String> delSet = new HashSet<String>();
                    JSONArray dm = a.optJSONArray("deletedModels");
                    if (dm != null) {
                        for (int di = 0; di < dm.length(); di++) delSet.add(dm.optString(di, ""));
                    }
                    android.database.sqlite.SQLiteStatement mStmt = db.compileStatement(
                            "INSERT INTO models_cache (account_id, station_id, model_id, kind, blacklisted, fetched_at) VALUES (?, ?, ?, ?, ?, ?)");
                    Set<String> insertedModels = new HashSet<String>();
                    try {
                    for (int mi = 0; mi < models.length(); mi++) {
                        // 入参兼容字符串 id 与对象 {id/model/model_id, kind/type}。
                        String mid;
                        String mkind = null;
                        JSONObject mObj = models.optJSONObject(mi);
                        if (mObj != null) {
                            mid = mObj.optString("id",
                                    mObj.optString("model", mObj.optString("model_id", ""))).trim();
                            mkind = mObj.optString("kind", mObj.optString("type", "")).trim();
                            if (mkind.length() == 0) mkind = null;
                        } else {
                            mid = models.optString(mi, "").trim();
                        }
                        if (mid.length() == 0 || !insertedModels.add(mid)) continue;
                        if (mkind == null && kindMap != null) {
                            String km = kindMap.optString(mid, "").trim();
                            if (km.length() > 0) mkind = km;
                        }
                        if (mkind == null) mkind = oldKinds.get(mid);
                        mStmt.clearBindings();
                        mStmt.bindString(1, rowId);
                        mStmt.bindString(2, stId);
                        mStmt.bindString(3, mid);
                        if (mkind != null && mkind.length() > 0) mStmt.bindString(4, mkind);
                        else mStmt.bindNull(4);
                        mStmt.bindLong(5, delSet.contains(mid) ? 1L : 0L);
                        mStmt.bindLong(6, now);
                        mStmt.executeInsert();
                    }
                    } finally {
                        try { mStmt.close(); } catch (Exception ignoredCloseStmt) {}
                    }
                }
            }
        }

        if (softDeleteMissing) {
            // Soft-delete stations no longer present in stations array
            Cursor cs = db.rawQuery("SELECT id FROM stations WHERE deleted_at IS NULL", null);
            try {
                while (cs != null && cs.moveToNext()) {
                    String oldId = cs.getString(0);
                    if (!seenStIds.contains(oldId)) scrubSoftDeleted(db, "stations", oldId, now);
                }
            } finally { if (cs != null) try { cs.close(); } catch (Exception ignored) {} }

            Cursor ca = db.rawQuery("SELECT id FROM accounts WHERE deleted_at IS NULL", null);
            try {
                while (ca != null && ca.moveToNext()) {
                    String oldAid = ca.getString(0);
                    if (!seenAcctRowIds.contains(oldAid)) scrubSoftDeleted(db, "accounts", oldAid, now);
                }
            } finally { if (ca != null) try { ca.close(); } catch (Exception ignored) {} }
        }
        MirrorNativeKit.invalidateStationOriginCache();
        return new int[]{stCnt, acctCnt};
    }

    private int upsertLedgerInTx(SQLiteDatabase db, JSONArray ledger) {
        int cnt = 0;
        for (int i = 0; i < ledger.length(); i++) {
            JSONObject e = ledger.optJSONObject(i);
            if (e == null) continue;
            // Deterministic id shared with JS/bg: one row per acct/day/currency.
            String detAcct = e.optString("acctKey", e.optString("stId", "x"));
            String detCur = e.optString("currency", "USD");
            String id = "lg_" + detAcct + "_" + e.optString("day", "") + "_" + detCur;
            try { e.put("id", id); } catch (Exception ignoredId) {}
            // Drop legacy duplicate rows for the same acct/day/currency.
            db.delete("checkin_ledger", "acct_key = ? AND day = ? AND currency = ? AND id <> ?",
                    new String[]{detAcct, e.optString("day", ""), detCur, id});
            ContentValues cv = new ContentValues();
            cv.put("id", id);
            cv.put("station_id", e.optString("stId", ""));
            cv.put("account_id", e.optString("acctKey", e.optString("stId", "")));
            cv.put("acct_key", e.optString("acctKey", ""));
            cv.put("day", e.optString("day", ""));
            double origAmt = e.has("origAmt") ? e.optDouble("origAmt", 0.0) : e.optDouble("usd", 0.0);
            double usdVal = e.optDouble("usd", 0.0);
            cv.put("orig_amt", Double.isNaN(origAmt) ? 0.0 : origAmt);
            cv.put("usd_equiv", Double.isNaN(usdVal) ? 0.0 : usdVal);
            cv.put("currency", e.optString("currency", "USD"));
            cv.put("source", e.optString("src", "checkin"));
            cv.put("extra_json", e.toString());
            cv.put("created_at", e.optLong("at", System.currentTimeMillis()));
            upsertRow(db, "checkin_ledger", cv, "id = ?", new String[]{id});
            cnt++;
        }
        return cnt;
    }

    private void pruneLedgerInTx(SQLiteDatabase db) {
        try {
            db.execSQL("DELETE FROM checkin_ledger WHERE id NOT IN "
                    + "(SELECT id FROM checkin_ledger ORDER BY created_at DESC LIMIT 2000)");
        } catch (Exception ignored) {}
    }

    private int[] upsertChatSessionsInTx(SQLiteDatabase db, JSONArray sessions, boolean softDeleteMissing) throws Exception {
        return upsertChatSessionsInTx(db, sessions, softDeleteMissing, null, null);
    }

    private int[] upsertChatSessionsInTx(SQLiteDatabase db, JSONArray sessions, boolean softDeleteMissing, JSONArray explicitDeletedIds) throws Exception {
        return upsertChatSessionsInTx(db, sessions, softDeleteMissing, explicitDeletedIds, null);
    }

    private int[] upsertChatSessionsInTx(SQLiteDatabase db, JSONArray sessions, boolean softDeleteMissing, JSONArray explicitDeletedIds, JSONArray explicitDeletedWsIds) throws Exception {
        scrubPreexistingSoftDeleted(db);
        long now = System.currentTimeMillis();
        Set<String> seenSess = new HashSet<String>();
        int sCnt = 0;
        int mCnt = 0;

        for (int i = 0; i < sessions.length(); i++) {
            JSONObject s = sessions.optJSONObject(i);
            if (s == null) continue;
            String sid = s.optString("id", "").trim();
            if (sid.length() == 0) continue;
            seenSess.add(sid);
            sCnt++;

            JSONArray msgs = s.optJSONArray("messages");
            JSONObject sExtra = new JSONObject(s.toString());
            sExtra.remove("messages"); // stored in chat_messages table

            JSONObject pkB = s.optJSONObject("pkTargetB");
            ContentValues scv = new ContentValues();
            scv.put("ws_id", s.optString("wsId", "ws_workstation"));
            scv.put("title", s.optString("title", ""));
            scv.put("station_id", s.optString("stId", ""));
            scv.put("acct_id", s.optString("acctId", "default"));
            scv.put("model_id", s.optString("model", ""));
            scv.put("model_b_id", pkB != null ? pkB.optString("model", "") : "");
            scv.put("mode", s.optString("mode", "task"));
            scv.put("ratio", s.optString("drawRatio", "auto"));
            scv.put("web_search", s.optBoolean("webSearch", false) ? 1 : 0);
            scv.put("thinking", s.optString("thinkingLevel", "auto"));
            if (s.has("draft")) scv.put("draft", s.optString("draft", ""));
            scv.put("extra_json", sExtra.toString());
            scv.put("updated_at", s.optLong("updatedAt", now));
            scv.putNull("deleted_at");
            int sessUpd = db.update("chat_sessions", scv, "id = ?", new String[]{sid});
            if (sessUpd <= 0) {
                scv.put("id", sid);
                if (!s.has("draft")) scv.put("draft", "");
                scv.put("created_at", s.optLong("createdAt", now));
                db.insertOrThrow("chat_sessions", null, scv);
            }

            if (msgs != null) {
                int oldestHint = s.optInt("_oldestSeq", 0);
                int baseSeq = oldestHint > 0 ? oldestHint : 0;
                if (baseSeq > 0) {
                    db.delete("chat_messages", "session_id = ? AND seq >= ?", new String[]{sid, String.valueOf(baseSeq)});
                } else if (!s.optBoolean("_hasMoreMessages", false)) {
                    db.delete("chat_messages", "session_id = ?", new String[]{sid});
                } else {
                    /* _hasMoreMessages=true 但缺少 _oldestSeq 时保护已有早期历史，避免全表清空 */
                    int maxExisting = -1;
                    Cursor cmx = db.rawQuery("SELECT MAX(seq) FROM chat_messages WHERE session_id = ?", new String[]{sid});
                    try { if (cmx != null && cmx.moveToFirst() && !cmx.isNull(0)) maxExisting = cmx.getInt(0); }
                    finally { if (cmx != null) try { cmx.close(); } catch (Exception ignored) {} }
                    baseSeq = Math.max(0, maxExisting + 1 - msgs.length());
                    db.delete("chat_messages", "session_id = ? AND seq >= ?", new String[]{sid, String.valueOf(baseSeq)});
                }
                for (int mi = 0; mi < msgs.length(); mi++) {
                    JSONObject m = msgs.optJSONObject(mi);
                    if (m == null) continue;
                    mCnt++;
                    JSONObject meta = new JSONObject(m.toString());
                    meta.remove("content"); // stored in content column to avoid duplication
                    JSONObject usage = m.optJSONObject("usage");
                    ContentValues mcv = new ContentValues();
                    mcv.put("session_id", sid);
                    mcv.put("seq", baseSeq + mi);
                    mcv.put("role", m.optString("role", ""));
                    mcv.put("content", m.optString("content", ""));
                    mcv.put("model_id", m.optString("model", ""));
                    mcv.put("station_id", m.optString("stId", ""));
                    mcv.put("tokens_in", usage != null ? usage.optInt("prompt_tokens", 0) : 0);
                    mcv.put("tokens_out", usage != null ? usage.optInt("completion_tokens", 0) : 0);
                    mcv.put("latency_ms", m.optInt("ttftMs", 0));
                    mcv.put("meta_json", meta.toString());
                    mcv.put("created_at", m.optLong("at", now));
                    long insMsgId = db.insertOrThrow("chat_messages", null, mcv);
                    if (insMsgId < 0L) {
                        throw new android.database.SQLException("chat_messages insert returned -1 for " + sid);
                    }
                }
            }
        }

        if (explicitDeletedIds != null) {
            for (int di = 0; di < explicitDeletedIds.length(); di++) {
                String delSid = explicitDeletedIds.optString(di, "").trim();
                if (delSid.length() > 0 && !seenSess.contains(delSid)) {
                    scrubSoftDeleted(db, "chat_sessions", delSid, now);
                }
            }
        }
        if (explicitDeletedWsIds != null) {
            for (int wi = 0; wi < explicitDeletedWsIds.length(); wi++) {
                String delWid = explicitDeletedWsIds.optString(wi, "").trim();
                if (delWid.length() == 0) continue;
                Cursor cws = db.rawQuery("SELECT id FROM chat_sessions WHERE ws_id = ? AND deleted_at IS NULL", new String[]{delWid});
                try {
                    while (cws != null && cws.moveToNext()) {
                        String oldWsSid = cws.getString(0);
                        if (!seenSess.contains(oldWsSid)) scrubSoftDeleted(db, "chat_sessions", oldWsSid, now);
                    }
                } finally { if (cws != null) try { cws.close(); } catch (Exception ignored) {} }
            }
        }
        if (softDeleteMissing) {
            int activeTotalInDb = 0;
            Cursor cTot = db.rawQuery("SELECT COUNT(*) FROM chat_sessions WHERE deleted_at IS NULL", null);
            try { if (cTot != null && cTot.moveToFirst()) activeTotalInDb = cTot.getInt(0); }
            finally { if (cTot != null) try { cTot.close(); } catch (Exception ignored) {} }
            /* E 修复：启动只拉取最近 120 个会话；若库内活跃会话已超过 120，禁止全局盲删未加载的旧会话 */
            if (activeTotalInDb <= 120) {
                Cursor cs = db.rawQuery("SELECT id FROM chat_sessions WHERE deleted_at IS NULL", null);
                try {
                    while (cs != null && cs.moveToNext()) {
                        String oldSid = cs.getString(0);
                        if (!seenSess.contains(oldSid)) scrubSoftDeleted(db, "chat_sessions", oldSid, now);
                    }
                } finally { if (cs != null) try { cs.close(); } catch (Exception ignored) {} }
            }
        }
        return new int[]{sCnt, mCnt};
    }

    private void upsertWsMemoriesInTx(SQLiteDatabase db, JSONObject wsMemories) {
        long now = System.currentTimeMillis();
        Iterator<String> it = wsMemories.keys();
        while (it.hasNext()) {
            String wid = it.next();
            Object v = wsMemories.opt(wid);
            if (wid == null || v == null) continue;
            ContentValues cv = new ContentValues();
            cv.put("ws_id", wid);
            cv.put("payload_json", String.valueOf(v));
            cv.put("updated_at", now);
            upsertRow(db, "workspace_memories", cv, "ws_id = ?", new String[]{wid});
        }
    }

    private void upsertKvInTx(SQLiteDatabase db, JSONObject kv) {
        long now = System.currentTimeMillis();
        Iterator<String> it = kv.keys();
        while (it.hasNext()) {
            String k = it.next();
            if (k == null || k.length() == 0) continue;
            if (kv.isNull(k)) {
                db.delete("kv_settings", "key = ?", new String[]{k});
            } else {
                ContentValues cv = new ContentValues();
                cv.put("key", k);
                cv.put("value", kv.optString(k, ""));
                cv.put("updated_at", now);
                upsertRow(db, "kv_settings", cv, "key = ?", new String[]{k});
            }
        }
    }

    private void upsertTelemetryInTx(SQLiteDatabase db, JSONObject tel) {
        long now = System.currentTimeMillis();
        JSONObject rc = tel.optJSONObject("routeCache");
        if (rc != null) {
            Iterator<String> it = rc.keys();
            while (it.hasNext()) {
                String ck = it.next();
                JSONObject v = rc.optJSONObject(ck);
                if (ck == null || v == null) continue;
                ContentValues cv = new ContentValues();
                cv.put("cache_key", ck);
                cv.put("station_id", v.optString("stId", ""));
                cv.put("model_id", v.optString("model", ""));
                cv.put("endpoint", v.optString("path", v.optString("shape", "")));
                cv.put("stream", v.optBoolean("stream", true) ? 1 : 0);
                cv.put("identity", v.optString("ua", ""));
                cv.put("extra_json", v.toString());
                cv.put("verified_at", v.optLong("at", now));
                cv.put("expires_at", v.optLong("exp", now + 86400000L));
                upsertRow(db, "route_cache", cv, "cache_key = ?", new String[]{ck});
            }
        }
        JSONObject pricing = tel.optJSONObject("modelPricing");
        if (pricing != null) {
            Iterator<String> it = pricing.keys();
            while (it.hasNext()) {
                String stId = it.next();
                JSONObject stMap = pricing.optJSONObject(stId);
                if (stId == null || stMap == null) continue;
                Iterator<String> mit = stMap.keys();
                while (mit.hasNext()) {
                    String mid = mit.next();
                    Object pv = stMap.opt(mid);
                    if (mid == null || pv == null) continue;
                    JSONObject pObj = (pv instanceof JSONObject) ? (JSONObject) pv : null;
                    ContentValues cv = new ContentValues();
                    cv.put("station_id", stId);
                    cv.put("model_id", mid);
                    cv.put("price_in", pObj != null ? pObj.optDouble("in", 0.0) : 0.0);
                    cv.put("price_out", pObj != null ? pObj.optDouble("out", 0.0) : 0.0);
                    cv.put("currency", pObj != null ? pObj.optString("cur", "USD") : "USD");
                    cv.put("extra_json", String.valueOf(pv));
                    cv.put("fetched_at", now);
                    upsertRow(db, "model_pricing", cv,
                            "station_id = ? AND model_id = ?", new String[]{stId, mid});
                }
            }
        }
        JSONObject health = tel.optJSONObject("modelHealth");
        if (health != null) {
            JSONObject mhKv = new JSONObject();
            try {
                mhKv.put("relayChatModelHealth_v1", health.toString());
                upsertKvInTx(db, mhKv);
            } catch (Exception ignoredMhKv) {}
            JSONObject mBreaker = health.optJSONObject("mBreaker");
            JSONObject hMap = health.optJSONObject("health");
            if (hMap != null) {
                Iterator<String> it = hMap.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    JSONObject hv = hMap.optJSONObject(k);
                    if (k == null || hv == null) continue;
                    String[] parts = k.split("\\|", 2);
                    String stId = parts.length > 0 ? parts[0] : "";
                    String mid = parts.length > 1 ? parts[1] : k;
                    JSONObject mb = mBreaker != null ? mBreaker.optJSONObject(k) : null;
                    long until = mb != null ? mb.optLong("until", hv.optLong("until", 0L)) : hv.optLong("until", 0L);
                    ContentValues cv = new ContentValues();
                    cv.put("station_id", stId);
                    cv.put("model_id", mid);
                    cv.put("status", until > now ? "breaker" : (hv.optBoolean("ok", true) ? "ok" : "fail"));
                    cv.put("latency_ms", hv.optInt("ms", 0));
                    cv.put("speed_tps", hv.optDouble("tps", 0.0));
                    cv.put("breaker_until", until);
                    cv.put("checked_at", hv.optLong("at", now));
                    cv.put("fail_reason", hv.optString("err", mb != null ? mb.optString("reason", "") : ""));
                    cv.put("extra_json", hv.toString());
                    upsertRow(db, "model_health", cv,
                            "station_id = ? AND model_id = ?", new String[]{stId, mid});
                }
            }
            if (mBreaker != null) {
                Iterator<String> bit = mBreaker.keys();
                while (bit.hasNext()) {
                    String bk = bit.next();
                    if (hMap != null && hMap.has(bk)) continue;
                    JSONObject bv = mBreaker.optJSONObject(bk);
                    if (bk == null || bv == null) continue;
                    String[] parts = bk.split("\\|", 2);
                    String stId = parts.length > 0 ? parts[0] : "";
                    String mid = parts.length > 1 ? parts[1] : bk;
                    ContentValues cv = new ContentValues();
                    cv.put("station_id", stId);
                    cv.put("model_id", mid);
                    cv.put("status", "breaker");
                    cv.put("latency_ms", 0);
                    cv.put("speed_tps", 0.0);
                    cv.put("breaker_until", bv.optLong("until", 0L));
                    cv.put("checked_at", now);
                    cv.put("fail_reason", bv.optString("reason", ""));
                    cv.put("extra_json", bv.toString());
                    // breaker-only 行只更新熔断字段，不冲已有 latency/
                    // speed/extra_json（占位值只在新建行写入）。
                    upsertRow(db, "model_health", cv,
                            "station_id = ? AND model_id = ?", new String[]{stId, mid},
                            "latency_ms", "speed_tps", "extra_json");
                }
            }
        }
    }

    private JSONObject handleSyncStations(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        JSONArray stations = p.optJSONArray("stations");
        if (stations == null) return new JSONObject().put("ok", false).put("error", "missing stations");
        db.beginTransaction();
        try {
            int[] cnt = upsertStationsInTx(db, stations, p.optBoolean("prune", true));
            db.setTransactionSuccessful();
            return new JSONObject().put("ok", true).put("stations", cnt[0]).put("accounts", cnt[1]);
        } finally {
            db.endTransaction();
        }
    }

    private long currentPageEpoch = 0L;
    private long lastChatSyncPageEpoch = 0L;
    private long lastChatSyncWriteSeq = 0L;
    private long lastLedgerPageEpoch = 0L;
    private long lastLedgerWriteSeq = 0L;
    private String lastLedgerCmd = "";

    private synchronized JSONObject handleClearLedger(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        long reqEpoch = p.optLong("pageEpoch", 0L);
        long reqSeq = p.optLong("writeSeq", 0L);
        if (reqEpoch > 0L && (reqEpoch < lastLedgerPageEpoch
                || (reqEpoch == lastLedgerPageEpoch && reqSeq > 0L && reqSeq < lastLedgerWriteSeq))) {
            return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq");
        }
        if (reqEpoch > 0L && reqEpoch == lastLedgerPageEpoch && reqSeq > 0L && reqSeq == lastLedgerWriteSeq) {
            if ("clear".equals(lastLedgerCmd)) {
                return new JSONObject().put("ok", true).put("cleared", true).put("idempotent", true).put("deleted", 0);
            }
            return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq");
        }
        String aggJson = p.optString("aggJson", "{\"days\":{},\"seen\":{}}");
        db.beginTransaction();
        try {
            int deleted = db.delete("checkin_ledger", null, null);
            JSONObject kv = new JSONObject();
            kv.put("relayCkLedgerAggV1", aggJson);
            upsertKvInTx(db, kv);
            db.setTransactionSuccessful();
            if (reqEpoch > lastLedgerPageEpoch) {
                lastLedgerPageEpoch = reqEpoch;
                lastLedgerWriteSeq = reqSeq;
                lastLedgerCmd = "clear";
            } else if (reqEpoch == lastLedgerPageEpoch && reqSeq > lastLedgerWriteSeq) {
                lastLedgerWriteSeq = reqSeq;
                lastLedgerCmd = "clear";
            }
            return new JSONObject().put("ok", true).put("cleared", true).put("deleted", deleted);
        } finally {
            db.endTransaction();
        }
    }

    private synchronized JSONObject handleSyncLedger(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        long reqEpoch = p.optLong("pageEpoch", 0L);
        long reqSeq = p.optLong("writeSeq", 0L);
        if (reqEpoch > 0L && (reqEpoch < lastLedgerPageEpoch
                || (reqEpoch == lastLedgerPageEpoch && reqSeq > 0L && reqSeq < lastLedgerWriteSeq))) {
            return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq");
        }
        if (reqEpoch > 0L && reqEpoch == lastLedgerPageEpoch && reqSeq > 0L && reqSeq == lastLedgerWriteSeq) {
            if ("sync".equals(lastLedgerCmd)) {
                return new JSONObject().put("ok", true).put("idempotent", true).put("count", 0);
            }
            return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq");
        }
        JSONArray ledger = p.optJSONArray("ledger");
        String aggJson = p.isNull("aggJson") ? null : p.optString("aggJson", null);
        db.beginTransaction();
        try {
            if (p.optBoolean("clearAll", false) && (ledger == null || ledger.length() == 0)) {
                db.delete("checkin_ledger", null, null);
            }
            int cnt = ledger != null ? upsertLedgerInTx(db, ledger) : 0;
            pruneLedgerInTx(db);
            if (aggJson != null) {
                JSONObject kv = new JSONObject();
                kv.put("relayCkLedgerAggV1", aggJson);
                upsertKvInTx(db, kv);
            }
            db.setTransactionSuccessful();
            if (reqEpoch > lastLedgerPageEpoch) {
                lastLedgerPageEpoch = reqEpoch;
                lastLedgerWriteSeq = reqSeq;
                lastLedgerCmd = "sync";
            } else if (reqEpoch == lastLedgerPageEpoch && reqSeq > lastLedgerWriteSeq) {
                lastLedgerWriteSeq = reqSeq;
                lastLedgerCmd = "sync";
            }
            return new JSONObject().put("ok", true).put("count", cnt);
        } finally {
            db.endTransaction();
        }
    }

    private synchronized JSONObject handleSyncChatSessions(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        JSONArray sessions = p.optJSONArray("sessions");
        if (sessions == null) return new JSONObject().put("ok", false).put("error", "missing sessions");
        long reqEpoch = p.optLong("pageEpoch", 0L);
        long reqSeq = p.optLong("writeSeq", 0L);
        if (reqEpoch > 0L) {
            if (reqEpoch < lastChatSyncPageEpoch) {
                return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_page_epoch").put("sessions", 0).put("messages", 0);
            }
            if (reqEpoch == lastChatSyncPageEpoch && reqSeq > 0L && reqSeq < lastChatSyncWriteSeq) {
                return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq").put("sessions", 0).put("messages", 0);
            }
            if (reqEpoch == lastChatSyncPageEpoch && reqSeq > 0L && reqSeq == lastChatSyncWriteSeq) {
                return new JSONObject().put("ok", true).put("idempotent", true).put("sessions", 0).put("messages", 0);
            }
        } else if (lastChatSyncPageEpoch == 0L && reqSeq > 0L && reqSeq < lastChatSyncWriteSeq) {
            return new JSONObject().put("ok", false).put("superseded", true).put("skipped", "stale_write_seq").put("sessions", 0).put("messages", 0);
        }
        JSONArray deletedIds = p.optJSONArray("deletedIds");
        JSONArray deletedWsIds = p.optJSONArray("deletedWsIds");
        db.beginTransaction();
        try {
            int[] cnt = upsertChatSessionsInTx(db, sessions, p.optBoolean("prune", false), deletedIds, deletedWsIds);
            db.setTransactionSuccessful();
            if (reqEpoch > lastChatSyncPageEpoch) {
                lastChatSyncPageEpoch = reqEpoch;
                lastChatSyncWriteSeq = reqSeq;
            } else if (reqEpoch == lastChatSyncPageEpoch && reqSeq > lastChatSyncWriteSeq) {
                lastChatSyncWriteSeq = reqSeq;
            }
            return new JSONObject().put("ok", true).put("sessions", cnt[0]).put("messages", cnt[1]);
        } finally {
            db.endTransaction();
        }
    }

    private JSONObject handleListMessages(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForRead();
        String sid = p.optString("sessionId", "");
        int limit = Math.max(1, Math.min(200, p.optInt("limit", 50)));
        int beforeSeq = p.optInt("beforeSeq", Integer.MAX_VALUE);
        JSONArray msgs = new JSONArray();
        Cursor c = null;
        try {
            c = db.rawQuery(
                    "SELECT seq, role, content, model_id, station_id, meta_json, created_at FROM ("
                            + "SELECT seq, role, content, model_id, station_id, meta_json, created_at "
                            + "FROM chat_messages WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?"
                            + ") ORDER BY seq ASC",
                    new String[]{sid, String.valueOf(beforeSeq), String.valueOf(limit)});
            while (c != null && c.moveToNext()) {
                String mMeta = c.getString(5);
                JSONObject mObj = (mMeta != null && mMeta.startsWith("{")) ? new JSONObject(mMeta) : new JSONObject();
                mObj.put("_seq", c.getInt(0));
                if (!c.isNull(1)) mObj.put("role", c.getString(1));
                if (!c.isNull(2)) mObj.put("content", c.getString(2));
                if (!c.isNull(3) && !mObj.has("model")) mObj.put("model", c.getString(3));
                if (!c.isNull(4) && !mObj.has("stId")) mObj.put("stId", c.getString(4));
                msgs.put(mObj);
            }
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
        return new JSONObject().put("ok", true).put("messages", msgs).put("count", msgs.length());
    }

    private JSONObject handlePutDraft(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        String sid = p.optString("sessionId", "").trim();
        if (sid.length() == 0) return new JSONObject().put("ok", false).put("error", "empty sessionId");
        String draft = p.isNull("draft") ? "" : p.optString("draft", "");
        long now = System.currentTimeMillis();
        db.beginTransaction();
        try {
            ContentValues cv = new ContentValues();
            cv.put("draft", draft);
            cv.put("updated_at", now);
            int updated = db.update("chat_sessions", cv, "id = ?", new String[]{sid});
            if (updated == 0) {
                JSONObject kv = new JSONObject();
                if (draft.length() == 0) kv.put("relayChatDraft_" + sid, JSONObject.NULL);
                else kv.put("relayChatDraft_" + sid, draft);
                upsertKvInTx(db, kv);
            } else if (draft.length() == 0) {
                db.delete("kv_settings", "key = ?", new String[]{"relayChatDraft_" + sid});
            }
            db.setTransactionSuccessful();
            return new JSONObject().put("ok", true).put("updatedSession", updated > 0);
        } finally {
            db.endTransaction();
        }
    }

    private JSONObject handlePutKv(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        String k = p.optString("key", "");
        if (k.length() == 0) return new JSONObject().put("ok", false).put("error", "empty key");
        JSONObject kv = new JSONObject();
        if (p.isNull("value")) kv.put(k, JSONObject.NULL);
        else kv.put(k, p.optString("value", ""));
        db.beginTransaction();
        try {
            upsertKvInTx(db, kv);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        return new JSONObject().put("ok", true);
    }

    private JSONObject handlePutKvBatch(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        JSONObject kv = p.optJSONObject("kv");
        if (kv == null) return new JSONObject().put("ok", false).put("error", "missing kv");
        db.beginTransaction();
        try {
            upsertKvInTx(db, kv);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        return new JSONObject().put("ok", true);
    }

    public String getKvRaw(String key) {
        if (key == null || key.length() == 0) return null;
        DB_FILE_RW_LOCK.readLock().lock();
        try {
            return getKvRawInternal(key);
        } finally {
            DB_FILE_RW_LOCK.readLock().unlock();
        }
    }

    private String getKvRawInternal(String key) {
        Cursor c = null;
        try {
            SQLiteDatabase db = openDbForRead();
            c = db.rawQuery("SELECT value FROM kv_settings WHERE key = ?", new String[]{key});
            if (c != null && c.moveToFirst() && !c.isNull(0)) {
                return c.getString(0);
            }
        } catch (Throwable t) {
            MirrorNativeKit.appendDiagLogEx(appCtx, "WARN", "sqlite", "getKvRaw", 0,
                    MirrorNativeKit.formatThrowableBrief(t), false);
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
        return null;
    }

    private JSONObject handleGetKv(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForRead();
        String k = p.optString("key", "");
        Cursor c = null;
        try {
            c = db.rawQuery("SELECT value FROM kv_settings WHERE key = ?", new String[]{k});
            if (c != null && c.moveToFirst()) {
                return new JSONObject().put("ok", true).put("found", true).put("value", c.getString(0));
            }
            return new JSONObject().put("ok", true).put("found", false);
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }

    private JSONObject handleSyncTelemetry(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        db.beginTransaction();
        try {
            upsertTelemetryInTx(db, p);
            JSONObject wm = p.optJSONObject("wsMemories");
            if (wm != null) upsertWsMemoriesInTx(db, wm);
            db.setTransactionSuccessful();
            return new JSONObject().put("ok", true);
        } finally {
            db.endTransaction();
        }
    }

    /** Called directly by MirrorNativeKit.runBackgroundSyncAndCheckin so background updates persist in SQLite immediately. */
    public void applyBackgroundUpdates(JSONArray updates) {
        // 与导出/恢复独占段互斥（共享锁），防后台写落到换文件前的旧库。
        DB_FILE_RW_LOCK.readLock().lock();
        try {
            applyBackgroundUpdatesInternal(updates);
        } finally {
            DB_FILE_RW_LOCK.readLock().unlock();
        }
    }

    private void applyBackgroundUpdatesInternal(JSONArray updates) {
        if (updates == null || updates.length() == 0 || readOnlyDowngrade) return;
        try {
            SQLiteDatabase db = openDbForWrite();
            String migrated = getMetaValue(db, "migrated_from_ls_at");
            if (migrated == null || migrated.length() == 0) return;
            long now = System.currentTimeMillis();
            db.beginTransaction();
            try {
                for (int i = 0; i < updates.length(); i++) {
                    JSONObject up = updates.optJSONObject(i);
                    if (up == null) continue;
                    String stId = up.optString("stId", "").trim();
                    String aid = up.optString("acctId", "default").trim();
                    if (stId.length() == 0) continue;
                    if (aid.length() == 0) aid = "default";
                    String rowId = "default".equals(aid) ? stId : (stId + "__" + aid);

                    ContentValues acv = new ContentValues();
                    acv.put("updated_at", now);
                    if (up.has("balance") && !up.isNull("balance") && up.optBoolean("balFresh", false)) {
                        double bal = up.optDouble("balance", Double.NaN);
                        if (!Double.isNaN(bal) && !Double.isInfinite(bal)) {
                            acv.put("balance", bal);
                            acv.put("balance_at", up.optLong("balAt", now));
                        }
                    }
                    if (up.optBoolean("checkinDone", false)) {
                        acv.put("checkin_status", "done");
                        String cday = up.optString("checkinDay", "");
                        if (cday.length() > 0) acv.put("checkin_day", cday);
                        acv.put("last_checkin_at", up.optLong("checkinAt", now));
                    }
                    // Also patch extra_json if account row exists
                    Cursor ca = null;
                    try {
                        ca = db.rawQuery("SELECT extra_json FROM accounts WHERE id = ? AND deleted_at IS NULL", new String[]{rowId});
                        if (ca != null && ca.moveToFirst()) {
                            String rawEx = ca.getString(0);
                            if (rawEx != null && rawEx.startsWith("{")) {
                                JSONObject exObj = new JSONObject(rawEx);
                                if (up.has("balance") && !up.isNull("balance") && up.optBoolean("balFresh", false)) {
                                    JSONObject lv = exObj.optJSONObject("live");
                                    if (lv == null) lv = new JSONObject();
                                    lv.put("balance", up.optDouble("balance", 0.0));
                                    lv.put("updatedAt", up.optLong("balAt", now));
                                    exObj.put("live", lv);
                                    if (!up.optBoolean("expired", false) && !up.optBoolean("netError", false)) {
                                        exObj.put("state", "ok");
                                    }
                                }
                                if (up.optBoolean("banned", false)) {
                                    exObj.put("banned", true);
                                    exObj.put("state", "banned");
                                    if (up.optString("banReason", "").length() > 0) exObj.put("banReason", up.optString("banReason", ""));
                                }
                                long upGen = up.optLong("gen", up.optLong("generation", up.optLong("bgGen", 0L)));
                                if (upGen > 0L && upGen >= exObj.optLong("bgGenApplied", 0L)) {
                                    exObj.put("bgGenApplied", upGen);
                                }
                                if (up.optBoolean("checkinDone", false)) {
                                    exObj.put("checkin", "done");
                                    String cday = up.optString("checkinDay", "");
                                    if (cday.length() > 0) exObj.put("checkinDay", cday);
                                }
                                acv.put("extra_json", exObj.toString());
                            }
                            db.update("accounts", acv, "id = ?", new String[]{rowId});
                        }
                    } finally {
                        if (ca != null) try { ca.close(); } catch (Exception ignored) {}
                    }

                    // Persist background check-in earnings into checkin_ledger (support deltaLedger & same-day sum)
                    JSONArray dlArr = up.optJSONArray("deltaLedger");
                    int dlCount = (dlArr != null && dlArr.length() > 0) ? dlArr.length() : 1;
                    for (int dli = 0; dli < dlCount; dli++) {
                        JSONObject dlItem = (dlArr != null && dlArr.length() > 0) ? dlArr.optJSONObject(dli) : null;
                        double dUsd = dlItem != null ? dlItem.optDouble("usd", 0.0) : up.optDouble("deltaUsd", 0.0);
                        double dPts = dlItem != null ? dlItem.optDouble("points", 0.0) : up.optDouble("deltaPoints", 0.0);
                        double dCny = dlItem != null ? dlItem.optDouble("cny", 0.0) : up.optDouble("deltaCny", 0.0);
                        double dNat = dlItem != null ? dlItem.optDouble("nativeAmt", 0.0) : up.optDouble("deltaNative", 0.0);
                        String dNatCur = (dlItem != null ? dlItem.optString("currency", "") : up.optString("deltaCurrency", "")).trim().toUpperCase(java.util.Locale.US);
                        double origAmt = dNat > 0.0001 && dNatCur.length() > 0 ? dNat
                                : (dUsd > 0.0001 ? dUsd : (dPts > 0.0001 ? dPts : (dCny > 0.0001 ? dCny : 0.0)));
                        if (origAmt <= 0.0001) continue;
                        String curIso = (dNat > 0.0001 && dNatCur.length() > 0) ? dNatCur
                                : (dUsd > 0.0001 ? "USD" : (dPts > 0.0001 ? "PTS" : "CNY"));
                        String day = dlItem != null
                                ? dlItem.optString("day", up.optString("deltaDay", up.optString("checkinDay", "")))
                                : up.optString("deltaDay", up.optString("checkinDay", ""));
                        long ckAt = dlItem != null ? dlItem.optLong("at", up.optLong("checkinAt", now)) : up.optLong("checkinAt", now);
                        String lid = "lg_" + rowId + "_" + day + "_" + curIso;
                        double prevOrig = 0.0;
                        long prevAt = 0L;
                        Cursor cl = null;
                        try {
                            cl = db.rawQuery("SELECT orig_amt, created_at FROM checkin_ledger WHERE id = ?", new String[]{lid});
                            if (cl != null && cl.moveToFirst()) {
                                prevOrig = cl.getDouble(0);
                                prevAt = cl.getLong(1);
                            }
                        } finally {
                            if (cl != null) try { cl.close(); } catch (Exception ignored) {}
                        }
                        double finalOrig = (prevOrig > 0.0001 && Math.abs(prevAt - ckAt) > 1000L && Math.abs(prevOrig - origAmt) > 0.0001)
                                ? (prevOrig + origAmt)
                                : Math.max(prevOrig, origAmt);
                        db.delete("checkin_ledger", "acct_key = ? AND day = ? AND currency = ? AND id <> ?",
                                new String[]{rowId, day, curIso, lid});
                        JSONObject lObj = new JSONObject();
                        lObj.put("id", lid);
                        lObj.put("stId", stId);
                        lObj.put("acctKey", rowId);
                        lObj.put("day", day);
                        lObj.put("month", day.length() >= 7 ? day.substring(0, 7) : "");
                        lObj.put("usd", "USD".equals(curIso) ? finalOrig : 0.0);
                        lObj.put("origAmt", finalOrig);
                        lObj.put("currency", curIso);
                        lObj.put("points", "PTS".equals(curIso));
                        lObj.put("tokens", "PTS".equals(curIso));
                        lObj.put("at", ckAt);
                        lObj.put("src", "bg");

                        ContentValues lcv = new ContentValues();
                        lcv.put("id", lid);
                        lcv.put("station_id", stId);
                        lcv.put("account_id", rowId);
                        lcv.put("acct_key", rowId);
                        lcv.put("day", day);
                        lcv.put("orig_amt", finalOrig);
                        lcv.put("usd_equiv", "USD".equals(curIso) ? finalOrig : 0.0);
                        lcv.put("currency", curIso);
                        lcv.put("source", "bg");
                        lcv.put("extra_json", lObj.toString());
                        lcv.put("created_at", ckAt);
                        upsertRow(db, "checkin_ledger", lcv, "id = ?", new String[]{lid});
                    }
                }
                pruneLedgerInTx(db);
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        } catch (Throwable t) {
            MirrorNativeKit.appendDiagLogEx(appCtx, "WARN", "sqlite-bg", "applyBgUpdates", 0,
                    MirrorNativeKit.formatThrowableBrief(t), false);
        }
    }

    /** Direct SQLite read for native background sync & desktop widget when KEY_BG_META is empty. */
    public JSONArray loadStationsMetaForBg() {
        DB_FILE_RW_LOCK.readLock().lock();
        try {
            return loadStationsMetaForBgInternal();
        } finally {
            DB_FILE_RW_LOCK.readLock().unlock();
        }
    }

    private JSONArray loadStationsMetaForBgInternal() {
        JSONArray out = new JSONArray();
        try {
            SQLiteDatabase db = openDbForRead();
            String migrated = getMetaValue(db, "migrated_from_ls_at");
            if (migrated == null || migrated.length() == 0) return out;
            JSONObject boot = handleBootstrap();
            JSONArray sts = boot.optJSONArray("stations");
            if (sts == null) return out;
            for (int i = 0; i < sts.length(); i++) {
                JSONObject st = sts.optJSONObject(i);
                if (st == null) continue;
                JSONObject meta = new JSONObject();
                meta.put("id", st.optString("id", ""));
                meta.put("name", st.optString("name", ""));
                meta.put("siteUrl", st.optString("siteUrl", ""));
                meta.put("url", st.optString("siteUrl", ""));
                // J-36: align with JS effApiBase (empty apiBase falls back to siteUrl)
                meta.put("apiBase", st.optString("apiBase", "").length() > 0
                        ? st.optString("apiBase", "") : st.optString("siteUrl", ""));
                if (st.optJSONArray("privateHostOptInOrigins") != null) {
                    meta.put("privateHostOptInOrigins", st.optJSONArray("privateHostOptInOrigins"));
                } else if (st.optBoolean("allowPrivateHost", false)) {
                    // CR-3: DB-fallback meta derives opt-in origins from the
                    // explicit allowPrivateHost toggle, same as JS bgMeta.
                    JSONArray optIns = new JSONArray();
                    String[] candUrls = new String[]{
                            st.optString("siteUrl", ""), st.optString("apiHost", ""),
                            st.optString("apiBase", "")};
                    for (String cu : candUrls) {
                        String co = MirrorNativeKit.originOfUrl(cu);
                        boolean dup = false;
                        for (int oi = 0; oi < optIns.length(); oi++) {
                            if (co.equals(optIns.optString(oi, ""))) { dup = true; break; }
                        }
                        if (co.length() > 0 && !dup) optIns.put(co);
                    }
                    meta.put("privateHostOptInOrigins", optIns);
                    meta.put("privateHostOptIn", true);
                }
                meta.put("apiHost", st.optString("apiHost", "").length() > 0 ? st.optString("apiHost", "") : st.optString("siteUrl", ""));
                meta.put("type", st.optString("type", "newapi"));
                meta.put("adapterResolved", st.optString("adapterResolved", ""));
                meta.put("quotaPerUnit", st.optDouble("quotaPerUnit", 500000.0));
                meta.put("veloera", st.optBoolean("veloera", false));
                meta.put("visitCk", st.optBoolean("visitCk", false));
                meta.put("reloginCk", st.optBoolean("reloginCk", false));
                meta.put("webLogin", st.optBoolean("webLogin", false));
                meta.put("loginUrl", st.optString("loginUrl", ""));
                meta.put("reloginMode", st.optString("reloginMode", ""));
                meta.put("hasPw", st.optBoolean("hasPw", false));
                meta.put("checkinDisabled", st.optBoolean("checkinDisabled", false));
                meta.put("activeAcctId", st.optString("activeAcctId", "default"));
                String natCur = st.optString("nativeCurrency", st.optString("voCurrency", "")).trim().toUpperCase(java.util.Locale.US);
                boolean isVoCny = "CNY".equals(natCur);
                String dispType = st.optString("dispType", "USD");
                boolean isPts = "POINTS".equalsIgnoreCase(dispType);
                boolean isTok = "TOKENS".equalsIgnoreCase(dispType);
                boolean isReq = "REQUESTS".equalsIgnoreCase(dispType);
                meta.put("voCny", isVoCny);
                meta.put("nativeCurrency", natCur);
                meta.put("billingMode", st.optString("billingMode", "prepaid"));
                meta.put("providerKind", st.optString("providerKind", ""));
                double lowTh = st.optDouble("lowBalThreshold", 0.0);
                if (!Double.isNaN(lowTh) && !Double.isInfinite(lowTh) && lowTh > 0.0) meta.put("lowBalThreshold", lowTh);
                String subExp = st.optString("subExpireAt", "").trim();
                if (subExp.length() > 0) meta.put("subExpireAt", subExp);
                meta.put("dispType", dispType);
                meta.put("points", isPts);
                meta.put("tokens", isTok);
                meta.put("requestsUnit", isReq);
                meta.put("genStyle", st.optString("genStyle", ""));
                meta.put("probeUa", st.optString("probeUa", ""));
                if (st.optJSONObject("customHeaders") != null) meta.put("customHeaders", st.optJSONObject("customHeaders"));
                meta.put("ckPage", st.optString("ckPage", ""));
                meta.put("checkinPath", st.optString("checkinPath", ""));
                meta.put("webUrl", st.optString("webUrl", ""));
                JSONObject ckFoundDb = st.optJSONObject("ckFound");
                if (ckFoundDb != null && "page".equals(ckFoundDb.optString("kind", ""))
                        && ckFoundDb.optString("url", "").length() > 0) {
                    JSONObject ckFoundMeta = new JSONObject();
                    ckFoundMeta.put("kind", "page");
                    ckFoundMeta.put("url", ckFoundDb.optString("url", ""));
                    meta.put("ckFound", ckFoundMeta);
                }
                if (st.optJSONObject("ckApi") != null) meta.put("ckApi", st.optJSONObject("ckApi"));
                if (st.optJSONArray("ckSteps") != null) meta.put("ckSteps", st.optJSONArray("ckSteps"));
                meta.put("ckBtnSelector", st.optString("ckBtnSelector", ""));
                meta.put("ckBtnText", st.optString("ckBtnText", ""));
                meta.put("ckBtnTextSrc", st.optString("ckBtnTextSrc", ""));
                meta.put("ckAnchorKwSrc", st.optString("ckAnchorKwSrc", ""));
                if (st.optJSONObject("ckBtnRegion") != null) meta.put("ckBtnRegion", st.optJSONObject("ckBtnRegion"));
                if (st.optJSONObject("ckBtnAnchor") != null) meta.put("ckBtnAnchor", st.optJSONObject("ckBtnAnchor"));
                if (st.optJSONArray("ckFramePath") != null) meta.put("ckFramePath", st.optJSONArray("ckFramePath"));
                if (st.has("tzOffsetMin") && !st.isNull("tzOffsetMin")) meta.put("tzOffsetMin", st.opt("tzOffsetMin"));
                if (st.optString("ckWindowStart", "").length() > 0) meta.put("ckWindowStart", st.optString("ckWindowStart", ""));
                if (st.optString("ckWindowEnd", "").length() > 0) meta.put("ckWindowEnd", st.optString("ckWindowEnd", ""));
                if (st.optJSONObject("plugin") != null) meta.put("plugin", st.optJSONObject("plugin"));
                else if (st.optString("pluginId", "").length() > 0) {
                    JSONObject pMetaDb = new JSONObject();
                    pMetaDb.put("id", st.optString("pluginId", ""));
                    if (st.optString("pluginCheckinMode", "").length() > 0) pMetaDb.put("mode", st.optString("pluginCheckinMode", ""));
                    meta.put("plugin", pMetaDb);
                }
                meta.put("ckNeedVisible", st.optBoolean("ckNeedVisible", false));
                meta.put("ckApiFirst", st.optBoolean("ckApiFirst", false));
                double ckDelDb = st.optDouble("ckDelaySec", 0.0);
                if (!Double.isNaN(ckDelDb) && !Double.isInfinite(ckDelDb) && ckDelDb > 0.0) meta.put("ckDelaySec", ckDelDb);
                meta.put("sub2NoRefresh", st.optBoolean("sub2NoRefresh", false));
                meta.put("sub2NoRefreshAt", st.optLong("sub2NoRefreshAt", 0L));
                String sym = "$";
                if ("CNY".equals(natCur) || (!natCur.equals("USD") && "CNY".equalsIgnoreCase(dispType))) sym = "¥";
                else if ("EUR".equals(natCur) || "EUR".equalsIgnoreCase(dispType)) sym = "€";
                else if ("HKD".equals(natCur)) sym = "HK$";
                else if ("JPY".equals(natCur)) sym = "¥";
                else if ("GBP".equals(natCur)) sym = "£";
                else if ("CUSTOM".equalsIgnoreCase(dispType) && st.optString("customSymbol", "").length() > 0) sym = st.optString("customSymbol", "$");
                double rate = 1.0;
                if (natCur.length() == 0 && "CNY".equalsIgnoreCase(dispType)) rate = st.optDouble("usdRate", 1.0);
                else if (natCur.length() == 0 && "CUSTOM".equalsIgnoreCase(dispType)) rate = st.optDouble("customRate", 1.0);
                if (Double.isNaN(rate) || Double.isInfinite(rate) || rate <= 0.0) rate = 1.0;
                meta.put("sym", sym);
                meta.put("rate", rate);
                long stSrvMs = st.optLong("_srvMs", 0L);
                long stRecvMs = st.optLong("_srvRecvMs", 0L);
                if (stSrvMs > 0L && stRecvMs > 0L) {
                    long offDb = stSrvMs - stRecvMs;
                    if (offDb > 86400000L) offDb = 86400000L;
                    if (offDb < -86400000L) offDb = -86400000L;
                    meta.put("srvClockOffsetMs", offDb);
                }
                if (subExp.length() >= 10) {
                    try {
                        java.text.SimpleDateFormat sdfDb = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US);
                        sdfDb.setLenient(false);
                        java.text.ParsePosition ppDb = new java.text.ParsePosition(0);
                        java.util.Date expDateDb = sdfDb.parse(subExp.substring(0, 10), ppDb);
                        if (ppDb.getIndex() != 10) expDateDb = null;
                        if (expDateDb != null) {
                            long daysDb = (long) Math.ceil((expDateDb.getTime() - System.currentTimeMillis()) / 86400000.0);
                            meta.put("subDaysLeft", daysDb);
                        }
                    } catch (Exception ignoredSubDb) {}
                }
                String stIdStr = st.optString("id", "");
                JSONArray rawAccts = st.optJSONArray("accounts");
                JSONArray mAccts = new JSONArray();
                if (rawAccts != null) {
                    for (int j = 0; j < rawAccts.length(); j++) {
                        JSONObject ra = rawAccts.optJSONObject(j);
                        if (ra == null) continue;
                        String aid = ra.optString("id", "default");
                        JSONObject ma = new JSONObject();
                        ma.put("id", aid);
                        String aLbl = ra.optString("label", "主号");
                        String stNameStr = st.optString("name", "");
                        boolean aBannedDb = ra.optBoolean("banned", false) || "banned".equals(ra.optString("state", ""));
                        ma.put("label", aLbl);
                        ma.put("banned", aBannedDb);
                        ma.put("dispName", (rawAccts.length() > 1 && aLbl.length() > 0) ? (stNameStr + " · " + aLbl) : stNameStr);
                        ma.put("usageDisabled", ra.optBoolean("usageDisabled", false));
                        ma.put("credKey", "default".equals(aid) ? ("cred_" + stIdStr) : ("cred_" + stIdStr + "__" + aid));
                        ma.put("acctKey", "default".equals(aid) ? stIdStr : (stIdStr + "__" + aid));
                        ma.put("state", ra.optString("state", "idle"));
                        ma.put("connState", ra.optString("connState", ""));
                        ma.put("checkin", (aBannedDb || st.optBoolean("checkinDisabled", false) || ra.optBoolean("checkinDisabled", false)) ? "none" : ra.optString("checkin", "pending"));
                        ma.put("checkinDay", ra.optString("checkinDay", ""));
                        // J-36: always present, same as JS main-path meta.
                        ma.put("checkinPendingDay", ra.optString("checkinPendingDay", ""));
                        ma.put("ckSubmittedAt", ra.optLong("ckSubmittedAt", 0L));
                        ma.put("credGen", ra.optLong("credGen", 0L));
                        // CR-4b: DB-fallback accounts carry the same bg
                        // eligibility signal as JS bgMeta.
                        ma.put("reloginMode", ra.optString("reloginMode", st.optString("reloginMode", "")));
                        ma.put("hasPw", ra.optBoolean("hasPw", st.optBoolean("hasPw", false)));
                        boolean raManual = ra.optBoolean("manualReloginRequired", false);
                        boolean raHasAuto = ma.optBoolean("hasPw", false)
                                || "github".equals(ma.optString("reloginMode", ""))
                                || "linuxdo".equals(ma.optString("reloginMode", ""))
                                || "password".equals(ma.optString("reloginMode", ""));
                        boolean raBgElig = raHasAuto || !(raManual
                                || ra.optString("reloginBlock", "").length() > 0);
                        ma.put("bgEligible", raBgElig);
                        ma.put("bgSkipReason", raBgElig ? "" : "manual_relogin_required");
                        ma.put("manualReloginRequired", raManual);
                        ma.put("quarantineAction", ra.optString("quarantineAction", ""));
                        ma.put("manual", ra.optBoolean("manual", false));
                        long aSrvMs = ra.optLong("_srvMs", 0L);
                        long aRecvMs = ra.optLong("_srvRecvMs", 0L);
                        if (aSrvMs > 0L && aRecvMs > 0L) {
                            long aOff = aSrvMs - aRecvMs;
                            if (aOff > 86400000L) aOff = 86400000L;
                            if (aOff < -86400000L) aOff = -86400000L;
                            ma.put("srvClockOffsetMs", aOff);
                        }
                        JSONObject lv = ra.optJSONObject("live");
                        if (lv != null && lv.has("balance") && !lv.isNull("balance")) {
                            ma.put("balance", lv.optDouble("balance", 0.0));
                        } else if (ra.has("balance") && !ra.isNull("balance")) {
                            ma.put("balance", ra.optDouble("balance", 0.0));
                        }
                        mAccts.put(ma);
                    }
                }
                meta.put("accounts", mAccts);
                out.put(meta);
            }
        } catch (Throwable ignored) {}
        return out;
    }

    private JSONObject handleSetStorageMode(JSONObject p) throws Exception {
        SQLiteDatabase db = openDbForWrite();
        String mode = p.optString("mode", "dual").trim();
        if (!"dual".equals(mode) && !"sqlite_only".equals(mode)) {
            return new JSONObject().put("ok", false).put("error", "无效存储模式: " + mode);
        }
        putMetaValue(db, "storage_mode", mode);
        return new JSONObject().put("ok", true).put("storageMode", mode);
    }

    private static String sha256HexBytes(byte[] data) throws Exception {
        java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
        byte[] dig = md.digest(data);
        StringBuilder sb = new StringBuilder(dig.length * 2);
        for (int i = 0; i < dig.length; i++) {
            sb.append(Character.forDigit((dig[i] >> 4) & 0xF, 16));
            sb.append(Character.forDigit(dig[i] & 0xF, 16));
        }
        return sb.toString();
    }

    private JSONObject handleExportEncryptedDb(JSONObject p) throws Exception {
        String password = p.optString("password", "");
        if (password.length() == 0) return new JSONObject().put("ok", false).put("error", "整库导出必须提供加密口令");
        byte[] rawBytes;
        int exportVer;
        // 独占段: checkpoint+读文件期间挡住一切 DB 使用，拷贝才一致。
        DB_FILE_RW_LOCK.writeLock().lock();
        try {
            refreshDowngradeGuardState();
            if (!readOnlyDowngrade) {
                JSONObject ckpt = null;
                for (int attempt = 0; attempt < 3; attempt++) {
                    ckpt = handleCheckpoint();
                    if (ckpt.optBoolean("ok", false) && ckpt.optInt("busy", 1) == 0) break;
                    try { Thread.sleep(120L); } catch (InterruptedException ignored) {}
                }
                if (ckpt == null || !ckpt.optBoolean("ok", false) || ckpt.optInt("busy", 1) != 0) {
                    return new JSONObject().put("ok", false).put("error", "WAL 检查点未完成（存在并发读占用），为防止导出残缺备份已中止，请稍后重试");
                }
            }
            File dbFile = appCtx.getDatabasePath(DB_NAME);
            if (dbFile == null || !dbFile.exists() || !dbFile.isFile()) return new JSONObject().put("ok", false).put("error", "SQLite 数据库文件不存在");
            if (dbFile.length() > 24L * 1024L * 1024L) return new JSONObject().put("ok", false).put("error", "数据库超过 24MB 导出上限，请先清理旧会话");
            exportVer = readDiskUserVersion(dbFile);
            if (exportVer <= 0) exportVer = DB_VERSION;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            FileInputStream fis = new FileInputStream(dbFile);
            try {
                byte[] buf = new byte[16384];
                int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
            } finally {
                try { fis.close(); } catch (Exception ignored) {}
            }
            rawBytes = bos.toByteArray();
        } finally {
            DB_FILE_RW_LOCK.writeLock().unlock();
        }
        byte[] magic = "SQLite format 3\0".getBytes("US-ASCII");
        if (rawBytes.length < 100) return new JSONObject().put("ok", false).put("error", "导出失败：数据库文件异常过小");
        for (int i = 0; i < magic.length; i++) {
            if (rawBytes[i] != magic[i]) return new JSONObject().put("ok", false).put("error", "导出失败：SQLite 文件头校验不通过");
        }
        String dbSha = sha256HexBytes(rawBytes);
        JSONObject env = new JSONObject();
        env.put("schema", "jingzhan-sqlite-v1");
        env.put("userVersion", exportVer);
        env.put("exportedAt", System.currentTimeMillis());
        env.put("dbBytes", rawBytes.length);
        env.put("dbSha256", dbSha);
        env.put("dbBase64", Base64.encodeToString(rawBytes, Base64.NO_WRAP));
        String encrypted = MirrorNativeKit.encryptWithPassword(env.toString(), password);
        return new JSONObject().put("ok", true).put("dbBytes", rawBytes.length).put("dbSha256", dbSha).put("content", encrypted);
    }

    private JSONObject handleRestoreEncryptedDb(JSONObject p) throws Exception {
        String envelope = p.optString("envelope", "");
        String password = p.optString("password", "");
        if (envelope.length() < 16 || password.length() == 0) return new JSONObject().put("ok", false).put("error", "缺少加密库内容或口令");
        String plain = MirrorNativeKit.decryptWithPassword(envelope, password);
        JSONObject env = new JSONObject(plain);
        if (!"jingzhan-sqlite-v1".equals(env.optString("schema", ""))) return new JSONObject().put("ok", false).put("error", "不是有效的镜站整库备份文件");
        int srcVer = env.optInt("userVersion", 0);
        if (srcVer <= 0 || srcVer > DB_VERSION) return new JSONObject().put("ok", false).put("error", "备份库版本 (v" + srcVer + ") 高于当前应用版本 (v" + DB_VERSION + ")，拒绝降级恢复");
        byte[] dbBytes = Base64.decode(env.getString("dbBase64"), Base64.NO_WRAP);
        long expBytes = env.optLong("dbBytes", -1L);
        if (expBytes > 0 && dbBytes.length != expBytes) return new JSONObject().put("ok", false).put("error", "备份库体积校验失败（内容不完整）");
        String expSha = env.optString("dbSha256", "").trim().toLowerCase(java.util.Locale.US);
        if (expSha.length() == 64 && !expSha.equals(sha256HexBytes(dbBytes))) return new JSONObject().put("ok", false).put("error", "备份库 SHA-256 校验失败（内容已损坏）");
        byte[] magic = "SQLite format 3\0".getBytes("US-ASCII");
        if (dbBytes.length < 100) return new JSONObject().put("ok", false).put("error", "数据库内容损坏（体积过小）");
        for (int i = 0; i < magic.length; i++) {
            if (dbBytes[i] != magic[i]) return new JSONObject().put("ok", false).put("error", "数据库头校验失败（非 SQLite 3 文件）");
        }
        File dbFile = appCtx.getDatabasePath(DB_NAME);
        File parentDir = dbFile.getParentFile();
        if (parentDir != null && !parentDir.exists()) parentDir.mkdirs();
        long stamp = System.currentTimeMillis();
        File tmpFile = new File(parentDir, DB_NAME + ".restore." + stamp + ".tmp");
        File bakFile = new File(parentDir, DB_NAME + ".bak." + stamp);
        File bakWal = new File(parentDir, DB_NAME + ".bak." + stamp + "-wal");
        File bakShm = new File(parentDir, DB_NAME + ".bak." + stamp + "-shm");
        try {
            FileOutputStream fos = new FileOutputStream(tmpFile);
            try {
                fos.write(dbBytes);
                fos.flush();
                try { fos.getFD().sync(); } catch (Throwable ignored) {}
            } finally {
                try { fos.close(); } catch (Exception ignored) {}
            }
            SQLiteDatabase tmpDb = null;
            try {
                tmpDb = SQLiteDatabase.openDatabase(tmpFile.getPath(), null, SQLiteDatabase.OPEN_READONLY);
                verifySqliteDbIntegrity(tmpDb, srcVer);
                countActiveRowsStrict(tmpDb, "stations", true);
            } finally {
                if (tmpDb != null) try { tmpDb.close(); } catch (Throwable ignored) {}
            }
            long stCnt;
            // 独占段: 关库+换文件+复检期间挡住一切 DB 使用；解密与临时
            // 库校验已在锁外完成，不长时间挡写。
            DB_FILE_RW_LOCK.writeLock().lock();
            try {
                synchronized (MirrorDbHelper.class) {
                    closeDowngradeRoDb();
                    try { close(); } catch (Throwable ignored) {}
                    File wal = new File(dbFile.getPath() + "-wal");
                    File shm = new File(dbFile.getPath() + "-shm");
                    boolean hadMain = dbFile.exists(), hadWal = wal.exists(), hadShm = shm.exists();
                    if (hadMain && !dbFile.renameTo(bakFile)) throw new IllegalStateException("无法备份现有数据库文件，已中止恢复以保护原数据");
                    if (hadWal && !wal.renameTo(bakWal)) { if (hadMain) bakFile.renameTo(dbFile); throw new IllegalStateException("无法移动现有 WAL 文件，已回滚保留原数据"); }
                    if (hadShm && !shm.renameTo(bakShm)) { if (hadWal) bakWal.renameTo(wal); if (hadMain) bakFile.renameTo(dbFile); throw new IllegalStateException("无法移动现有 SHM 文件，已回滚保留原数据"); }
                    if (!tmpFile.renameTo(dbFile)) {
                        if (hadMain) bakFile.renameTo(dbFile);
                        if (hadWal) bakWal.renameTo(wal);
                        if (hadShm) bakShm.renameTo(shm);
                        throw new IllegalStateException("替换数据库文件失败，已自动回滚保留原数据库");
                    }
                    persistDowngradeGuard(0);
                    try {
                        SQLiteDatabase reopened = openDbForRead();
                        verifySqliteDbIntegrity(reopened, srcVer);
                        stCnt = countActiveRowsStrict(reopened, "stations", true);
                    } catch (Throwable verifyErr) {
                        closeDowngradeRoDb();
                        try { close(); } catch (Throwable ignored) {}
                        if (dbFile.exists()) dbFile.delete();
                        if (wal.exists()) wal.delete();
                        if (shm.exists()) shm.delete();
                        if (hadMain) bakFile.renameTo(dbFile);
                        if (hadWal) bakWal.renameTo(wal);
                        if (hadShm) bakShm.renameTo(shm);
                        cachedGuardMtime = -1L;
                        cachedGuardDiskVer = -1;
                        refreshDowngradeGuardState();
                        throw new IllegalStateException("恢复后复检失败，已自动回滚原数据库: " + verifyErr.getMessage(), verifyErr);
                    }
                    cachedGuardMtime = -1L;
                    cachedGuardDiskVer = -1;
                    preexistingScrubbed = false;
                    if (bakFile.exists()) bakFile.delete();
                    if (bakWal.exists()) bakWal.delete();
                    if (bakShm.exists()) bakShm.delete();
                }
            } finally {
                DB_FILE_RW_LOCK.writeLock().unlock();
                MirrorNativeKit.invalidateStationOriginCache();
            }
            return new JSONObject().put("ok", true).put("stations", stCnt).put("dbBytes", dbBytes.length);
        } finally {
            if (tmpFile.exists()) tmpFile.delete();
        }
    }

    private JSONObject handleCheckpoint() throws Exception {
        SQLiteDatabase db = openDbForWrite();
        Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null);
            int busy = 0, log = 0, ckpt = 0;
            if (c != null && c.moveToFirst()) {
                busy = c.getInt(0);
                log = c.getInt(1);
                ckpt = c.getInt(2);
            }
            return new JSONObject().put("ok", busy == 0).put("busy", busy).put("log", log).put("checkpointed", ckpt);
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) {}
        }
    }
}
