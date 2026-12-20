import type { RustEngineInfo } from '../types/rust-core';
import { getBridge } from './bridge';

export function queryRustEngineInfo(): RustEngineInfo {
  const b = getBridge();
  if (b && typeof b.getEngineInfo === 'function') {
    try {
      const parsed = JSON.parse(b.getEngineInfo()) as RustEngineInfo;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // fall through
    }
  }
  return { engine: 'java-fallback', phase: 8, version: '4.1.11' };
}

export function isRustCoreActive(): boolean {
  return queryRustEngineInfo().engine === 'rust+web';
}

export function formatEngineBadge(): string {
  const info = queryRustEngineInfo();
  if (info.engine !== 'rust+web') return '';
  const cnt = Array.isArray(info.modules) ? info.modules.length : 0;
  return cnt > 0 ? ` · Rust Core (${cnt})` : ' · Rust Core';
}
