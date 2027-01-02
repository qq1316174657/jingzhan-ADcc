package com.adcc.relaypreview;

import java.util.HashMap;
import java.util.Map;

/**
 * J-03: bridge method registry with default-deny semantics.
 * Every @JavascriptInterface method MUST be registered here with a policy
 * category; MirrorNativeKit.bridgeAllowed() denies unregistered methods.
 * scripts/test-bridge-registry.py enforces registry/code consistency and
 * that every SENSITIVE method carries a lock guard.
 * Categories:
 *  PUBLIC        - safe while app-locked (lock state, theme read, biometric prompt)
 *  CLEANUP       - stop/release/cancel only; must work while locked
 *  LOCK_CONTROL  - lock state transitions; gated by native-auth recency in the method
 *  SENSITIVE     - denied while app-locked (isSensitiveActionBlockedByLock)
 *  INTERNAL_NONCE- off-screen/LoginActivity bridges; caller must present the
 *                  per-instance nonce verified inside the method
 */
public final class BridgeRegistry {
    public static final int PUBLIC = 1;
    public static final int CLEANUP = 2;
    public static final int LOCK_CONTROL = 3;
    public static final int SENSITIVE = 4;
    public static final int INTERNAL_NONCE = 5;

    private static final Map<String, Integer> POLICY = new HashMap<String, Integer>();
    private static void put(String key, int cat) { POLICY.put(key, cat); }
    static {
        put("BgPageActExecutor.needVisible", INTERNAL_NONCE);
        put("BgPageActExecutor.report", INTERNAL_NONCE);
        put("BgReloginExecutor.report", INTERNAL_NONCE);
        put("LoginActivity.accountBanned", INTERNAL_NONCE);
        put("LoginActivity.addStepEx", INTERNAL_NONCE);
        put("LoginActivity.authCheck", INTERNAL_NONCE);
        put("LoginActivity.clearSteps", INTERNAL_NONCE);
        put("LoginActivity.done", INTERNAL_NONCE);
        put("LoginActivity.gatewayError", INTERNAL_NONCE);
        put("LoginActivity.learnedCheckin", INTERNAL_NONCE);
        put("LoginActivity.alreadyStrongSeen", INTERNAL_NONCE);
        put("LoginActivity.oauthError", INTERNAL_NONCE);
        put("LoginActivity.openFrame", INTERNAL_NONCE);
        put("LoginActivity.pickedFull", INTERNAL_NONCE);
        put("LoginActivity.pickedRegion", INTERNAL_NONCE);
        put("LoginActivity.regionPicked", INTERNAL_NONCE);
        put("LoginActivity.reportPagePoints", INTERNAL_NONCE);
        put("LoginActivity.report", INTERNAL_NONCE);
        put("LoginActivity.reportBatch", INTERNAL_NONCE);
        put("LoginActivity.reportKey", INTERNAL_NONCE);
        put("LoginActivity.setDock", INTERNAL_NONCE);
        put("LoginActivity.setSubMode", INTERNAL_NONCE);
        put("LoginActivity.undoStep", INTERNAL_NONCE);
        put("MainActivity.acctLsClear", SENSITIVE);
        put("MainActivity.acctLsGet", SENSITIVE);
        put("MainActivity.acctLsSave", SENSITIVE);
        put("MainActivity.acctSessionClear", SENSITIVE);
        put("MainActivity.deleteAccountProfile", SENSITIVE);
        put("MainActivity.setBackInterceptActive", PUBLIC);
        put("MainActivity.acctSessionPrepareBlank", SENSITIVE);
        put("MainActivity.acctSessionSave", SENSITIVE);
        put("MainActivity.acctSessionSwitch", SENSITIVE);
        put("MainActivity.acctSessionSwitchAsync", SENSITIVE);
        put("MainActivity.acctSessionSaveAsync", SENSITIVE);
        put("MainActivity.parseRefreshAsync", SENSITIVE);
        put("MainActivity.ackBgUpdates", SENSITIVE);
        put("MainActivity.ackBgUpdatesSelective", SENSITIVE);
        put("MainActivity.ackPendingWebLogin", SENSITIVE);
        put("MainActivity.acquireCheckinLock", SENSITIVE);
        put("MainActivity.acquireCheckinLockToken", SENSITIVE);
        put("MainActivity.applyStagedVault", SENSITIVE);
        put("MainActivity.canInstallPackages", SENSITIVE);
        put("MainActivity.cancelApkDownload", CLEANUP);
        put("MainActivity.claimPendingPicker", SENSITIVE);
        put("MainActivity.clearBgExpiredCooldown", SENSITIVE);
        put("MainActivity.clearDiagLogs", SENSITIVE);
        put("MainActivity.ckClearNativeGuard", SENSITIVE);
        put("MainActivity.clearDnsCache", SENSITIVE);
        put("MainActivity.clearSessionFor", SENSITIVE);
        put("MainActivity.connSaveTokenEx", SENSITIVE);
        put("MainActivity.consumeBgUpdates", SENSITIVE);
        put("MainActivity.consumePendingShortcut", SENSITIVE);
        put("MainActivity.consumePendingShareUrl", SENSITIVE);
        put("MainActivity.continuousServiceStart", SENSITIVE);
        put("MainActivity.continuousServiceStop", CLEANUP);
        put("MainActivity.continuousServiceUpdate", SENSITIVE);
        put("MainActivity.copyToClipboard", SENSITIVE);
        put("MainActivity.dbGetKv", SENSITIVE);
        put("MainActivity.dbInvokeAsync", SENSITIVE);
        put("MainActivity.dbInvokeSync", SENSITIVE);
        put("MainActivity.decryptBackupText", SENSITIVE);
        put("MainActivity.deleteStationSensitiveHeaders", SENSITIVE);
        put("MainActivity.downloadAndInstallApk", SENSITIVE);
        put("MainActivity.downloadUrlToDownloads", SENSITIVE);
        put("MainActivity.downloadUrlToDownloadsEx", SENSITIVE);
        put("MainActivity.exportBackupFile", SENSITIVE);
        put("MainActivity.exportBackupFileEx", SENSITIVE);
        put("MainActivity.gatewayGetLanIps", SENSITIVE);
        put("MainActivity.gatewayInvoke", SENSITIVE);
        put("MainActivity.gatewayInvokeAsync", SENSITIVE);
        put("MainActivity.getBgSchedule", SENSITIVE);
        put("MainActivity.getDeviceDiagInfo", SENSITIVE);
        put("MainActivity.getDiagLogs", SENSITIVE);
        put("MainActivity.getDownloadedApkInfo", SENSITIVE);
        put("MainActivity.getEngineInfo", SENSITIVE);
        put("MainActivity.getExactAlarmStatus", PUBLIC);
        put("MainActivity.getLockMode", PUBLIC);
        put("MainActivity.getNativeMetaSyncState", SENSITIVE);
        put("MainActivity.getNativeApiLevel", PUBLIC);
        put("MainActivity.getNetworkState", PUBLIC);
        put("MainActivity.getProxyMap", SENSITIVE);
        put("MainActivity.getProxyMapDisk", SENSITIVE);
        put("MainActivity.getStationSensitiveHeaders", SENSITIVE);
        put("MainActivity.getSystemFontScale", PUBLIC);
        put("MainActivity.getThemeMode", PUBLIC);
        put("MainActivity.startFrameCapture", SENSITIVE);
        put("MainActivity.endFrameCapture", CLEANUP);
        put("MainActivity.getVaultSecurityState", SENSITIVE);
        put("MainActivity.getVaultSecurityStateAsync", SENSITIVE);
        put("MainActivity.getWebDavConfig", SENSITIVE);
        put("MainActivity.haptic", PUBLIC);
        put("MainActivity.hasNotificationPermission", PUBLIC);
        put("MainActivity.hasOriginCookies", SENSITIVE);
        put("MainActivity.httpCancelAll", CLEANUP);
        put("MainActivity.httpCancelBatch", CLEANUP);
        put("MainActivity.httpFetch", SENSITIVE);
        put("MainActivity.httpFetchEx", SENSITIVE);
        put("MainActivity.httpRequestFull", SENSITIVE);
        put("MainActivity.httpRequestFullCancel", CLEANUP);
        put("MainActivity.importSensitiveCookies", SENSITIVE);
        put("MainActivity.installDownloadedApk", SENSITIVE);
        put("MainActivity.invokeRust", SENSITIVE);
        put("MainActivity.isAppLockedRuntime", PUBLIC);
        put("MainActivity.isBiometricReady", PUBLIC);
        put("MainActivity.isHapticsEnabled", PUBLIC);
        put("MainActivity.isOnline", PUBLIC);
        put("MainActivity.isVaultSoftwareFallback", SENSITIVE);
        put("MainActivity.log", INTERNAL_NONCE);
        put("MainActivity.logDiag", PUBLIC);
        put("MainActivity.logDiagEx", PUBLIC);
        put("MainActivity.needVisible", INTERNAL_NONCE);
        put("MainActivity.netEnvSig", SENSITIVE);
        put("MainActivity.oauthCookieClear", SENSITIVE);
        put("MainActivity.oauthCookieRestore", SENSITIVE);
        put("MainActivity.oauthCookieSave", SENSITIVE);
        put("MainActivity.oauthCookieStatus", SENSITIVE);
        put("MainActivity.offscreenCancel", CLEANUP);
        // Retired SandboxRunnerSink callbacks removed (ADR-008)
        put("MainActivity.openExternalBrowser", SENSITIVE);
        put("MainActivity.openWeb", SENSITIVE);
        put("MainActivity.openWebAcct", SENSITIVE);
        put("MainActivity.openWebEx", SENSITIVE);
        put("MainActivity.pageReady", PUBLIC);
        put("MainActivity.peekBgUpdates", SENSITIVE);
        put("MainActivity.peekBgUpdatesBatch", SENSITIVE);
        put("MainActivity.peekPendingWebLogin", SENSITIVE);

        put("MainActivity.pickBackupFile", SENSITIVE);
        put("MainActivity.previewDownloadConfirmResult", CLEANUP);
        put("MainActivity.refreshLockAcquire", SENSITIVE);
        put("MainActivity.refreshLockAcquireToken", SENSITIVE);
        put("MainActivity.refreshLockHeld", SENSITIVE);
        put("MainActivity.refreshLockRelease", CLEANUP);
        put("MainActivity.refreshLockReleaseToken", CLEANUP);
        put("MainActivity.refreshLockRenewToken", CLEANUP);
        put("MainActivity.releaseCheckinLock", CLEANUP);
        put("MainActivity.releaseCheckinLockToken", CLEANUP);
        put("MainActivity.renewCheckinLockToken", CLEANUP);
        put("MainActivity.report", INTERNAL_NONCE);
        put("MainActivity.requestBiometricAuth", PUBLIC);
        put("MainActivity.requestDownload", INTERNAL_NONCE);
        put("MainActivity.requestExactAlarmPermission", SENSITIVE);
        put("MainActivity.requestNotificationPermission", SENSITIVE);
        put("MainActivity.runBgCheckinNow", SENSITIVE);
        put("MainActivity.rustBuildClientHeaders", SENSITIVE);
        put("MainActivity.rustBuildClientHeadersEx", SENSITIVE);
        put("MainActivity.rustParseCheckinResponse", SENSITIVE);
        put("MainActivity.rustParseModelsCatalog", SENSITIVE);
        put("MainActivity.rustParseStationSnapshot", SENSITIVE);
        put("MainActivity.saveBase64ToDownloads", SENSITIVE);
        put("MainActivity.saveStationSensitiveHeaders", SENSITIVE);
        put("MainActivity.saveTextToDownloads", SENSITIVE);
        put("MainActivity.saveWebDavConfig", SENSITIVE);
        put("MainActivity.saveWebDavConfigEx", SENSITIVE);
        put("MainActivity.sessionFetch", SENSITIVE);
        put("MainActivity.sessionFetchEx", SENSITIVE);
        put("MainActivity.sessionFetchEx2", SENSITIVE);
        put("MainActivity.spBgStateSync", SENSITIVE);
        put("MainActivity.spBgStatesAsync", SENSITIVE);
        put("MainActivity.spHashPackSync", SENSITIVE);
        put("MainActivity.spSessionFetch", SENSITIVE);
        put("MainActivity.spSyncPacks", SENSITIVE);
        put("MainActivity.spUserInputPrompt", SENSITIVE);
        put("MainActivity.spVerifyPackSync", SENSITIVE);
        put("MainActivity.setAppLockedRuntime", LOCK_CONTROL);
        put("MainActivity.setBgSchedule", SENSITIVE);
        put("MainActivity.setChromeDark", SENSITIVE);
        put("MainActivity.setHapticsEnabled", SENSITIVE);
        put("MainActivity.setLockMode", LOCK_CONTROL);
        put("MainActivity.setProxyMap", SENSITIVE);
        put("MainActivity.setScreenOrientation", SENSITIVE);
        put("MainActivity.setShellPolicy", SENSITIVE);
        put("MainActivity.setThemeMode", SENSITIVE);
        put("MainActivity.setWebUa", SENSITIVE);
        put("MainActivity.showTip", PUBLIC);
        put("MainActivity.storeDel", SENSITIVE);
        put("MainActivity.storeGet", SENSITIVE);
        put("MainActivity.storeGetBatch", SENSITIVE);
        put("MainActivity.storePut", SENSITIVE);
        put("MainActivity.storePutBatch", SENSITIVE);
        put("MainActivity.storePutSync", SENSITIVE);
        put("MainActivity.syncNativeMeta", SENSITIVE);
        put("MainActivity.syncNativeMetaAsync", SENSITIVE);
        put("MainActivity.vaultDel", SENSITIVE);
        put("MainActivity.vaultPut", SENSITIVE);
        put("MainActivity.webAct", SENSITIVE);
        put("MainActivity.webActCancelAll", CLEANUP);
        put("MainActivity.webActEx", SENSITIVE);
        put("MainActivity.webCloseActive", CLEANUP);
        put("MainActivity.webCopyKey", SENSITIVE);
        put("MainActivity.webFetch", SENSITIVE);
        put("MainActivity.webFetchEx", SENSITIVE);
        put("MainActivity.webLogin", SENSITIVE);
        put("MainActivity.webLoginEx", SENSITIVE);
        put("MainActivity.webLoginEx2", SENSITIVE);
        put("MainActivity.webLoginPw", SENSITIVE);
        put("MainActivity.webLoginSkip", CLEANUP);
        put("MainActivity.webLs", SENSITIVE);
        put("MainActivity.webdavDownload", SENSITIVE);
        put("MainActivity.webdavTest", SENSITIVE);
        put("MainActivity.webdavUpload", SENSITIVE);
    }
    private BridgeRegistry() {}
    /** @return category, or 0 when unregistered (default-deny). */
    public static int categoryOf(String qualifiedName) {
        Integer v = qualifiedName == null ? null : POLICY.get(qualifiedName);
        return v == null ? 0 : v.intValue();
    }
    public static int size() { return POLICY.size(); }
}
