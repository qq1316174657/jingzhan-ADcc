import type { StationAccount, StationConfig } from '../types/models';

export function acctKeyOfStation(st: StationConfig, acct?: StationAccount | null): string {
  const aid = acct?.id || st.activeAcctId || 'default';
  return aid === 'default' ? st.id : `${st.id}__${aid}`;
}

export function isStationCheckinDisabled(st: StationConfig | null | undefined): boolean {
  return Boolean(st && st.checkinDisabled === true);
}

export function activeAccountOf(st: StationConfig): StationAccount {
  const list = Array.isArray(st.accounts) && st.accounts.length > 0 ? st.accounts : [st];
  const found = list.find((a) => a.id === st.activeAcctId);
  return found ?? list[0];
}
