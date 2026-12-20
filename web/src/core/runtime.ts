import { invokeRust } from './bridge';
import { queryRustEngineInfo, isRustCoreActive } from './engine';
import {
  buildClientHeadersViaRust,
  parseModelsCatalogViaRust,
  parseStationSnapshotViaRust,
} from './protocol';
import { parseCheckinResponseViaRust } from './checkin';
import {
  queryDbStatus,
  syncStationsToDb,
  putDraftToDb,
  listMessagesFromDb,
  checkpointDb,
  setStorageModeInDb,
  exportEncryptedDb,
  restoreEncryptedDb,
  getKvFromDb,
  putKvToDb,
  deleteKvFromDb,
  putKvBatchToDb,
} from './db';

/** Typed runtime facade mirroring window.MirrorRustCore & window.MirrorDb for Vite TS builds. */
export const MirrorTypedRuntime = {
  rust: {
    invokeRust,
    queryRustEngineInfo,
    isRustCoreActive,
    buildClientHeadersViaRust,
    parseModelsCatalogViaRust,
    parseStationSnapshotViaRust,
    parseCheckinResponseViaRust,
  },
  db: {
    queryDbStatus,
    syncStationsToDb,
    putDraftToDb,
    listMessagesFromDb,
    checkpointDb,
    setStorageModeInDb,
    exportEncryptedDb,
    restoreEncryptedDb,
    getKvFromDb,
    putKvToDb,
    deleteKvFromDb,
    putKvBatchToDb,
  },
};
