/** Complete domain models for MirrorStation (镜站) v4.1.10 Rust+Web+SQLite. */

export type StationFamily = 'newapi' | 'veloera' | 'sub2' | 'voapi' | 'generic';
export type StationState = 'idle' | 'loading' | 'ok' | 'error' | 'needlogin';
export type ReloginMode = 'github' | 'linuxdo' | 'password';
export type CheckinState = 'pending' | 'todo' | 'done' | 'none';
export type DisplayCurrencyType = 'USD' | 'CNY' | 'EUR' | 'HKD' | 'CUSTOM' | 'POINTS' | 'TOKENS' | 'REQUESTS';

export interface LiveMetrics {
  balance: number | null;
  balanceStale?: boolean;
  totalCost: number | null;
  requests: number | null;
  todayCost: number | null;
  todayCostDay?: string | null;
  sess: {
    i: { v: number; dec: number; suffix: string } | null;
    o: { v: number; dec: number; suffix: string } | null;
    a: { v: number; dec: number; suffix: string } | null;
    caliber?: string;
    partial?: boolean;
  } | null;
  keyQuota?: { remaining: number | null; total?: number | null } | null;
  concurrency?: number | null;
  todayMissing?: boolean;
  cumMissing?: boolean;
  partial?: boolean;
  updatedAt?: number;
}

export interface LoginCheckStatus {
  state: 'valid' | 'expired' | 'waf' | 'net' | 'banned';
  at: number;
  via?: string;
  text: string;
}

export interface ProxyConfig {
  mode: 'system' | 'direct' | 'http' | 'socks';
  host?: string;
  port?: number;
}

export interface CheckinStep {
  action: 'click' | 'wait' | 'goto';
  selector?: string;
  text?: string;
  url?: string;
  waitMs?: number;
}

export interface StationAccount {
  id: string;
  label: string;
  addedAt?: number;
  live?: LiveMetrics | null;
  state?: StationState;
  models?: string[] | null;
  checkin?: CheckinState;
  checkinDay?: string | null;
  ckWitnessDay?: string | null;
  ckTriggerDiag?: string | null;
  note?: string | null;
  seed?: boolean;
  hasCred?: boolean;
  hasPw?: boolean;
  pwUser?: string;
  reloginBlock?: boolean;
  reloginBlockText?: string | null;
  reloginBlockDay?: string | null;
  reloginBlockAt?: number | null;
  reloginBlockNetSig?: string | null;
  sub2NoRefresh?: boolean;
  testModel?: string | null;
  testModelStale?: boolean;
  testModelPendingVerify?: boolean;
  deletedModels?: string[];
  modelsSource?: string;
  usageDisabled?: boolean;
  localSpend?: { day: string; today: number; total: number; drops: number; updatedAt?: number } | null;
  chainStale?: boolean;
  tokenError?: string | null;
  sessionError?: string | null;
  lastFail?: string | null;
  lastOkTransport?: string | null;
  balAnchor?: number | null;
  loginCheck?: LoginCheckStatus | null;
  lastKnownBal?: number | null;
  lastKnownBalAt?: number | null;
  acctStatus?: 'banned' | 'active' | string;
  banReason?: string | null;
  banAt?: number | null;
  bgReasonCode?: string | null;
  bgReasonText?: string | null;
  bgReasonAt?: number | null;
  bgReasonDay?: string | null;
  manualReloginRequired?: boolean;
  manualReloginRequiredAt?: number | null;
  expiredAt?: number | null;
  bgGenApplied?: number | null;
  sub2NoRefreshAt?: number | null;
  pageModePending?: boolean;
  pageModePendingAt?: number | null;
  checkinConfirmPending?: boolean;
  checkinConfirmPendingAt?: number | null;
  serverDateUntrusted?: string | null;
  identityQuarantineSummary?: { present: boolean; family?: string; atMs?: number; reason?: string; hasAccessToken?: boolean; hasRefreshToken?: boolean; hasSid?: boolean } | null;
  quarantineAction?: 'adopt' | 'discard' | '' | null;
  credGen?: number | null;
}

export interface StationConfig extends StationAccount {
  name: string;
  defName?: string;
  siteUrl: string;
  webUrl?: string | null;
  apiBase?: string | null;
  apiHost?: string | null;
  type: 'newapi' | 'webview' | 'apikey';
  webLogin: boolean;
  pinned?: boolean;
  adapterResolved?: StationFamily | null;
  transportResolved?: string | null;
  checkinStyle?: 'a' | 'b' | null;
  veloera?: boolean;
  veloeraCk?: boolean | null;
  quotaPerUnit?: number | null;
  quotaDay?: string | null;
  dispType?: DisplayCurrencyType;
  usdRate?: number | null;
  customSymbol?: string | null;
  customRate?: number | null;
  voCurrency?: string | null;
  probeShape?: string | null;
  probeDialect?: string | null;
  probePath?: string | null;
  probeStream?: boolean | null;
  probeCompat?: Record<string, unknown> | null;
  probeUa?: string | null;
  probeCache?: Record<string, unknown> | null;
  customHeaders?: Record<string, string> | null;
  hasSensitiveHeaders?: boolean;
  lastOkModel?: string | null;
  proxy?: ProxyConfig | null;
  checkinPath?: string | null;
  ckPage?: string | null;
  keyPage?: string | null;
  ckBtnSelector?: string | null;
  ckBtnText?: string | null;
  ckSteps?: CheckinStep[] | null;
  ckBtnAnchor?: Record<string, unknown> | null;
  ckApi?: { url: string; method?: string; body?: string } | null;
  /* 站型包单一生效源：包 id 或 'auto'（priority 最高候选）；旧类型字段由 bind 同步 */
  pluginId?: string | null;
  pluginVars?: Record<string, string> | null;
  pluginLoginPath?: string | null;
  pluginPrev?: Record<string, unknown> | null;
  ckFound?: Record<string, unknown> | null;
  ckTriedAt?: number | null;
  ckAbsentDay?: string | null;
  ckNeedVisible?: boolean;
  allowPrivateHost?: boolean;
  reloginCk?: boolean;
  reloginMode?: ReloginMode | null;
  visitCk?: boolean;
  genStyle?: string | null;
  loginPath?: string | null;
  checkinDisabled?: boolean;
  remark?: string | null;
  tzOffsetMin?: number | null;
  ckWindowStart?: string | null;
  ckWindowEnd?: string | null;
  activeAcctId?: string;
  accounts?: StationAccount[];
}

export interface GatewayConfig {
  enabled: boolean;
  port: number;
  allowLan: boolean;
  lanTls: boolean;
  tlsFingerprint: string;
  apiKey: string;
  checkinAckKey?: string;
  strategy: 'smart' | 'cost' | 'order' | 'rotate';
  onlyVerified: boolean;
  affinity: boolean;
  failover: boolean;
  crossProtocol: boolean;
  autoContinue: boolean;
  connectTimeoutSec: number;
  firstByteTimeoutSec: number;
  idleTimeoutSec: number;
  bodyTimeoutSec: number;
}
