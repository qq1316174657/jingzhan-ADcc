package com.adcc.relaypreview;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.util.Calendar;

/**
 * Exported receiver ONLY for protected system broadcasts (boot, package replace, time/timezone change).
 * Daily internal alarm is isolated in BgDailyAlarmReceiver (exported="false").
 *
 * v4.0.65: also hosts the schedule self-heal + missed-alarm catch-up entry
 * (R-01/R-03). MirrorNativeKit.scheduleDailyAlarmOnly pushes a missed daily
 * alarm straight to tomorrow; the catch-up below enqueues today's check-in
 * immediately when the target time has passed and today is not yet done.
 */
public class BgAlarmReceiver extends BroadcastReceiver {

    /** Written by BgTaskJobService when a check-in run reaches a terminal state. */
    static final String KEY_DAILY_DONE_DAY = "bg_daily_done_day";
    private static final String KEY_CATCHUP_DAY = "bg_catchup_day";
    private static final String KEY_CATCHUP_COUNT = "bg_catchup_count";
    private static final String KEY_CATCHUP_LAST_MS = "bg_catchup_last_ms";
    private static final int MAX_CATCHUP_PER_DAY = 6;
    private static final String KEY_CATCHUP_REFUND_DAY = "bg_catchup_refund_day";
    private static final String KEY_CATCHUP_REFUND_COUNT = "bg_catchup_refund_count";
    private static final long MIN_CATCHUP_INTERVAL_MS = 20L * 60L * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String act = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(act)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(act)
                || Intent.ACTION_TIME_CHANGED.equals(act)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(act)) {
            ensureBgScheduleAndCatchUp(context);
            MirrorNativeKit.requestWidgetRefreshUI(context);
        }
    }

    /**
     * R-03 self-heal entry: rebuild alarm + periodic job and catch up a missed
     * daily check-in. Idempotent and cheap (prefs read + alarm reset).
     * MainActivity should call this once from onCreate/onResume so a force-stop
     * (which clears alarms/jobs) heals on next launch.
     */
    public static void ensureBgScheduleAndCatchUp(Context ctx) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        MirrorNativeKit.scheduleBgTasks(app);
        maybeCatchUpCheckin(app, "ensure");
    }

    /**
     * R-01: if today's target time has passed, background check-in is enabled
     * and today has not reached a terminal state, enqueue today's check-in now
     * instead of waiting for tomorrow's alarm. Bounded per day with a minimum
     * interval so repeated triggers cannot storm.
     */
    public static void maybeCatchUpCheckin(Context ctx, String reason) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        try {
            JSONObject cfg = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(app));
            if (!cfg.optBoolean("bgCheckin", false)) return;
            boolean notify = cfg.optBoolean("notify", true);

            int hour = 8, min = 30;
            try {
                String[] parts = cfg.optString("time", "08:30").split(":");
                if (parts.length == 2) {
                    hour = Math.max(0, Math.min(23, Integer.parseInt(parts[0].trim())));
                    min = Math.max(0, Math.min(59, Integer.parseInt(parts[1].trim())));
                }
            } catch (Exception ignored) {}
            Calendar target = Calendar.getInstance();
            target.set(Calendar.HOUR_OF_DAY, hour);
            target.set(Calendar.MINUTE, min);
            target.set(Calendar.SECOND, 0);
            target.set(Calendar.MILLISECOND, 0);
            long now = System.currentTimeMillis();
            if (now < target.getTimeInMillis()) return; // today's alarm still ahead

            SharedPreferences sp = MirrorNativeKit.nativePrefs(app);
            String today = MirrorNativeKit.todayStr();
            if (today.equals(sp.getString(KEY_DAILY_DONE_DAY, ""))) return;

            int count = today.equals(sp.getString(KEY_CATCHUP_DAY, ""))
                    ? sp.getInt(KEY_CATCHUP_COUNT, 0) : 0;
            long last = sp.getLong(KEY_CATCHUP_LAST_MS, 0L);
            if (count >= MAX_CATCHUP_PER_DAY) return;
            if (count > 0 && now - last < MIN_CATCHUP_INTERVAL_MS) return;

            // Record the attempt before enqueueing so concurrent triggers
            // (boot + widget + app start) cannot double-enqueue.
            sp.edit()
                    .putString(KEY_CATCHUP_DAY, today)
                    .putInt(KEY_CATCHUP_COUNT, count + 1)
                    .putLong(KEY_CATCHUP_LAST_MS, now)
                    .commit();
            int st = MirrorNativeKit.enqueueImmediateBgJobStatus(app, true, true, notify, false);
            MirrorNativeKit.appendDiagLogEx(app, "INFO", "bg", "catchup", 0,
                    "reason=" + reason + " attempt=" + (count + 1) + " enqueueStatus=" + st, false);
            if (st == 0) {
                // Enqueue itself failed: give the attempt back (spacing still
                // applies via KEY_CATCHUP_LAST_MS) and hand off to WorkManager for network recovery.
                sp.edit().putInt(KEY_CATCHUP_COUNT, count).commit();
                try {
                    Class<?> wmCls = Class.forName("com.adcc.relaypreview.MirrorWorkScheduler");
                    wmCls.getMethod("enqueueCheckinCatchup", Context.class, String.class).invoke(null, app, reason);
                } catch (Throwable ignoredWmCatchup) {}
            }
        } catch (Exception e) {
            MirrorNativeKit.appendDiagLogEx(app, "WARN", "bg", "catchup", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
        }
    }

    /**
     * expired/skippedManual/reloginCk 后台终局时退还一次 catch-up 次数：
     * 这类终局靠用户前台处理，次数被终局跑次耗尽后当天重登也补不了签
     * （旧口径当天只补一次的 Java 侧残余）。退还有每日上限且保留
     * MIN_CATCHUP_INTERVAL 间隔，防退还变重试空转。
     */
    static void refundCatchupAttempt(Context ctx) {
        if (ctx == null) return;
        try {
            SharedPreferences sp = MirrorNativeKit.nativePrefs(ctx.getApplicationContext());
            String today = MirrorNativeKit.todayStr();
            int refunds = today.equals(sp.getString(KEY_CATCHUP_REFUND_DAY, ""))
                    ? sp.getInt(KEY_CATCHUP_REFUND_COUNT, 0) : 0;
            if (!ResidualFixLogic.catchupRefundAllowed(refunds)) return;
            int count = today.equals(sp.getString(KEY_CATCHUP_DAY, ""))
                    ? sp.getInt(KEY_CATCHUP_COUNT, 0) : 0;
            if (count <= 0) return;
            sp.edit()
                    .putString(KEY_CATCHUP_DAY, today)
                    .putInt(KEY_CATCHUP_COUNT, count - 1)
                    .putString(KEY_CATCHUP_REFUND_DAY, today)
                    .putInt(KEY_CATCHUP_REFUND_COUNT, refunds + 1)
                    .commit();
        } catch (Exception ignored) {}
    }

    /** Record that a check-in job was just enqueued by another path (daily alarm). */
    static void noteCheckinAttempt(Context ctx) {
        if (ctx == null) return;
        try {
            SharedPreferences sp = MirrorNativeKit.nativePrefs(ctx.getApplicationContext());
            String today = MirrorNativeKit.todayStr();
            int count = today.equals(sp.getString(KEY_CATCHUP_DAY, ""))
                    ? sp.getInt(KEY_CATCHUP_COUNT, 0) : 0;
            sp.edit()
                    .putString(KEY_CATCHUP_DAY, today)
                    .putInt(KEY_CATCHUP_COUNT, count + 1)
                    .putLong(KEY_CATCHUP_LAST_MS, System.currentTimeMillis())
                    .commit();
        } catch (Exception ignored) {}
    }
}
