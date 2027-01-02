#![recursion_limit = "256"]
pub mod bg_engine;
pub mod crypto;
pub mod gateway;
pub mod http;
pub mod jni_bridge;
pub mod protocol;
pub mod search;
pub mod security;
pub mod sse;
pub mod stationpack;
pub mod webdav;
pub mod workspace;
pub mod zip_ops;

use once_cell::sync::OnceCell;
use serde_json::json;
use tokio::runtime::{Builder, Runtime};

static RUNTIME: OnceCell<Result<Runtime, String>> = OnceCell::new();

pub fn try_runtime() -> Result<&'static Runtime, String> {
    let res = RUNTIME.get_or_init(|| {
        Builder::new_multi_thread()
            .worker_threads(4)
            .max_blocking_threads(16)
            .thread_name("jz-rust-rt")
            .enable_all()
            .build()
            .map_err(|e| format!("failed to initialize mirror_core tokio runtime: {}", e))
    });
    match res {
        Ok(rt) => Ok(rt),
        Err(e) => Err(e.clone()),
    }
}

pub fn engine_info_json() -> String {
    json!({
        "engine": "rust+web",
        "phase": 8,
        "crate": "mirror_core",
        "version": env!("CARGO_PKG_VERSION"),
        "arch": std::env::consts::ARCH,
        "os": std::env::consts::OS,
        "tls": "rustls",
        "panicGuard": "catch_unwind",
        "modules": [
            "http_pool",
            "http_full",
            "http_download_sha256",
            "apk_update_downloader",
            "bg_sync_http",
            "connector_http",
            "search_http",
            "tavily_search",
            "web_page_reader",
            "image_search",
            "protocol_headers",
            "protocol_parsers",
            "checkin_parser",
            "bg_widget_engine",
            "bg_sync_state_machine",
            "unified_rpc_invoke",
            "sse_stream",
            "webdav_sync",
            "workspace_fs",
            "regex_search",
            "zip_ops",
            "backup_crypto",
            "local_gateway"
        ]
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_engine_info_and_runtime_init() {
        let v: serde_json::Value = serde_json::from_str(&engine_info_json()).unwrap();
        assert_eq!(v["engine"], "rust+web");
        assert_eq!(v["phase"], 8);
        assert_eq!(v["panicGuard"], "catch_unwind");
        assert_eq!(v["modules"].as_array().unwrap().len(), 23);
        assert!(try_runtime().is_ok());
    }
}
