#!/usr/bin/env python3
"""Regressions for v10-B01 (cross-midnight background checkin businessDay)
and v10-B08 (date-only subscription expiry local-midnight alignment)."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
fails = []


def check(name, cond):
    if not cond:
        fails.append(name)


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


kit_java = read("native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java")
job_java = read("native-patch/src/com/adcc/relaypreview/BgTaskJobService.java")
wm_java = read("app/src/main/java/com/adcc/relaypreview/MirrorBgWorker.java")
m01_js = read("web/src/modules/01-core-bridge-state.js")
m22_js = read("web/src/modules/22-account-desk.js")

# v10-B01: businessDay preserved from start-of-run into Job & WorkManager KEY_DAILY_DONE_DAY
check("v10-B01 MirrorNativeKit puts businessDay in summary",
      'summary.put("businessDay", today);' in kit_java)
check("v10-B01 BgTaskJobService reads summary.optString(\"businessDay\")",
      'String runDay = summary != null ? summary.optString("businessDay", "").trim() : "";' in job_java)
check("v10-B01 MirrorBgWorker reads summary.optString(\"businessDay\")",
      'String runDay = summary != null ? summary.optString("businessDay", "").trim() : "";' in wm_java
      and 'sp.edit().putString(BgAlarmReceiver.KEY_DAILY_DONE_DAY, doneDay).commit();' in wm_java)

# v10-B08: JS parses YYYY-MM-DD at local midnight matching Java SimpleDateFormat("yyyy-MM-dd")
check("v10-B08 01-core-bridge-state defines parseSubscriptionExpireMs using local Date(y, mo - 1, d)",
      "function parseSubscriptionExpireMs(raw)" in m01_js
      and "new Date(y, mo - 1, d, 0, 0, 0, 0)" in m01_js)
check("v10-B08 subscriptionDaysLeft delegates to parseSubscriptionExpireMs and normalizes -0",
      "var ts = parseSubscriptionExpireMs(st.subExpireAt);" in m01_js
      and "return days === 0 ? 0 : days;" in m01_js)
check("v10-B08 22-account-desk uses parseSubscriptionExpireMs",
      "parseSubscriptionExpireMs(rawExp)" in m22_js)

if fails:
    print("FAIL v10-B01/B08 regressions:", file=sys.stderr)
    for f in fails:
        print("  -", f, file=sys.stderr)
    sys.exit(1)

print("OK v10-B01/B08 regressions: cross-midnight businessDay + local-midnight subscription expiry verified")
