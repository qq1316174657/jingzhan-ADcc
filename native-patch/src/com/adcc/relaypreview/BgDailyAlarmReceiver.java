package com.adcc.relaypreview;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Non-exported receiver (android:exported="false") dedicated to internal daily check-in alarms.
 */
public class BgDailyAlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!MirrorNativeKit.ACTION_DAILY_ALARM.equals(intent.getAction())) return;
        if (!MirrorNativeKit.verifyInternalBroadcast(context, intent, MirrorNativeKit.ACTION_DAILY_ALARM)) {
            // R-23 self-heal: signature mismatch (e.g. internal secret rotated
            // after KeyStore invalidation) must not break the daily chain.
            // This receiver is exported=false, so only the system / this app
            // can deliver here. Rebuild the alarm with the current secret and
            // catch up today's check-in if it was missed.
            MirrorNativeKit.appendDiagLogEx(context, "WARN", "bg", "daily-alarm-sig", 0,
                    "internal signature mismatch; rebuilding alarm and checking catch-up", false);
            MirrorNativeKit.scheduleDailyAlarmOnly(context);
            BgAlarmReceiver.maybeCatchUpCheckin(context, "daily-alarm-sig");
            return;
        }
        boolean doCk = false;
        boolean wantNotify = true;
        try {
            org.json.JSONObject cfg = new org.json.JSONObject(MirrorNativeKit.getBgScheduleConfigJson(context));
            doCk = cfg.optBoolean("bgCheckin", false);
            wantNotify = cfg.optBoolean("notify", true);
        } catch (Exception ignored) {}
        if (doCk) {
            BgAlarmReceiver.noteCheckinAttempt(context);
            MirrorNativeKit.enqueueImmediateBgJob(context, true, true, wantNotify, false);
        }
        MirrorNativeKit.scheduleDailyAlarmOnly(context);
    }
}
