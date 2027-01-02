package com.adcc.relaypreview;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONObject;

import java.util.UUID;

public final class MirrorBgWorker extends Worker {

    private static final long WORK_BUDGET_MS = 8L * 60L * 1000L;

    public MirrorBgWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        String mode = getInputData().getString("mode");
        if (mode == null) mode = "periodic";
        String runId = "wm-" + mode + "-" + System.currentTimeMillis() + "-"
                + UUID.randomUUID().toString().substring(0, 8);
        try {
            JSONObject cfg = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(ctx));
            boolean bgRefresh = cfg.optBoolean("bgRefresh", false);
            boolean bgCheckin = cfg.optBoolean("bgCheckin", false);
            boolean notify = cfg.optBoolean("notify", true);

            boolean doCheckin = bgCheckin && BgTaskJobService.isCheckinDueToday(ctx);
            boolean doRefresh = bgRefresh || doCheckin;
            if (!doRefresh && !doCheckin) {
                return Result.success();
            }

            long deadlineMs = System.currentTimeMillis() + WORK_BUDGET_MS;
            MirrorWidgetProvider.setWidgetStatusOverride(ctx, doCheckin ? "签到中…" : "刷新中…");
            JSONObject summary = MirrorNativeKit.runBackgroundSyncAndCheckin(
                    ctx, doCheckin, doRefresh, notify, deadlineMs, runId);
            MirrorWidgetProvider.setWidgetStatusOverride(ctx, null);
            MirrorNativeKit.requestWidgetRefreshUI(ctx);

            if (doCheckin) {
                boolean ok = summary != null && summary.optBoolean("ok", false);
                boolean noEligible = summary != null && summary.optBoolean("noEligible", false);
                if (!noEligible) {
                    int manualCk = summary != null ? summary.optInt("manualCk", 0) : 0;
                    int retryableCk = summary != null ? summary.optInt("retryableCk", 0) : 0;
                    int windowDeferredCk = summary != null ? summary.optInt("windowDeferredCk", 0) : 0;
                    boolean metaEmpty = summary != null && summary.optBoolean("metaEmpty", false);
                    int pageModePending = summary != null ? summary.optInt("pageModePending", 0) : 0;
                    int pageModeTerminal = summary != null ? summary.optInt("pageModeTerminal", 0) : 0;
                    int expiredTotal = summary != null ? summary.optInt("expiredTotal", summary.optInt("expiredN", 0)) : 0;
                    int skippedManual = summary != null ? summary.optInt("skippedManual", 0) : 0;
                    int reloginCk = summary != null ? summary.optInt("reloginCk", 0) : 0;

                    int decision = ResidualFixLogic.checkinOutcomeDecision(
                            summary == null, false, manualCk, pageModeTerminal,
                            retryableCk, expiredTotal, reloginCk, skippedManual,
                            pageModePending, metaEmpty);
                    if (summary != null && !ok && decision == 0) decision = 1;

                    if (decision == 0 && ok && windowDeferredCk == 0) {
                        SharedPreferences sp = MirrorNativeKit.nativePrefs(ctx);
                        // v10-B01: use start-of-run businessDay so cross-midnight completion never marks next day done.
                        String runDay = summary != null ? summary.optString("businessDay", "").trim() : "";
                        String doneDay = runDay.length() > 0 ? runDay : MirrorNativeKit.todayStr();
                        sp.edit().putString(BgAlarmReceiver.KEY_DAILY_DONE_DAY, doneDay).commit();
                    } else if (decision == 1 && getRunAttemptCount() < 4) {
                        MirrorNativeKit.appendDiagLogEx(ctx, "INFO", "wm", mode, 0,
                                "checkin retryable, handing back to WorkManager backoff", false);
                        return Result.retry();
                    }
                }
            }
            return Result.success();
        } catch (Throwable ex) {
            MirrorWidgetProvider.setWidgetStatusOverride(ctx, null);
            MirrorNativeKit.requestWidgetRefreshUI(ctx);
            MirrorNativeKit.appendDiagLogEx(ctx, "WARN", "wm", mode, 0,
                    MirrorNativeKit.formatThrowableBrief(ex), false);
            return getRunAttemptCount() < 3 ? Result.retry() : Result.failure();
        }
    }
}
