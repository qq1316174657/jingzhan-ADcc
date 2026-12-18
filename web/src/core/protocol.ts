import type { StationFamily } from '../types/models';
import type {
  RustModelsCatalogResult,
  RustProtocolHeadersResult,
  RustStationSnapshotResult,
} from '../types/rust-core';
import { getBridge } from './bridge';

export function buildClientHeadersViaRust(
  ua: string,
  shape: string,
  sessionId = '',
  stripBeta = false,
  uid = '',
  veloera = false
): Record<string, string> | null {
  const b = getBridge();
  if (!b || typeof b.rustBuildClientHeadersEx !== 'function') return null;
  try {
    const res = JSON.parse(
      b.rustBuildClientHeadersEx(ua, shape, sessionId, stripBeta, uid, veloera)
    ) as RustProtocolHeadersResult;
    return res.ok && res.headers ? res.headers : null;
  } catch {
    return null;
  }
}

export function parseModelsCatalogViaRust(rawBody: string): RustModelsCatalogResult | null {
  const b = getBridge();
  if (!b || typeof b.rustParseModelsCatalog !== 'function') return null;
  try {
    return JSON.parse(b.rustParseModelsCatalog(rawBody)) as RustModelsCatalogResult;
  } catch {
    return null;
  }
}

export function parseStationSnapshotViaRust(
  family: StationFamily | 'chatgpt2api',
  rawBody: string,
  quotaPerUnit = 500000
): RustStationSnapshotResult | null {
  const b = getBridge();
  if (!b || typeof b.rustParseStationSnapshot !== 'function') return null;
  try {
    return JSON.parse(
      b.rustParseStationSnapshot(family, rawBody, quotaPerUnit)
    ) as RustStationSnapshotResult;
  } catch {
    return null;
  }
}
