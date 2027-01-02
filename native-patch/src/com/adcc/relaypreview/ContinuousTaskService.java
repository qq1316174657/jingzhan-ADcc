package com.adcc.relaypreview;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * v4.0.35 Foreground keep-alive service for Continuous Autonomous Mode
 * and OpenAI Official Native Persistent Reasoning polling.
 * Zero AndroidX dependencies; compiles with Java 1.8 + android.jar (API 24-34).
 */
public class ContinuousTaskService extends Service {

    public static final String CHANNEL_ID = "mirror_continuous_task";
    public static final int NOTIF_ID = 5201;

    public static final String ACTION_START = "com.adcc.relaypreview.CONT_START";
    public static final String ACTION_UPDATE = "com.adcc.relaypreview.CONT_UPDATE";
    public static final String ACTION_STOP = "com.adcc.relaypreview.CONT_STOP";
    public static final String ACTION_NOTIF_PAUSE = "com.adcc.relaypreview.CONT_NOTIF_PAUSE";
    public static final String ACTION_NOTIF_STOP = "com.adcc.relaypreview.CONT_NOTIF_STOP";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_DETAIL = "detail";
    public static final String EXTRA_STEP = "step";
    public static final String EXTRA_PAUSED = "paused";

    public interface ActionListener {
        void onContinuousAction(String action);
    }

    private static final int STATE_STOPPED = 0;
    private static final int STATE_STARTING = 1;
    private static final int STATE_RUNNING = 2;
    private static final int STATE_STOPPING = 3;

    public static final String EXTRA_GENERATION = "generation";

    private static final Object STATE_LOCK = new Object();
    private static volatile ActionListener actionListener = null;
    private static volatile int svcState = STATE_STOPPED;
    private static volatile boolean pendingStop = false;
    private static volatile boolean appInForeground = true;
    private static volatile boolean gatewayKeepAlive = false;
    private static volatile boolean chatTaskActive = false;
    private static volatile String gatewayNotifDetail = "本地聚合网关保活中";
    private static volatile ContinuousTaskService activeInstance = null;

    public static boolean isGatewayKeepAliveActive() {
        return gatewayKeepAlive;
    }

    public static void setGatewayKeepAlive(Context ctx, boolean active, String detail) {
        synchronized (STATE_LOCK) {
            gatewayKeepAlive = active;
            if (detail != null && detail.length() > 0) {
                gatewayNotifDetail = detail;
            }
        }
        if (ctx == null) return;
        if (active) {
            String d = (detail != null && detail.length() > 0) ? detail : gatewayNotifDetail;
            if (!chatTaskActive) {
                startOrUpdate(ctx, "镜站本地聚合网关运行中", d, 0, false);
            }
        } else if (!chatTaskActive) {
            stopServiceSafe(ctx);
        }
    }

    public static void setChatTaskActive(Context ctx, boolean active, String title, String detail, int step, boolean paused) {
        synchronized (STATE_LOCK) {
            chatTaskActive = active;
        }
        if (ctx == null) return;
        if (active) {
            startOrUpdate(ctx, title, detail, step, paused);
        } else if (gatewayKeepAlive) {
            startOrUpdate(ctx, "镜站本地聚合网关运行中", gatewayNotifDetail, 0, false);
        } else {
            stopServiceSafe(ctx);
        }
    }
    // R-17: monotonic generation; start intents carry it, stop bumps it, so a
    // queued START intent can never resurrect a service the user stopped.
    private static final AtomicInteger generation = new AtomicInteger(0);
    // R-19: start request skipped while backgrounded, retried on foreground.
    private static volatile Context pendingStartCtx = null;
    private static volatile String[] pendingStartArgs = null;
    private static volatile int pendingStartStep = 0;
    private static volatile boolean pendingStartPaused = false;

