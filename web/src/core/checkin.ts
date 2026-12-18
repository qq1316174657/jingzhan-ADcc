import type { StationConfig, StationFamily } from '../types/models';
import { getBridge, invokeRust } from './bridge';

export interface RustCheckinParseResult {
  kind: 'done' | 'already' | 'expired' | 'fail';
  status: number;
  amount?: number | null;
  quota?: number | null;
  message?: string;
}

export function parseCheckinResponseViaRust(
  family: StationFamily | 'chatgpt2api',
  httpStatus: number,
  rawBody: string
): RustCheckinParseResult | null {
  const b = getBridge();
  if (b && typeof b.rustParseCheckinResponse === 'function') {
    try {
      return JSON.parse(
        b.rustParseCheckinResponse(family, httpStatus, rawBody)
      ) as RustCheckinParseResult;
    } catch {
      return null;
    }
  }
  return invokeRust<RustCheckinParseResult>('parse_checkin_response', {
    family,
    status: httpStatus,
    rawBody,
  });
}

export function computeBalanceDelta(prevBal: number | null | undefined, nextBal: number | null | undefined): number {
  if (prevBal == null || nextBal == null) return 0;
  const d = nextBal - prevBal;
  return Number.isFinite(d) && d > 0.0001 ? d : 0;
}

export function isReloginCheckinStation(st: StationConfig | null | undefined): boolean {
  return Boolean(st && (st.id === 'agentrouter' || st.reloginCk === true));
}
