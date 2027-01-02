package com.adcc.relaypreview;

import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PersistableBundle;

import org.json.JSONObject;

import java.util.Calendar;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v4.0.65 (R-02/R-20/R-21/R-41):
 * - A check-in run that ends with retryable remainder (manualCk > 0, error or
 *   interrupted) reschedules itself with exponential latency, persisted, with
 *   an end-of-day override deadline, bounded per day.
 * - The "daily done" marker is written only on a terminal outcome, so the
 *   catch-up path (BgAlarmReceiver) keeps working after a failed run.
 * - Periodic refresh jobs upgrade to check-in when today's check-in is due
 *   and not yet done.
 * - Each run has a hard time budget; overruns are interrupted so a zombie
 *   thread cannot hold the single-thread pool forever.
 */
public class BgTaskJobService extends JobService {

    private static final String KEY_RETRY_DAY = "bg_retry_day";
    private static final String KEY_RETRY_COUNT = "bg_retry_count";
    private static final int MAX_RETRIES_PER_DAY = 8;
    private static final long RUN_BUDGET_MS = 9L * 60L * 1000L;

    private ExecutorService bgPool;
    private ScheduledExecutorService watchdog;
    private final ConcurrentHashMap<Integer, Future<?>> runningTasks = new ConcurrentHashMap<Integer, Future<?>>();
    private final ConcurrentHashMap<Integer, AtomicBoolean> stoppedFlags = new ConcurrentHashMap<Integer, AtomicBoolean>();
    private final ConcurrentHashMap<Integer, String> activeRunIds = new ConcurrentHashMap<Integer, String>();

    private static ExecutorService newBgPool() {
        ThreadPoolExecutor exec = new ThreadPoolExecutor(
                1, 2, 60L, TimeUnit.SECONDS,
                new LinkedBlockingQueue<Runnable>(8),
                new ThreadPoolExecutor.AbortPolicy());
        exec.allowCoreThreadTimeOut(true);
        return exec;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        bgPool = newBgPool();
        watchdog = Executors.newSingleThreadScheduledExecutor();
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        if (params == null) return false;
        final int jobId = params.getJobId();
        PersistableBundle pb = params.getExtras();
        final boolean explicitCheckin = pb != null && pb.getInt("doCheckin", 0) == 1;
        final boolean userInitiated = pb != null && pb.getInt("userInitiated", 0) == 1;
        final boolean doRefresh = pb == null || pb.getInt("doRefresh", 1) == 1;
        final boolean notify = pb == null || pb.getInt("notify", 1) == 1;
        boolean bgCheckinEnabledNow = true;
        try {
            bgCheckinEnabledNow = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(this)).optBoolean("bgCheckin", false);
        } catch (Exception ignoredCfg0) {}
        boolean wantCheckin = explicitCheckin && (userInitiated || bgCheckinEnabledNow);
        // R-02: periodic refresh doubles as check-in catch-up when due.
        final boolean upgradedPeriodic = !wantCheckin && isCheckinDueToday(this);
        if (upgradedPeriodic) {
            wantCheckin = true;
            MirrorNativeKit.appendDiagLogEx(this, "INFO", "bg-job", "periodic-upgrade", 0,
                    "periodic refresh upgraded to check-in (today not done)", false);
        }
        final boolean initialDoCheckin = wantCheckin;

        if (bgPool == null || bgPool.isShutdown()) {
            bgPool = newBgPool();
        }
        if (watchdog == null || watchdog.isShutdown()) {
            watchdog = Executors.newSingleThreadScheduledExecutor();
        }
        AtomicBoolean prevStop = stoppedFlags.remove(jobId);
        if (prevStop != null) prevStop.set(true);
        String prevRunId = activeRunIds.remove(jobId);
        if (prevRunId != null && prevRunId.length() > 0) {
            RustCoreBridge.bgCancelRun(prevRunId);
        }
        Future<?> prev = runningTasks.remove(jobId);
        if (prev != null) {
            try { prev.cancel(true); } catch (Exception ignored) {}
        }

