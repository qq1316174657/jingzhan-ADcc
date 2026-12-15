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
import android.os.IBinder;
import android.os.PowerManager;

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

    private static volatile ActionListener actionListener = null;
    private static volatile int svcState = STATE_STOPPED;
    private static volatile boolean pendingStop = false;
    private static volatile boolean appInForeground = true;
    private static volatile ContinuousTaskService activeInstance = null;

    public static void setAppForeground(boolean fg) {
        appInForeground = fg;
    }

    private PowerManager.WakeLock wakeLock = null;
    private String curTitle = "镜站 · 持续任务运行中";
    private String curDetail = "正在执行自主工作流…";
    private int curStep = 0;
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
            pendingStop = false;
            ContinuousTaskService inst = activeInstance;
            if (svcState == STATE_RUNNING && inst != null) {
                if (title != null && title.length() > 0) inst.curTitle = title;
                if (detail != null) inst.curDetail = detail;
                inst.curStep = step;
                inst.curPaused = paused;
                if (paused) inst.releaseWakeLock();
                else inst.acquireOrRenewWakeLock();
                inst.updateNotif();
                return;
            }
            if (svcState != STATE_RUNNING && Build.VERSION.SDK_INT >= 31 && !appInForeground) {
                MirrorNativeKit.appendDiagLogEx(ctx, "INFO", "cont-svc", "skip-bg-start", 0,
                        "App已在后台且保活未提前启动，跳过 startForegroundService 防系统拦截", false);
                return;
            }
            boolean alreadyRunning = (svcState == STATE_RUNNING);
            if (!alreadyRunning) svcState = STATE_STARTING;
            Intent i = new Intent(ctx.getApplicationContext(), ContinuousTaskService.class);
            i.setAction(alreadyRunning ? ACTION_UPDATE : ACTION_START);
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
            if (svcState == STATE_STARTING) svcState = STATE_STOPPED;
            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "cont-svc", "start", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
        }
    }

    public static void stopServiceSafe(Context ctx) {
        if (ctx == null) return;
        pendingStop = true;
        int st = svcState;
        if (st == STATE_STOPPED) return;
        svcState = STATE_STOPPING;
        ContinuousTaskService inst = activeInstance;
        if (inst != null) {
            try { inst.stopSelfSafely(); return; } catch (Throwable ignoredInst) {}
        }
        try {
            if (st == STATE_RUNNING) {
                Intent i = new Intent(ctx.getApplicationContext(), ContinuousTaskService.class);
                i.setAction(ACTION_STOP);
                ctx.getApplicationContext().startService(i);
            } else {
                ctx.getApplicationContext().stopService(new Intent(ctx.getApplicationContext(), ContinuousTaskService.class));
            }
        } catch (Throwable ignored) {
            try { ctx.getApplicationContext().stopService(new Intent(ctx.getApplicationContext(), ContinuousTaskService.class)); }
            catch (Throwable ignored2) {}
        }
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
        String act = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(act)) {
            stopSelfSafely();
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_STOP.equals(act)) {
            if (MirrorNativeKit.verifyInternalBroadcast(this, intent, ACTION_NOTIF_STOP)) {
                dispatchAction("stop");
                stopSelfSafely();
            }
            return START_NOT_STICKY;
        }
        if (ACTION_NOTIF_PAUSE.equals(act)) {
            if (MirrorNativeKit.verifyInternalBroadcast(this, intent, ACTION_NOTIF_PAUSE)) {
                curPaused = !curPaused;
                if (curPaused) releaseWakeLock();
                else acquireOrRenewWakeLock();
                dispatchAction("toggle_pause");
                updateNotif();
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
        boolean fgOk = startOrUpdateForeground();
        if (pendingStop || svcState == STATE_STOPPING) {
            stopSelfSafely();
            return START_NOT_STICKY;
        }
        if (fgOk) {
            svcState = STATE_RUNNING;
            if (curPaused) releaseWakeLock();
            else acquireOrRenewWakeLock();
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
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            if (wakeLock == null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MirrorStation:ContinuousTask");
                wakeLock.setReferenceCounted(false);
            }
            wakeLock.acquire(30L * 60L * 1000L);
        } catch (Throwable ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {}
        wakeLock = null;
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
                .setContentIntent(piOpen)
                .addAction(0, curPaused ? "继续" : "暂停", piPause)
                .addAction(0, "停止", piStop);
        return nb.build();
    }

    private boolean startOrUpdateForeground() {
        try {
            Notification n = buildNotification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, n);
            }
            return true;
        } catch (Throwable e) {
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "cont-svc", "fg", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
            return false;
        }
    }

    private void updateNotif() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {}
    }

    private void stopSelfSafely() {
        svcState = STATE_STOPPED;
        pendingStop = false;
        if (activeInstance == this) activeInstance = null;
        releaseWakeLock();
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else {
                @SuppressWarnings("deprecation")
                boolean b = true;
                stopForeground(b);
            }
        } catch (Throwable ignored) {}
        stopSelf();
    }

    @Override
    public void onDestroy() {
        svcState = STATE_STOPPED;
        pendingStop = false;
        if (activeInstance == this) activeInstance = null;
        releaseWakeLock();
        super.onDestroy();
    }
}
