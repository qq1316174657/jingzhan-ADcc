package com.adcc.relaypreview;

import android.content.Context;
import java.util.regex.Pattern;

/**
 * Package-private internal delegate for MainActivity.MuseBridge vault & encrypted store operations.
 * ADR-005: Keeps MainActivity as a thin bridge facade while preserving all lock guards in situ.
 */
final class VaultDelegate {
    private VaultDelegate() {}

    static boolean putStore(Context ctx, String key, String value) {
        return MirrorNativeKit.storePut(ctx, key, value);
    }

    static boolean putStoreSync(Context ctx, String key, String value) {
        return MirrorNativeKit.storePutSync(ctx, key, value);
    }

    static String getStore(Context ctx, String key) {
        return MirrorNativeKit.storeGet(ctx, key);
    }

    static String getStoreBatch(Context ctx, String keysJson) {
        return MirrorNativeKit.storeGetBatch(ctx, keysJson);
    }

    static boolean putStoreBatch(Context ctx, String mapJson) {
        return MirrorNativeKit.storePutBatch(ctx, mapJson);
    }

    static boolean delStore(Context ctx, String key) {
        return MirrorNativeKit.storeDel(ctx, key);
    }

    static boolean putVault(Context ctx, Pattern keyPattern, String key, String value) {
        if (key != null && value != null && keyPattern != null && keyPattern.matcher(key).matches()) {
            return MirrorNativeKit.vaultWrite(ctx, key, value);
        }
        return false;
    }

    static String getVaultSecurityStateJson(Context ctx) {
        return MirrorNativeKit.getVaultSecurityStateJson(ctx);
    }

    static int lockLevelOf(String mode) {
        if ("launch".equals(mode)) return 2;
        if ("sensitive".equals(mode)) return 1;
        return 0;
    }

    static boolean isLockDowngradeAllowed(String prevMode, String targetMode, long lastBioAuthAt, long nowMs) {
        int prevLvl = lockLevelOf(prevMode);
        int tgtLvl = lockLevelOf(targetMode);
        if (tgtLvl >= prevLvl) return true;
        return (nowMs - lastBioAuthAt) <= 60000L;
    }
}
