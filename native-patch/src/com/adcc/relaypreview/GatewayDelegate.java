package com.adcc.relaypreview;

import org.json.JSONObject;

/**
 * Package-private internal delegate for MainActivity.MuseBridge local gateway command helpers.
 * ADR-005: Isolates command allowlist, locked-mode minimal status shaping, and payload defaults.
 */
final class GatewayDelegate {
    private GatewayDelegate() {}

    static boolean isSupportedCommand(String cmd) {
        return "gateway_start".equals(cmd)
                || "gateway_stop".equals(cmd)
                || "gateway_sync_routes".equals(cmd)
                || "gateway_status".equals(cmd)
                || "gateway_clear_logs".equals(cmd)
                || "gateway_self_test".equals(cmd)
                || "gateway_self_test_cancel".equals(cmd)
                || "gateway_self_test_progress".equals(cmd)
                || "gateway_dry_run_route".equals(cmd)
                || "gateway_unblock_route".equals(cmd);
    }

    static String normalizePayload(String payloadJson) {
        return (payloadJson != null && payloadJson.length() > 0) ? payloadJson : "{}";
    }

    static String buildLockedStatusJson() {
        try {
            JSONObject stRaw = new JSONObject(RustCoreBridge.invoke("gateway_status", "{}"));
            return "{\"ok\":true,\"running\":" + stRaw.optBoolean("running", false) + ",\"locked\":true}";
        } catch (Exception ignored) {
            return "{\"ok\":false,\"error\":\"app_locked\",\"locked\":true}";
        }
    }
}
