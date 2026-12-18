import type { MuseBridgeApi } from '../types/muse-bridge';

export function getBridge(): MuseBridgeApi | null {
  return typeof window !== 'undefined' && window.MuseBridge ? window.MuseBridge : null;
}

export function isNativeOnline(): boolean {
  const b = getBridge();
  if (b) {
    if (typeof b.isOnline === 'function') return b.isOnline() !== false;
    if (typeof b.netEnvSig === 'function') {
      return String(b.netEnvSig() || '').trim().toLowerCase() !== 'offline';
    }
    return true;
  }
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

/** Unified typed RPC bridge to RustCoreBridge.nativeInvoke(cmd, payloadJson). */
export function invokeRust<T = Record<string, unknown>>(
  cmd: string,
  payload: Record<string, unknown> = {}
): T | null {
  const b = getBridge();
  if (!b || typeof b.invokeRust !== 'function') return null;
  try {
    return JSON.parse(b.invokeRust(cmd, JSON.stringify(payload))) as T;
  } catch {
    return null;
  }
}
