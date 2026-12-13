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
        if (!MirrorNativeKit.verifyInternalBroadcast(context, intent, MirrorNativeKit.ACTION_DAILY_ALARM)) return;
        boolean doCk = false;
        boolean wantNotify = true;
        try {
            org.json.JSONObject cfg = new org.json.JSONObject(MirrorNativeKit.getBgScheduleConfigJson(context));
            doCk = cfg.optBoolean("bgCheckin", false);
            wantNotify = cfg.optBoolean("notify", true);
        } catch (Exception ignored) {}
        if (doCk) {
            MirrorNativeKit.enqueueImmediateBgJob(context, true, true, wantNotify, false);
        }
        MirrorNativeKit.scheduleDailyAlarmOnly(context);
    }
}