        final AtomicBoolean myStopped = new AtomicBoolean(false);
        stoppedFlags.put(jobId, myStopped);
        final String runId = "job-" + jobId + "-" + System.currentTimeMillis() + "-" + java.util.UUID.randomUUID().toString().substring(0, 8);
        // deadline/watchdog 不在此刻启动：任务可能在 bgPool 队列里
        // 等待（单核+队列），排队时间不该吃掉执行预算。两者都在
        // task 真正开始 run() 时才计时（见下）。
        activeRunIds.put(jobId, runId);
        final FutureTask<?>[] taskRef = new FutureTask<?>[1];
        final ScheduledFuture<?>[] wdHolder = new ScheduledFuture<?>[1];
        FutureTask<Void> task = new FutureTask<Void>(new Runnable() {
            @Override
            public void run() {
                Thread.interrupted();
                JSONObject summary = null;
                boolean threw = false;
                boolean effectiveDoCheckin = initialDoCheckin;
                try {
                    if (myStopped.get()) return;
                    // 周期升级型或非手动触发任务开始前复核配置：若用户已关闭自动签到开关则立即放弃签到
                    if (effectiveDoCheckin && !userInitiated) {
                        boolean stillEnabled = false;
                        try {
                            stillEnabled = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(BgTaskJobService.this)).optBoolean("bgCheckin", false);
                        } catch (Exception ignoredCfg1) {}
                        if (!stillEnabled || (upgradedPeriodic && !isCheckinDueToday(BgTaskJobService.this))) {
                            effectiveDoCheckin = false;
                        }
                    }
                    // 任务真正开始才启动预算：deadline 与 watchdog
                    // 同源于这一刻，排队等待不计入 RUN_BUDGET_MS。
                    final long deadlineMs = System.currentTimeMillis()
                            + Math.max(30000L, RUN_BUDGET_MS - 5000L);
                    try {
                        ScheduledExecutorService wd = watchdog;
                        if (wd != null && !wd.isShutdown()) {
                            final FutureTask<?> t = taskRef[0];
                            wdHolder[0] = wd.schedule(new Runnable() {
                                @Override
                                public void run() {
                                    if (t != null && !t.isDone()) {
                                        MirrorNativeKit.appendDiagLogEx(BgTaskJobService.this, "WARN", "bg-job",
                                                "budget-exceeded", 0, "jobId=" + jobId + " interrupting after "
                                                        + (RUN_BUDGET_MS / 60000L) + "min", false);
                                        myStopped.set(true);
                                        RustCoreBridge.bgCancelRun(runId);
                                        try { t.cancel(true); } catch (Exception ignored) {}
                                    }
                                }
                            }, RUN_BUDGET_MS, TimeUnit.MILLISECONDS);
                        }
                    } catch (Exception ignored) {}
                    MirrorWidgetProvider.setWidgetStatusOverride(BgTaskJobService.this, effectiveDoCheckin ? "签到中…" : "刷新中…");
                    summary = MirrorNativeKit.runBackgroundSyncAndCheckin(
                            BgTaskJobService.this, effectiveDoCheckin, doRefresh, notify, deadlineMs, runId);
                } catch (Throwable ex) {
                    threw = true;
                    MirrorNativeKit.appendDiagLogEx(BgTaskJobService.this, "ERR", "bg-job", "onStartJob:" + jobId, 0,
                            MirrorNativeKit.formatThrowableBrief(ex), false);
                } finally {
                    ScheduledFuture<?> w = wdHolder[0];
                    if (w != null) {
                        try { w.cancel(false); } catch (Exception ignored) {}
                        wdHolder[0] = null;
                    }
                    if (taskRef[0] != null) runningTasks.remove(jobId, taskRef[0]);
                    stoppedFlags.remove(jobId, myStopped);
                    activeRunIds.remove(jobId, runId);
                    boolean wantRetry = false;
                    boolean retryScheduled = false;
                    boolean retryExhausted = false;
                    if (effectiveDoCheckin) {
                        wantRetry = handleCheckinOutcome(summary, threw, myStopped.get());
                    }
                    if (!myStopped.get()) {
                        if (wantRetry) {
                            int rState = scheduleCheckinRetry(notify);
                            retryScheduled = (rState == 1);
                            retryExhausted = (rState == -1);
                        }
                        updateWidgetAfterRun(effectiveDoCheckin, notify, summary, retryScheduled, retryExhausted);
                        jobFinished(params, false);
                    } else {
                        MirrorWidgetProvider.setWidgetStatusOverride(BgTaskJobService.this, null);
                        MirrorNativeKit.requestWidgetRefreshUI(BgTaskJobService.this);
                        jobFinished(params, true);
                    }
                }
            }
        }, null);
        taskRef[0] = task;
        runningTasks.put(jobId, task);
        try {
            bgPool.execute(task);
        } catch (Throwable rejected) {
            runningTasks.remove(jobId, task);
            stoppedFlags.remove(jobId, myStopped);
            activeRunIds.remove(jobId, runId);
            MirrorWidgetProvider.setWidgetStatusOverride(BgTaskJobService.this, null);
            jobFinished(params, true);
            return false;
        }
        // watchdog 已移入 task.run() 起点调度（见上），此处不再启动，
        // 避免排队时间被计入执行预算。
        return true;
    }

    /**
     * R-02 outcome handling. Returns true when a retry should be scheduled.
     * Terminal = summary ok and no retryable remainder. expired (needs
     * re-login) counts as terminal for today: retrying cannot fix it, and the
     * foreground flow handles it after the user logs in again.
     */
    private boolean handleCheckinOutcome(JSONObject summary, boolean threw, boolean stoppedBySystem) {
        try {
            SharedPreferences sp = MirrorNativeKit.nativePrefs(this);
            // v10-B01: use start-of-run businessDay so cross-midnight completion never marks next day done.
            String runDay = summary != null ? summary.optString("businessDay", "").trim() : "";
            String today = runDay.length() > 0 ? runDay : MirrorNativeKit.todayStr();
            boolean ok = !threw && summary != null && summary.optBoolean("ok", false);
            int manualCk = summary != null ? summary.optInt("manualCk", 0) : 0;
            int retryableCk = summary != null ? summary.optInt("retryableCk", 0) : 0;
            boolean metaEmpty = summary != null && summary.optBoolean("metaEmpty", false);
            int pageModePending = summary != null ? summary.optInt("pageModePending", 0) : 0;
            boolean noEligible = summary != null && summary.optBoolean("noEligible", false);
            int expiredTotal = summary != null ? summary.optInt("expiredTotal", summary.optInt("expiredN", 0)) : 0;
            int skippedManual = summary != null ? summary.optInt("skippedManual", 0) : 0;
            int reloginCk = summary != null ? summary.optInt("reloginCk", 0) : 0;
            // J-39: totalElig==0 (noEligible) must NOT mark today done; the
            // bounded catch-up may re-run later today (e.g. station added)
            // or tomorrow. It is not a retry-storm error either.
            if (noEligible && !threw) {
                sp.edit().putInt(KEY_RETRY_COUNT, 0).commit();
                MirrorNativeKit.appendDiagLogEx(this, "INFO", "bg-job", "no-eligible", 0,
                        "今日无可签账号，未标完成，后续新增站点/次日可再跑", false);
                return false;
            }
            // summary.ok is now false on manual/expired/retryable (J-40).
            // 判定走纯逻辑：expired/skippedManual/reloginCk 后台终局
            // （重试修不好、不空转）但不标 done，前台处理后 catch-up
            // 仍可跑；reloginCk 已不计 manualCk。
            boolean interruptedRun = summary != null && summary.optBoolean("interrupted", false);
            boolean hasSummaryErr = summary != null && summary.optString("error", "").trim().length() > 0;
            boolean summaryFailed = threw || summary == null || interruptedRun || hasSummaryErr;
            int pageModeTerminal = summary != null ? summary.optInt("pageModeTerminal", 0) : 0;
            int windowDeferredCk = summary != null ? summary.optInt("windowDeferredCk", 0) : 0;
            int decision = ResidualFixLogic.checkinOutcomeDecision(
                    summaryFailed, false, manualCk, pageModeTerminal,
                    retryableCk, expiredTotal, reloginCk, skippedManual,
                    pageModePending, metaEmpty);
            if (!summaryFailed && !ok && decision == 0) {
                decision = 1;
            }
            if (decision != 1) {
                if (decision == 0 && ok && windowDeferredCk == 0) {
                    sp.edit()
                            .putString(BgAlarmReceiver.KEY_DAILY_DONE_DAY, today)
                            .putInt(KEY_RETRY_COUNT, 0)
                            .commit();
                } else {
                    sp.edit().putInt(KEY_RETRY_COUNT, 0).commit();
                    // expired/时间窗未到等不标今日完成，退还本次 catch-up 次数以便窗口开启/重登后补签。
                    BgAlarmReceiver.refundCatchupAttempt(this);
                }
                return false;
            }
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "bg-job", "checkin-retryable", 0,
                    "ok=" + ok + " manualCk=" + manualCk + " stopped=" + stoppedBySystem, false);
            // If the system stopped us, onStopJob already asked for a
            // reschedule; do not double-schedule our own retry.
            return !stoppedBySystem;
        } catch (Exception e) {
            return false;
        }
    }

    private int scheduleCheckinRetry(boolean notify) {
        try {
            SharedPreferences sp = MirrorNativeKit.nativePrefs(this);
            String today = MirrorNativeKit.todayStr();
            int count = today.equals(sp.getString(KEY_RETRY_DAY, ""))
                    ? sp.getInt(KEY_RETRY_COUNT, 0) : 0;
            if (count >= MAX_RETRIES_PER_DAY) {
                MirrorNativeKit.appendDiagLogEx(this, "WARN", "bg-job", "retry-exhausted", 0,
                        "retries=" + count + " giving up for today", false);
                return -1;
            }
            long latency = Math.min(15L * 60L * 1000L << Math.min(count, 3), 2L * 60L * 60L * 1000L);
            // Deterministic stagger jitter (adapted from oner8/newapi-checkin
            // JitterFor, MIT): hash of day+attempt spreads retries by up to
            // 10 minutes without re-rolling on restart.
            long jitterSeed = (today + "|" + count).hashCode() & 0xffffffffL;
            latency += (jitterSeed % 600L) * 1000L;
            Calendar endOfDay = Calendar.getInstance();
            endOfDay.set(Calendar.HOUR_OF_DAY, 23);
            endOfDay.set(Calendar.MINUTE, 59);
            endOfDay.set(Calendar.SECOND, 0);
            endOfDay.set(Calendar.MILLISECOND, 0);
            long untilEod = endOfDay.getTimeInMillis() - System.currentTimeMillis();
            if (untilEod <= 0) return 0;
            long deadline = Math.max(Math.min(untilEod, latency + 30L * 60L * 1000L), 5L * 60L * 1000L);
            latency = Math.min(latency, Math.max(60L * 1000L, deadline - 60L * 1000L));

            boolean cfgStillOn = false;
            try {
                cfgStillOn = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(this)).optBoolean("bgCheckin", false);
            } catch (Exception ignoredRetryCfg) {}
            if (!cfgStillOn) {
                MirrorNativeKit.appendDiagLogEx(this, "INFO", "bg-job", "retry-skip-disabled", 0,
                        "自动签到开关已关闭，取消后续持久化重试", false);
                return 0;
            }
            PersistableBundle pb = new PersistableBundle();
            pb.putInt("doCheckin", 1);
            pb.putInt("doRefresh", 1);
            pb.putInt("notify", notify ? 1 : 0);
            pb.putInt("userInitiated", 0);
            JobInfo.Builder b = new JobInfo.Builder(
                    MirrorNativeKit.JOB_ID_RETRY_CHECKIN,
                    new ComponentName(this, BgTaskJobService.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .setMinimumLatency(latency)
                    .setOverrideDeadline(deadline)
                    .setBackoffCriteria(15L * 60L * 1000L, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                    .setExtras(pb);
            JobScheduler js = (JobScheduler) getSystemService(Context.JOB_SCHEDULER_SERVICE);
            int res = js != null ? js.schedule(b.build()) : JobScheduler.RESULT_FAILURE;
            if (res == JobScheduler.RESULT_SUCCESS) {
                sp.edit()
                        .putString(KEY_RETRY_DAY, today)
                        .putInt(KEY_RETRY_COUNT, count + 1)
                        .apply();
            }
            MirrorNativeKit.appendDiagLogEx(this, "INFO", "bg-job", "retry-scheduled", 0,
                    "attempt=" + (count + 1) + " latencyMin=" + (latency / 60000L)
                            + " deadlineMin=" + (deadline / 60000L) + " result=" + res, false);
            return res == JobScheduler.RESULT_SUCCESS ? 1 : 0;
        } catch (Exception e) {
            MirrorNativeKit.appendDiagLogEx(this, "WARN", "bg-job", "retry-schedule", 0,
                    MirrorNativeKit.formatThrowableBrief(e), false);
            return 0;
        }
    }

    /** True when background check-in is enabled, target time passed, today not done. */
    static boolean isCheckinDueToday(Context ctx) {
        try {
            JSONObject cfg = new JSONObject(MirrorNativeKit.getBgScheduleConfigJson(ctx));
            if (!cfg.optBoolean("bgCheckin", false)) return false;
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
            if (System.currentTimeMillis() < target.getTimeInMillis()) return false;
            String doneDay = MirrorNativeKit.nativePrefs(ctx)
                    .getString(BgAlarmReceiver.KEY_DAILY_DONE_DAY, "");
            return !MirrorNativeKit.todayStr().equals(doneDay);
        } catch (Exception e) {
            return false;
        }
    }

    private void updateWidgetAfterRun(boolean doCheckin, boolean notify, JSONObject summary, boolean retryScheduled, boolean retryExhausted) {
        if (doCheckin && retryExhausted) {
            MirrorWidgetProvider.setWidgetStatusOverride(this, "签到未完成 · 点开镜站处理");
            return;
        }
        if (doCheckin && notify && summary != null && !notificationsEnabled()) {
            int okCk = summary.optInt("okCk", 0) + summary.optInt("alreadyCk", 0);
            int manualCk = summary.optInt("manualCk", 0);
            String txt = "签到 成功 " + okCk + (manualCk > 0 ? " · 需处理 " + manualCk : "")
                    + (retryScheduled ? " · 将重试" : "") + "（通知未开启）";
            MirrorWidgetProvider.setWidgetStatusOverride(this, txt);
            MirrorNativeKit.appendDiagLogEx(this, "INFO", "bg-job", "notify-off", 0, txt, false);
            return;
        }
        MirrorWidgetProvider.setWidgetStatusOverride(this, null);
        MirrorNativeKit.requestWidgetRefreshUI(this);
    }

    private boolean notificationsEnabled() {
        try {
            if (Build.VERSION.SDK_INT < 24) return true;
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.areNotificationsEnabled();
        } catch (Exception e) {
            return true;
        }
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        boolean stillRunning = false;
        if (params != null) {
            int jid = params.getJobId();
            AtomicBoolean sf = stoppedFlags.remove(jid);
            if (sf != null) sf.set(true);
            String rid = activeRunIds.remove(jid);
            if (rid != null && rid.length() > 0) RustCoreBridge.bgCancelRun(rid);
            Future<?> f = runningTasks.remove(jid);
            if (f != null) {
                stillRunning = !f.isDone();
                try { f.cancel(true); } catch (Exception ignored) {}
            }
            MirrorWidgetProvider.setWidgetStatusOverride(BgTaskJobService.this, null);
            MirrorNativeKit.requestWidgetRefreshUI(BgTaskJobService.this);
        }
        // true = ask the system to reschedule (it applies its own backoff).
        return stillRunning;
    }

    @Override
    public void onDestroy() {
        for (AtomicBoolean sf : stoppedFlags.values()) {
            if (sf != null) sf.set(true);
        }
        stoppedFlags.clear();
        for (String rid : activeRunIds.values()) {
            if (rid != null && rid.length() > 0) RustCoreBridge.bgCancelRun(rid);
        }
        activeRunIds.clear();
        for (Future<?> f : runningTasks.values()) {
            if (f != null) {
                try { f.cancel(true); } catch (Exception ignored) {}
            }
        }
        runningTasks.clear();
        if (bgPool != null) {
            try { bgPool.shutdownNow(); } catch (Exception ignored) {}
            bgPool = null;
        }
        if (watchdog != null) {
            try { watchdog.shutdownNow(); } catch (Exception ignored) {}
            watchdog = null;
        }
        super.onDestroy();
    }
}
