package com.adcc.relaypreview;

import android.content.Context;

import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import org.json.JSONObject;

import java.util.concurrent.TimeUnit;

public final class MirrorWorkScheduler {

    private static final String UNIQUE_PERIODIC_SYNC = "mirror_periodic_bg_sync";
    private static final String UNIQUE_CHECKIN_CATCHUP = "mirror_checkin_catchup";

    private MirrorWorkScheduler() {}

    public static void syncSchedule(Context ctx) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        try {
            JSONObject cfg = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(app));
            boolean bgRefresh = cfg.optBoolean("bgRefresh", false);
            boolean bgCheckin = cfg.optBoolean("bgCheckin", false);
            int intervalMin = cfg.optInt("intervalMin", 60);
            if (intervalMin < 15) intervalMin = 15;
            if (intervalMin > 360) intervalMin = 360;

            WorkManager wm = WorkManager.getInstance(app);
            if (!bgRefresh && !bgCheckin) {
                wm.cancelUniqueWork(UNIQUE_PERIODIC_SYNC);
                wm.cancelUniqueWork(UNIQUE_CHECKIN_CATCHUP);
                return;
            }

            Constraints netConstraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();

            Data input = new Data.Builder()
                    .putString("mode", "periodic")
                    .build();

            PeriodicWorkRequest periodic = new PeriodicWorkRequest.Builder(
                    MirrorBgWorker.class,
                    intervalMin, TimeUnit.MINUTES,
                    Math.min(15, Math.max(5, intervalMin / 4)), TimeUnit.MINUTES)
                    .setConstraints(netConstraints)
                    .setInputData(input)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                    .build();

            wm.enqueueUniquePeriodicWork(
                    UNIQUE_PERIODIC_SYNC,
                    ExistingPeriodicWorkPolicy.UPDATE,
                    periodic);
        } catch (Throwable e) {
            MirrorNativeKit.appendDiagLogEx(app, "WARN", "wm", "syncSchedule", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
        }
    }

    public static void enqueueCheckinCatchup(Context ctx, String reason) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        try {
            Constraints netConstraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();

            Data input = new Data.Builder()
                    .putString("mode", "catchup")
                    .putString("reason", reason != null ? reason : "auto")
                    .build();

            OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(MirrorBgWorker.class)
                    .setConstraints(netConstraints)
                    .setInputData(input)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.MINUTES)
                    .build();

            WorkManager.getInstance(app).enqueueUniqueWork(
                    UNIQUE_CHECKIN_CATCHUP,
                    ExistingWorkPolicy.KEEP,
                    req);
        } catch (Throwable e) {
            MirrorNativeKit.appendDiagLogEx(app, "WARN", "wm", "catchup", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
        }
    }
}
