package com.adcc.relaypreview;

import java.nio.charset.StandardCharsets;

/**
 * Package-private internal delegate for MainActivity.MuseBridge backup & WebDAV guards.
 * ADR-005: Enforces 12MB decrypted backup ceiling and 120s J-46 staged-vault expiry invariants.
 */
final class SyncBackupDelegate {
    static final int MAX_DECRYPTED_BACKUP_BYTES = 12 * 1024 * 1024;
    static final long STAGED_VAULT_TTL_MS = 120000L;
    static final long WEBDAV_QUEUE_TTL_MS = 20000L;

    private SyncBackupDelegate() {}

    static boolean isDecryptedBackupOversize(String plain) {
        return plain != null && plain.getBytes(StandardCharsets.UTF_8).length > MAX_DECRYPTED_BACKUP_BYTES;
    }

    static boolean isStagedVaultExpired(Long stagedAt, long nowMs) {
        return stagedAt == null || (nowMs - stagedAt.longValue()) > STAGED_VAULT_TTL_MS;
    }

    static boolean isWebdavQueuedTooLong(long enqueuedAt, long nowMs) {
        return (nowMs - enqueuedAt) > WEBDAV_QUEUE_TTL_MS;
    }
}
