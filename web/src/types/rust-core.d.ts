/** Typed contracts for MirrorStation Rust Core (libmirror_core.so) Phase 8. */

export type RustCoreModuleName =
  | 'http_pool'
  | 'http_full'
  | 'http_download_sha256'
  | 'apk_update_downloader'
  | 'bg_sync_http'
  | 'connector_http'
  | 'search_http'
  | 'tavily_search'
  | 'web_page_reader'
  | 'image_search'
  | 'protocol_headers'
  | 'protocol_parsers'
  | 'checkin_parser'
  | 'bg_widget_engine'
  | 'bg_sync_state_machine'
  | 'unified_rpc_invoke'
  | 'sse_stream'
  | 'webdav_sync'
  | 'workspace_fs'
  | 'regex_search'
  | 'zip_ops'
  | 'backup_crypto';

export interface RustEngineInfo {
  engine: 'rust+web' | 'java-fallback';
  phase?: number;
  crate?: string;
  version: string;
  arch?: string;
  os?: string;
  tls?: string;
  panicGuard?: string;
  modules?: RustCoreModuleName[];
  available?: boolean;
  reason?: string;
}

export interface RustProtocolHeadersResult {
  ok: boolean;
  headers?: Record<string, string>;
  defaults?: {
    codexCliUa: string;
    codexVscodeUa: string;
    claudeCliUa: string;
    opencodeUa: string;
  };
  error?: string;
}

export interface RustModelsCatalogResult {
  ok: boolean;
  hasStruct?: boolean;
  count?: number;
  models: string[];
  error?: string;
}

export interface RustStationSnapshotResult {
  ok: boolean;
  family?: string;
  balance?: number | null;
  totalCost?: number | null;
  requests?: number | null;
  checkedIn?: boolean;
  voCurrency?: string;
  error?: string;
}

export interface RustWebDavResult {
  ok: boolean;
  status: number;
  message: string;
  encrypted?: boolean;
  needPassword?: boolean;
  name?: string;
  content?: string;
}
