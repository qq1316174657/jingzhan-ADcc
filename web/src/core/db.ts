import type { StationConfig } from '../types/models';
import { getBridge } from './bridge';

export interface DbCounts {
  stations: number;
  accounts: number;
  models_cache: number;
  checkin_ledger: number;
  chat_sessions: number;
  chat_messages: number;
  workspace_memories: number;
  kv_settings: number;
}

export type DbStorageMode = 'dual' | 'sqlite_only';

export interface DbStatusResult {
  ok: boolean;
  schemaVersion: number;
  storageMode?: DbStorageMode;
  readOnly: boolean;
  migrated: boolean;
  migratedAt?: string;
  dbBytes?: number;
  counts?: DbCounts;
  error?: string;
}

export interface DbMessagesPageResult {
  ok: boolean;
  messages?: Array<Record<string, unknown>>;
  count?: number;
  error?: string;
}

export interface DbCheckpointResult {
  ok: boolean;
  busy?: number;
  log?: number;
  checkpointed?: number;
  error?: string;
}

let dbCbSeq = 0;

function getSharedDbCallbacks(): Record<string, (payload: unknown) => void> {
  if (typeof window === 'undefined') return {};
  const w = window as unknown as Record<string, unknown>;
  if (!w.__museDbCallbacks || typeof w.__museDbCallbacks !== 'object') {
    w.__museDbCallbacks = {};
  }
  return w.__museDbCallbacks as Record<string, (payload: unknown) => void>;
}

function ensureGlobalCallback(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as Record<string, unknown>;
  const reg = getSharedDbCallbacks();
  if (typeof w.__museDbResult !== 'function') {
    w.__museDbResult = (cbId: string, payload: unknown) => {
      const fn = reg[cbId];
      if (fn) {
        delete reg[cbId];
        try { fn(payload); } catch {}
      }
    };
  }
}

export function dbInvokeSync<T = Record<string, unknown>>(
  cmd: string,
  payload: Record<string, unknown> = {}
): T | null {
  const b = getBridge();
  if (!b || typeof b.dbInvokeSync !== 'function') return null;
  try {
    return JSON.parse(b.dbInvokeSync(cmd, JSON.stringify(payload))) as T;
  } catch {
    return null;
  }
}

export function dbInvokeAsync<T = Record<string, unknown>>(
  cmd: string,
  payload: Record<string, unknown> = {},
  cb?: (res: T) => void
): void {
  const b = getBridge();
  if (!b || typeof b.dbInvokeAsync !== 'function') {
    if (cb) cb({ ok: false, error: 'no_bridge' } as unknown as T);
    return;
  }
  ensureGlobalCallback();
  const reg = getSharedDbCallbacks();
  let cbId = '';
  if (cb) {
    cbId = `db_ts_${++dbCbSeq}`;
    reg[cbId] = cb as (payload: unknown) => void;
  }
  try {
    b.dbInvokeAsync(cmd, JSON.stringify(payload), cbId);
  } catch (e) {
    if (cbId && reg[cbId]) {
      delete reg[cbId];
      try { (cb as (payload: unknown) => void)({ ok: false, error: String(e) }); } catch {}
    }
  }
}

export function queryDbStatus(): DbStatusResult | null {
  return dbInvokeSync<DbStatusResult>('db.status', {});
}

export function syncStationsToDb(stations: StationConfig[], prune = true): void {
  dbInvokeAsync('db.syncStations', { stations, prune });
}

export function putDraftToDb(sessionId: string, draft: string | null): void {
  dbInvokeAsync('db.putDraft', { sessionId, draft });
}

export function listMessagesFromDb(
  sessionId: string,
  beforeSeq: number,
  limit = 50,
  cb?: (res: DbMessagesPageResult) => void
): void {
  dbInvokeAsync<DbMessagesPageResult>('db.listMessages', { sessionId, beforeSeq, limit }, cb);
}

export function checkpointDb(cb?: (res: DbCheckpointResult) => void): void {
  dbInvokeAsync<DbCheckpointResult>('db.checkpoint', {}, cb);
}

export function setStorageModeInDb(
  mode: DbStorageMode,
  cb?: (res: { ok: boolean; storageMode?: DbStorageMode; error?: string }) => void
): void {
  dbInvokeAsync('db.setStorageMode', { mode }, cb);
}

export function exportEncryptedDb(
  password: string,
  cb?: (res: { ok: boolean; dbBytes?: number; content?: string; error?: string }) => void
): void {
  dbInvokeAsync('db.exportEncryptedDb', { password }, cb);
}

export function restoreEncryptedDb(
  envelope: string,
  password: string,
  cb?: (res: { ok: boolean; stations?: number; dbBytes?: number; error?: string }) => void
): void {
  dbInvokeAsync('db.restoreEncryptedDb', { envelope, password }, cb);
}

export function getKvFromDb(key: string): string | null {
  if (!key) return null;
  const b = getBridge();
  if (b && typeof b.dbGetKv === 'function') {
    try {
      const val = b.dbGetKv(key);
      if (typeof val === 'string' && val.length > 0) return val;
    } catch {}
  }
  const res = dbInvokeSync<{ ok: boolean; found?: boolean; value?: string }>('db.getKv', { key });
  if (res && res.ok && res.found && typeof res.value === 'string') return res.value;
  return null;
}

export function putKvToDb(key: string, value: string | null): void {
  if (!key) return;
  dbInvokeAsync('db.putKv', { key, value });
}

export function deleteKvFromDb(key: string): void {
  if (!key) return;
  dbInvokeAsync('db.putKv', { key, value: null });
}

export function putKvBatchToDb(kv: Record<string, string | null>): void {
  dbInvokeAsync('db.putKvBatch', { kv });
}