    public static void setAppForeground(boolean fg) {
        Context ctx = null;
        String[] args = null;
        int step = 0;
        boolean paused = false;
        synchronized (STATE_LOCK) {
            appInForeground = fg;
            if (fg && pendingStartCtx != null && pendingStartArgs != null
                    && svcState != STATE_RUNNING && !pendingStop) {
                ctx = pendingStartCtx;
                args = pendingStartArgs;
                step = pendingStartStep;
                paused = pendingStartPaused;
                pendingStartCtx = null;
                pendingStartArgs = null;
            }
        }
        if (ctx != null && args != null) {
            startOrUpdate(ctx, args[0], args[1], step, paused);
        }
    }

    private PowerManager.WakeLock wakeLock = null;
    private android.net.wifi.WifiManager.WifiLock wifiLock = null;
    // J-09: WakeLock renewal is bounded: one activation holds at most 6h.
    private static final long WAKELOCK_MAX_TOTAL_MS = 6L * 60L * 60L * 1000L;
    private long wakeLockFirstAcquireAt = 0L;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable wakeLockRenewRunnable = new Runnable() {
        @Override
        public void run() {
            // R-18: self-renew so long polling steps cannot sleep past the
            // 30-minute WakeLock timeout without a JS update callback.
            if (svcState == STATE_RUNNING && !curPaused) {
                acquireOrRenewWakeLock();
                mainHandler.postDelayed(this, 20L * 60L * 1000L);
            }
        }
    };
    private String curTitle = "镜站 · 持续任务运行中";
    private String curDetail = "正在执行自主工作流…";
    private volatile int curStep = 0;
    private volatile int lastStartId = -1;
    private boolean curPaused = false;

    public static void setActionListener(ActionListener listener) {
        actionListener = listener;
    }

    public static boolean isRunning() {
        return svcState == STATE_RUNNING || svcState == STATE_STARTING;
    }

    public static void startOrUpdate(Context ctx, String title, String detail, int step, boolean paused) {
        if (ctx == null) return;
        try {
            final ContinuousTaskService inst;
            boolean alreadyRunning;
            int gen;
            synchronized (STATE_LOCK) {
                pendingStop = false;
                pendingStartCtx = null;
                pendingStartArgs = null;
                inst = activeInstance;
                if ((svcState == STATE_RUNNING || svcState == STATE_STARTING) && inst != null) {
                    final String fTitle = title;
                    final String fDetail = detail;
                    final int fStep = step;
                    final boolean fPaused = paused;
                    inst.mainHandler.post(new Runnable() {
                        @Override public void run() {
                            synchronized (STATE_LOCK) {
                                if (activeInstance != inst || svcState == STATE_STOPPED || svcState == STATE_STOPPING) return;
                            }
                            if (fTitle != null && fTitle.length() > 0) inst.curTitle = fTitle;
                            if (fDetail != null) inst.curDetail = fDetail;
                            inst.curStep = fStep;
                            inst.curPaused = fPaused;
                            if (fPaused) inst.releaseWakeLock();
                            else inst.acquireOrRenewWakeLock();
                            inst.scheduleWakeLockRenewal();
                            inst.updateNotif();
                        }
                    });
                    return;
                }
                if (svcState != STATE_RUNNING && Build.VERSION.SDK_INT >= 31 && !appInForeground) {
                    // R-19: do not drop the request; retry when foregrounded.
                    pendingStartCtx = ctx.getApplicationContext();
                    pendingStartArgs = new String[]{title, detail};
                    pendingStartStep = step;
                    pendingStartPaused = paused;
                    MirrorNativeKit.appendDiagLogEx(ctx, "INFO", "cont-svc", "skip-bg-start", 0,
                            "App已在后台且保活未提前启动，暂缓 startForegroundService，回到前台后自动补启", false);
                    return;
                }
                alreadyRunning = (svcState == STATE_RUNNING);
                if (!alreadyRunning) svcState = STATE_STARTING;
                gen = generation.incrementAndGet();
            }
            Intent i = new Intent(ctx.getApplicationContext(), ContinuousTaskService.class);
            i.setAction(alreadyRunning ? ACTION_UPDATE : ACTION_START);
            i.putExtra(EXTRA_GENERATION, gen);
            if (title != null && title.length() > 0) i.putExtra(EXTRA_TITLE, title);
            if (detail != null) i.putExtra(EXTRA_DETAIL, detail);
            i.putExtra(EXTRA_STEP, step);
            i.putExtra(EXTRA_PAUSED, paused);
            if (Build.VERSION.SDK_INT >= 26) {
                ctx.getApplicationContext().startForegroundService(i);
            } else {
                ctx.getApplicationContext().startService(i);
            }
        } catch (Throwable e) {
            synchronized (STATE_LOCK) {
                if (svcState == STATE_STARTING) svcState = STATE_STOPPED;
            }
            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cont-svc", "start", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
        }
    }

