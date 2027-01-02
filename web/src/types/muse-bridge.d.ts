/** Auto-generated TypeScript contract for Android/Rust MuseBridge (v4.1.10 Rust+Web). */
export interface MuseBridgeApi {
  httpFetch(url: string, method: string, headersJson: string, body: string, callbackId: string): void;
  httpFetchEx(url: string, method: string, headersJson: string, body: string, timeoutMs: number, callbackId: string): void;
  sessionFetch(url: string, method: string, headersJson: string, body: string, callbackId: string): void;
  sessionFetchEx(url: string, method: string, headersJson: string, body: string, acctKey: string, callbackId: string): void;
  sessionFetchEx2(url: string, method: string, headersJson: string, body: string, acctKey: string, timeoutMs: number, callbackId: string): void;
  acctSessionSave(origin: string, acctKey: string): void;
  acctSessionSwitch(origin: string, acctKey: string): boolean;
  acctSessionPrepareBlank(origin: string, acctKey: string): void;
  acctSessionClear(origin: string, acctKey: string): void;
  deleteAccountProfile?(acctKey: string): boolean;
  setBackInterceptActive?(active: boolean): void;
  oauthCookieSave(acctKey: string): void;
  oauthCookieRestore(acctKey: string): boolean;
  oauthCookieClear(acctKey: string): void;
  oauthCookieStatus(acctKey: string): string;
  isOnline(): boolean;
  getNetworkState(): string;
  netEnvSig(): string;
  httpCancelAll(): void;
  httpCancelBatch(batchId: string): void;
  webCloseActive(): void;
  webFetch(url: string, method: string, headersJson: string, body: string, callbackId: string): void;
  webAct(url: string, callbackId: string): void;
  webActEx(url: string, hintJson: string, callbackId: string): void;
  webActCancelAll(): void;
  webLogin(url: string, callbackId: string): void;
  webLoginPw(url: string, vaultKey: string, callbackId: string): void;
  webLoginSkip(callbackId: string): void;
  webLs(url: string, op: string, pairsJson: string, callbackId: string): void;
  webCopyKey(url: string, callbackId: string): void;
  setChromeDark(dark: boolean): void;
  openWeb(url: string, mode: string, title: string, callbackId: string): void;
  openWebEx(url: string, mode: string, title: string, hintJson: string, callbackId: string): void;
  openWebAcct(url: string, mode: string, title: string, hintJson: string, acctKey: string, callbackId: string): void;
  clearSessionFor(url: string): void;
  storePut(key: string, value: string): boolean;
  storePutSync?(key: string, value: string): boolean;
  storeGet(key: string): string;
  storeDel(key: string): void;
  vaultPut(key: string, value: string): boolean;
  vaultDel(key: string): void;
  saveStationSensitiveHeaders(stationId: string, headersJson: string): boolean;
  getStationSensitiveHeaders(stationId: string): string;
  deleteStationSensitiveHeaders(stationId: string): void;
  setAppLockedRuntime(locked: boolean): void;
  isAppLockedRuntime(): boolean;
  getNativeApiLevel(): number;
  hasOriginCookies(origin: string, acctKey: string): boolean;
  getDeviceDiagInfo(): string;
  getSystemFontScale(): number;
  getThemeMode(): string;
  setThemeMode(mode: string): boolean;
  clearDnsCache(): void;
  haptic(kind: string): void;
  isHapticsEnabled(): boolean;
  setHapticsEnabled(on: boolean): boolean;
  setProxyMap(json: string): string; /* JSON三态回执 */
  setWebUa(ua: string): string; /* JSON三态回执 */
  getVaultSecurityStateAsync(callbackId: string): void;
  getVaultSecurityState(): string; /* {softwareFallback,sinceMs,keystoreSkipUntilMs,storageLevel,swRemaining,keystoreHardware} */
  getProxyMap(): string;
  acctLsSave(origin: string, acctKey: string, pairsJson: string): void;
  acctLsGet(origin: string, acctKey: string): string;
  acctLsClear(origin: string, acctKey: string): void;
  logDiag(cat: string, target: string, status: number, msg: string): void;
  logDiagEx(lvl: string, cat: string, target: string, status: number, msg: string): void;
  getDiagLogs(): string;
  clearDiagLogs(): void;
  getLockMode(): string;
  setLockMode(mode: string): boolean;
  isBiometricReady(): boolean;
  requestBiometricAuth(title: string, subtitle: string, callbackId: string): void;
  hasNotificationPermission(): boolean;
  requestNotificationPermission(): void;
  syncNativeMeta(bgMetaJson: string, widgetSnapJson: string): boolean;
  clearBgExpiredCooldown?(acctKey: string): boolean;
  getExactAlarmStatus?(): boolean;
  requestExactAlarmPermission?(): boolean;
  setBgSchedule(cfgJson: string): boolean;
  getBgSchedule(): string;
  runBgCheckinNow(): void;
  peekBgUpdates(): string;
  peekBgUpdatesBatch(limit: number): string;
  ackBgUpdates(maxAt: number): void;
  ackBgUpdatesSelective(ackKeysJson: string): void;
  consumeBgUpdates(): string;
  consumePendingShortcut(): string;
  saveWebDavConfig(url: string, user: string, pass: string, remoteFile: string, autoDaily: boolean, encPass: string): void;
  saveWebDavConfigEx(url: string, user: string, pass: string, remoteFile: string, autoDaily: boolean, encPass: string, clearEncPass: boolean): void;
  getWebDavConfig(): string;
  webdavTest(url: string, user: string, pass: string, callbackId: string): void;
  webdavUpload(baseJson: string, includeVault: boolean, vaultKeysJson: string, includeCookies: boolean, callbackId: string): void;
  webdavDownload(overrideEncPass: string, callbackId: string): void;
  decryptBackupText(encryptedJson: string, password: string, callbackId: string): void;
  applyStagedVault(stageId: string, remapJson: string): number;
  exportBackupFile(filename: string, baseJson: string, includeVault: boolean, vaultKeysJson: string, includeCookies: boolean, callbackId: string): void;
  exportBackupFileEx(filename: string, baseJson: string, includeVault: boolean, vaultKeysJson: string, includeCookies: boolean, encryptPassword: string, callbackId: string): void;
  pickBackupFile(callbackId: string): void;
  importSensitiveCookies(cookiesJson: string): void;
  canInstallPackages(): boolean;
  getDownloadedApkInfo(): string;
  cancelApkDownload(): void;
  installDownloadedApk(callbackId: string): void;
  downloadAndInstallApk(url: string, expectedSha256: string, callbackId: string): void;
  openExternalBrowser(url: string): void;
  setScreenOrientation(mode: string): void;
  copyToClipboard(text: string): string; /* JSON三态回执 */
  setShellPolicy(enable: boolean, allowRoot: boolean): string; /* JSON三态回执 */
  connSaveTokenEx(provider: string, token: string, baseUrl: string, bindOrigin?: string): string; /* JSON回执 {ok,boundOrigin?,error?} */
  httpRequestFull(url: string, method: string, headersJson: string, body: string, timeoutMs: number, callbackId: string): void;
  httpRequestFullCancel(callbackId: string): void;
  setPhoneControlEnabled(enabled: boolean): string; /* JSON三态回执 */
  phoneCancelAll(): void;
  phoneCheckRoot(callbackId: string): void;
  phoneListApps(query: string, callbackId: string): void;
  phoneLaunchApp(pkgOrQuery: string, waitMs: number, captureAfter: boolean, callbackId: string): void;
  phoneCaptureScreen(withUiTree: boolean, callbackId: string): void;
  phoneAction(actionJson: string, callbackId: string): void;
  saveTextToDownloads(filename: string, mimeType: string, textContent: string, callbackId: string): void;
  saveBase64ToDownloads(filename: string, mimeType: string, base64Data: string, callbackId: string): void;
  downloadUrlToDownloads(url: string, filename: string, callbackId: string): void;
  downloadUrlToDownloadsEx(url: string, filename: string, referer: string, callbackId: string): void;
  continuousServiceStart(title: string, detail: string, step: number): void;
  continuousServiceUpdate(title: string, detail: string, step: number, paused: boolean): void;
  continuousServiceStop(): void;
  getEngineInfo(): string;
  rustBuildClientHeaders(ua: string, shape: string, sessionId: string, stripBeta: boolean): string;
  rustBuildClientHeadersEx(ua: string, shape: string, sessionId: string, stripBeta: boolean, uid: string, veloera: boolean): string;
  rustParseModelsCatalog(rawBody: string): string;
  invokeRust(cmd: string, payloadJson: string): string;
  dbInvokeSync(cmd: string, payloadJson: string): string;
  dbInvokeAsync(cmd: string, payloadJson: string, callbackId: string): void;
  dbGetKv(key: string): string;
  dbPutKv?(key: string, value: string): boolean;
  dbDeleteKv?(key: string): boolean;
  rustParseStationSnapshot(family: string, rawBody: string, quotaPerUnit: number): string;
  rustParseCheckinResponse(family: string, httpStatus: number, rawBody: string): string;
  webLoginEx(url: string, oauthPref: string, callbackId: string): void;
  webLoginEx2(url: string, oauthPref: string, acctKey: string, callbackId: string): void;
  gatewayInvoke(cmd: string, payloadJson: string): string;
  gatewayGetLanIps(): string;
}

declare global {
  interface Window {
    MuseBridge?: MuseBridgeApi;
    AndroidBridge?: { showTip(msg: string): void };
    getRustEngineInfo?: () => Record<string, unknown> | null;
    __museDbResult?: (callbackId: string, payload: unknown) => void;
    __museDbCallbacks?: Record<string, (payload: unknown) => void>;
  }
}
export {};
