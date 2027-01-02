package com.adcc.relaypreview;

/**
 * Package-private internal delegate for MainActivity.MuseBridge session snapshot & generation guards.
 * ADR-005: Centralizes async cookie-slot expiry, generation matching, and bridge receipt formatting.
 */
final class WebLoginDelegate {
    static final long ASYNC_SESSION_TTL_MS = 4500L;

    private WebLoginDelegate() {}

    static boolean isSessionWorkFresh(boolean cancelled, long nowElapsed, long expiresAt,
                                      long currentGen, long expectedGen) {
        return !cancelled
                && expectedGen >= 0L
                && nowElapsed < expiresAt
                && currentGen == expectedGen;
    }

    static String sessionReceiptJson(boolean ok) {
        return ok ? "{\"ok\":true}" : "{\"ok\":false}";
    }
}