    public static void stopServiceSafe(Context ctx) {
        if (ctx == null) return;
        int st;
        ContinuousTaskService inst;
        synchronized (STATE_LOCK) {
            generation.incrementAndGet(); // R-17: invalidate any queued START intent
            pendingStop = true;
            pendingStartCtx = null;
            pendingStartArgs = null;
            st = svcState;
            if (st == STATE_STOPPED) return;
            svcState = STATE_STOPPING;
            inst = activeInstance;
        }
        if (inst != null) {
            try { inst.stopSelfSafely(); return; } catch (Throwable ignoredInst) {}
        }
        try {
            if (st == STATE_RUNNING) {
                Intent i = new Intent(ctx.getApplicationContext(), ContinuousTaskService.class);
                i.setAction(ACTION_STOP);
                ctx.getApplicationContext().startService(i);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        this.lastStartId = startId;
        String act = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(act)) {
            stopSelfSafely();
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_STOP.equals(act)) {
            if (MirrorNativeKit.verifyInternalBroadcast(this, intent, ACTION_NOTIF_STOP)) {
                boolean hadGw;
                synchronized (STATE_LOCK) {
                    hadGw = gatewayKeepAlive;
                    gatewayKeepAlive = false;
                    chatTaskActive = false;
                }
                if (hadGw) {
                    new Thread(new Runnable() {
                        @Override public void run() {
                            try { RustCoreBridge.invoke("gateway_stop", "{}"); } catch (Throwable ignoredGwStop) {}
                        }
                    }, "gw-stop-notif").start();
                }
                dispatchAction("stop");
                stopSelfSafely();
            }
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_PAUSE.equals(act)) {
            if (MirrorNativeKit.verifyInternalBroadcast(this, intent, ACTION_NOTIF_PAUSE)) {
                boolean hasChat;
                boolean hasGw;
                synchronized (STATE_LOCK) {
                    hasChat = chatTaskActive;
                    hasGw = gatewayKeepAlive;
                }
                if (hasChat) {
                    curPaused = !curPaused;
                    if (curPaused) releaseWakeLockKeepWifiForGw();
                    else acquireOrRenewWakeLock();
                    scheduleWakeLockRenewal();
                    dispatchAction("toggle_pause");
                    updateNotif();
                } else if (hasGw) {
                    // 仅局域网网关运行时不响应无效暂停且不释放 WifiLock
                    acquireWifiLockSafe();
                    updateNotif();
                }
            }
            return START_NOT_STICKY;
        }
        if (intent != null) {
            String t = intent.getStringExtra(EXTRA_TITLE);
            if (t != null && t.length() > 0) curTitle = t;
            String d = intent.getStringExtra(EXTRA_DETAIL);
            if (d != null) curDetail = d;
            curStep = intent.getIntExtra(EXTRA_STEP, curStep);
            curPaused = intent.getBooleanExtra(EXTRA_PAUSED, false);
        }
        // Always foreground first (R-16): a service started via
        // startForegroundService must call startForeground promptly even
        // when it is about to stop itself.
        boolean fgOk = startOrUpdateForeground();
        int intentGen = intent != null ? intent.getIntExtra(EXTRA_GENERATION, -1) : -1;
        boolean staleStart = intentGen >= 0 && intentGen != generation.get();
        if (pendingStop || svcState == STATE_STOPPING) {
            stopSelfSafely();
            return START_NOT_STICKY;
        }
        if (staleStart) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        activeInstance = this;
        if (fgOk) {
            svcState = STATE_RUNNING;
            if (curPaused) releaseWakeLock();
            else acquireOrRenewWakeLock();
            scheduleWakeLockRenewal();
        } else {
            svcState = STATE_STOPPED;
            releaseWakeLock();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void dispatchAction(String action) {
        ActionListener l = actionListener;
        if (l != null) {
            try { l.onContinuousAction(action); } catch (Throwable ignored) {}
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "持续模式任务保活", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("在后台保持持续任务网络连接与进度通知");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        } catch (Throwable ignored) {}
    }

    private void acquireOrRenewWakeLock() {
        synchronized (STATE_LOCK) {
            try {
                long now = System.currentTimeMillis();
                if (wakeLockFirstAcquireAt == 0L) wakeLockFirstAcquireAt = now;
                long heldMs = now - wakeLockFirstAcquireAt;
                if (heldMs >= WAKELOCK_MAX_TOTAL_MS) {
                    // Bounded renewal: release CPU WakeLock, but keep WifiLock while LAN gateway is active.
                    releaseWakeLockOnlyLocked(!gatewayKeepAlive);
                    mainHandler.removeCallbacks(wakeLockRenewRunnable);
                    MirrorNativeKit.appendDiagLogEx(this, "WARN", "cont-svc", "wakelock-cap", 0,
                            gatewayKeepAlive
                                    ? "WakeLock 已达单次 6 小时上限并释放，已保留 WifiLock 维持局域网网关连接"
                                    : "WakeLock 已达单次 6 小时上限，已释放", false);
                    try {
                        MirrorNativeKit.postNotification(this, MirrorNativeKit.CHANNEL_ALERT, 5203,
                                "镜站 · 保活已达时限",
                                gatewayKeepAlive
                                        ? "CPU WakeLock 已达 6 小时上限并释放（Wi-Fi 锁仍保留维持局域网网关）"
                                        : "持续任务 WakeLock 已达 6 小时上限并释放，回到镜站可重新启动保活");
                    } catch (Throwable ignoredN) {}
                    return;
                }
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm == null) return;
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MirrorStation:ContinuousTask");
                    wakeLock.setReferenceCounted(false);
                }
                long remainMs = WAKELOCK_MAX_TOTAL_MS - heldMs;
                wakeLock.acquire(Math.min(30L * 60L * 1000L, remainMs));
                if (gatewayKeepAlive) {
                    acquireWifiLockLocked();
                } else {
                    releaseWifiLockLocked();
                }
            } catch (Throwable ignored) {}
        }
    }

    @SuppressWarnings("deprecation")
    private void acquireWifiLockLocked() {
        try {
            if (wifiLock == null) {
                android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager)
                        getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = (Build.VERSION.SDK_INT >= 29)
                            ? android.net.wifi.WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "MirrorStation:GatewayWifi");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Throwable ignored) {}
    }

