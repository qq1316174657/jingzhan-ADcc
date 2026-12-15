package com.adcc.relaypreview;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.PersistableBundle;

import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.atomic.AtomicBoolean;

public class BgTaskJobService extends JobService {

    private ExecutorService bgPool;
    private final ConcurrentHashMap<Integer, Future<?>> runningTasks = new ConcurrentHashMap<Integer, Future<?>>();
    private final ConcurrentHashMap<Integer, AtomicBoolean> stoppedFlags = new ConcurrentHashMap<Integer, AtomicBoolean>();

    @Override
    public void onCreate() {
        super.onCreate();
        bgPool = Executors.newSingleThreadExecutor();
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        if (params == null) return false;
        final int jobId = params.getJobId();
        PersistableBundle pb = params.getExtras();
        final boolean doCheckin = pb != null && pb.getInt("doCheckin", 0) == 1;
        final boolean doRefresh = pb == null || pb.getInt("doRefresh", 1) == 1;
        final boolean notify = pb != null && pb.getInt("notify", 1) == 1;

        if (bgPool == null || bgPool.isShutdown()) {
            bgPool = Executors.newSingleThreadExecutor();
        }
        AtomicBoolean prevStop = stoppedFlags.remove(jobId);
        if (prevStop != null) prevStop.set(true);
        Future<?> prev = runningTasks.remove(jobId);
        if (prev != null) {
            try { prev.cancel(true); } catch (Exception ignored) {}
        }

        final AtomicBoolean myStopped = new AtomicBoolean(false);
        stoppedFlags.put(jobId, myStopped);
        final FutureTask<?>[] taskRef = new FutureTask<?>[1];
        FutureTask<Void> task = new FutureTask<Void>(new Runnable() {
            @Override
            public void run() {
                Thread.interrupted();
                try {
                    if (myStopped.get()) return;
                    MirrorWidgetProvider.setWidgetStatusOverride(BgTaskJobService.this, doCheckin ? "签到中…" : "刷新中…");
                    MirrorNativeKit.runBackgroundSyncAndCheckin(
                            BgTaskJobService.this, doCheckin, doRefresh, notify);
                } catch (Throwable ex) {
                    MirrorNativeKit.appendDiagLogEx(BgTaskJobService.this, "ERR", "bg-job", "onStartJob:" + jobId, 0,
                            MirrorNativeKit.formatThrowableBrief(ex), false);
                } finally {
                    if (taskRef[0] != null) runningTasks.remove(jobId, taskRef[0]);
                    stoppedFlags.remove(jobId, myStopped);
                    if (!myStopped.get()) {
                        MirrorNativeKit.requestWidgetRefreshUI(BgTaskJobService.this);
                        jobFinished(params, false);
                    }
                }
            }
        }, null);
        taskRef[0] = task;
        runningTasks.put(jobId, task);
        bgPool.execute(task);
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        boolean stillRunning = false;
        if (params != null) {
            int jid = params.getJobId();
            AtomicBoolean sf = stoppedFlags.remove(jid);
            if (sf != null) sf.set(true);
            Future<?> f = runningTasks.remove(jid);
            if (f != null) {
                stillRunning = !f.isDone();
                try { f.cancel(true); } catch (Exception ignored) {}
            }
            MirrorNativeKit.requestWidgetRefreshUI(BgTaskJobService.this);
        }
        return stillRunning;
    }

    @Override
    public void onDestroy() {
        for (AtomicBoolean sf : stoppedFlags.values()) {
            if (sf != null) sf.set(true);
        }
        stoppedFlags.clear();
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
        super.onDestroy();
    }
}