    private void releaseWifiLockLocked() {
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Throwable ignored) {}
        wifiLock = null;
    }

    private void releaseWakeLockOnlyLocked(boolean alsoReleaseWifi) {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable ignored) {}
        wakeLock = null;
        wakeLockFirstAcquireAt = 0L;
        if (alsoReleaseWifi) releaseWifiLockLocked();
    }

    private void releaseWakeLockLocked() {
        releaseWakeLockOnlyLocked(true);
    }

    private void releaseWakeLockKeepWifiForGw() {
        synchronized (STATE_LOCK) {
            releaseWakeLockOnlyLocked(!gatewayKeepAlive);
        }
    }

    private void acquireWifiLockSafe() {
        synchronized (STATE_LOCK) {
            if (gatewayKeepAlive) acquireWifiLockLocked();
        }
    }

    private void releaseWakeLock() {
        synchronized (STATE_LOCK) {
            releaseWakeLockLocked();
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification() {
        ensureChannel();
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch == null) {
            launch = new Intent(Intent.ACTION_MAIN);
            launch.addCategory(Intent.CATEGORY_LAUNCHER);
            launch.setComponent(new ComponentName(this, MainActivity.class));
        }
        launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent piOpen = PendingIntent.getActivity(
                this, 5210, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent pauseInt = new Intent(this, ContinuousTaskService.class);
        pauseInt.setAction(ACTION_NOTIF_PAUSE);
        pauseInt.putExtra(MirrorNativeKit.EXTRA_INTERNAL_SIG,
                MirrorNativeKit.getInternalBroadcastSig(this, ACTION_NOTIF_PAUSE));
        PendingIntent piPause = PendingIntent.getService(
                this, 5211, pauseInt, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stopInt = new Intent(this, ContinuousTaskService.class);
        stopInt.setAction(ACTION_NOTIF_STOP);
        stopInt.putExtra(MirrorNativeKit.EXTRA_INTERNAL_SIG,
                MirrorNativeKit.getInternalBroadcastSig(this, ACTION_NOTIF_STOP));
        PendingIntent piStop = PendingIntent.getService(
                this, 5212, stopInt, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String titleText = curTitle + (curStep > 0 ? (" · 第 " + curStep + " 步") : "");
        String bodyText = (curPaused ? "[已暂停] " : "") + (curDetail == null ? "" : curDetail);

        Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        nb.setSmallIcon(R.drawable.ic_stat_mirror)
                .setContentTitle(titleText)
                .setContentText(bodyText)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(piOpen);
        boolean showPause;
        synchronized (STATE_LOCK) { showPause = chatTaskActive; }
        if (showPause) nb.addAction(0, curPaused ? "继续" : "暂停", piPause);
        nb.addAction(0, "停止", piStop);
        return nb.build();
    }

    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE (API 34), literal so
    // compilation does not depend on a newer bootclasspath.
    private static final int FGS_TYPE_SPECIAL_USE = 1 << 30;

    private void startForegroundCompat(Notification n) {
        if (Build.VERSION.SDK_INT >= 34) {
            // J-09: specialUse avoids the Android 15 dataSync daily cap and
            // boot-start ban that target 35 would enforce.
            startForeground(NOTIF_ID, n, FGS_TYPE_SPECIAL_USE);
        } else if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private boolean startOrUpdateForeground() {
        try {
            startForegroundCompat(buildNotification());
            return true;
        } catch (Throwable e) {
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "cont-svc", "fg", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
            // R-16: one minimal retry so a notification-building failure does
            // not escalate into ForegroundServiceDidNotStartInTimeException.
            try {
                ensureChannel();
                Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
                        ? new Notification.Builder(this, CHANNEL_ID)
                        : new Notification.Builder(this);
                nb.setSmallIcon(R.drawable.ic_stat_mirror)
                        .setContentTitle(curTitle)
                        .setOngoing(true);
                startForegroundCompat(nb.build());
                return true;
            } catch (Throwable e2) {
                MirrorNativeKit.appendDiagLogEx(this, "WARN", "cont-svc", "fg-minimal", 0,
                        MirrorNativeKit.formatThrowableBrief(e2), false);
                return false;
            }
        }
    }

    private void scheduleWakeLockRenewal() {
        mainHandler.removeCallbacks(wakeLockRenewRunnable);
        if (svcState == STATE_RUNNING && !curPaused) {
            mainHandler.postDelayed(wakeLockRenewRunnable, 20L * 60L * 1000L);
        }
    }

    private void updateNotif() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {}
    }

    private void stopSelfSafely() {
        synchronized (STATE_LOCK) {
            svcState = STATE_STOPPED;
            if (activeInstance == this) activeInstance = null;
        }
        // R-17: do not clear pendingStop here; only an explicit new
        // startOrUpdate clears it, so queued START intents stay invalid.
        mainHandler.removeCallbacks(wakeLockRenewRunnable);
        releaseWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else {
                @SuppressWarnings("deprecation")
                boolean b = true;
                stopForeground(b);
            }
        } catch (Throwable ignored) {}
        int sid = this.lastStartId;
        if (sid > 0) stopSelf(sid);
        else stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (gatewayKeepAlive) {
            // Gateway runs in Rust core independently of UI WebView; keep foreground service alive.
            synchronized (STATE_LOCK) {
                chatTaskActive = false;
            }
            MirrorNativeKit.appendDiagLogEx(this, "INFO", "cont-svc", "task-removed-gw-keep", 0,
                    "App 卡片被划掉，但本地聚合网关运行中，继续保持前台保活", false);
            curTitle = "镜站本地聚合网关运行中";
            curDetail = gatewayNotifDetail;
            curStep = 0;
            curPaused = false;
            startOrUpdateForeground();
            super.onTaskRemoved(rootIntent);
            return;
        }
        // R-15: swiped away from recents = task UI/JS is gone; do not keep an
        // orphan foreground service claiming the task is still running.
        MirrorNativeKit.appendDiagLogEx(this, "INFO", "cont-svc", "task-removed", 0,
                "App 从最近任务移除，停止持续任务保活", false);
        generation.incrementAndGet();
        pendingStop = true;
        dispatchAction("stop");
        stopSelfSafely();
        super.onTaskRemoved(rootIntent);
    }

    /**
     * R-06: Android 15 dataSync foreground-service time limit (enforced for
     * targetSdk 35+). Degrade explicitly: notify the user and stop cleanly
     * instead of being killed silently. Migrating to specialUse still needs
     * a manifest change (permission + subtype property) before target bump.
     */
    // No @Override: compile SDK is android-34, onTimeout(int,int) is API 35.
    // Virtual dispatch still reaches this on Android 15+ at runtime.
    public void onTimeout(int startId, int fgsType) {
        handleFgsTimeout(startId, fgsType);
    }

    public void onTimeout(int startId) {
        handleFgsTimeout(startId, -1);
    }

    private void handleFgsTimeout(int startId, int fgsType) {
        MirrorNativeKit.appendDiagLogEx(this, "WARN", "cont-svc", "fgs-timeout", 0,
                "startId=" + startId + " fgsType=" + fgsType, false);
        boolean hadGw;
        synchronized (STATE_LOCK) {
            hadGw = gatewayKeepAlive;
            gatewayKeepAlive = false;
            chatTaskActive = false;
        }
        if (hadGw) {
            new Thread(new Runnable() {
                @Override public void run() {
                    try { RustCoreBridge.invoke("gateway_stop", "{}"); } catch (Throwable ignoredGwTo) {}
                }
            }, "gw-stop-timeout").start();
        }
        generation.incrementAndGet();
        pendingStop = true;
        dispatchAction("stop");
        try {
            MirrorNativeKit.postNotification(this, MirrorNativeKit.CHANNEL_ALERT, 5202,
                    hadGw ? "镜站 · 本地网关保活已达系统时限" : "镜站 · 持续任务已暂停",
                    hadGw ? "系统前台服务时限已到，本地聚合网关已安全停止，回到镜站可一键重启"
                          : "系统前台服务时限已到，持续任务保活已停止，回到镜站可重新启动");
        } catch (Throwable ignored) {}
        stopSelfSafely();
    }

    @Override
    public void onDestroy() {
        synchronized (STATE_LOCK) {
            svcState = STATE_STOPPED;
            if (activeInstance == this) activeInstance = null;
        }
        mainHandler.removeCallbacks(wakeLockRenewRunnable);
        releaseWakeLock();
        super.onDestroy();
    }
}
