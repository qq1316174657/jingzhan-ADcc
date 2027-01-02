use crate::bg_engine::{build_widget_snapshot_json, run_bg_account_sync_json, run_bg_account_sync_json_with_cb, cancel_bg_run};
use crate::crypto::{decrypt_backup_with_password, encrypt_backup_with_password};
use crate::gateway::{
    gateway_clear_logs_json, gateway_self_test_cancel_json, gateway_self_test_json,
    gateway_self_test_progress_json, gateway_start_json, gateway_status_json,
    gateway_stop_json, gateway_sync_routes_json,
};
use crate::http::{
    cancel_all_http, cancel_apk_download, cancel_http_batch, cancel_http_req,
    execute_apk_download_with_progress, execute_download_to_file, execute_http_fetch,
    reset_http_client_pool, ApkDownloadRequest, DownloadToFileRequest, HttpFetchRequest,
};
use crate::protocol::{
    build_client_headers_json, parse_checkin_response_json, parse_models_catalog_json,
    parse_station_snapshot_json,
};
use crate::search::{
    fetch_web_page, search_images, tavily_search, FetchPageRequest, SearchImagesRequest,
    TavilySearchRequest,
};
use crate::sse::{cancel_stream, spawn_http_stream, StreamStartRequest};
use crate::webdav::{webdav_download, webdav_test, webdav_upload, WebDavRequest};
use crate::workspace::{
    ws_delete_file, ws_glob_files, ws_list_files, ws_patch_file, ws_read_bundle,
    ws_read_file_lines, ws_read_raw_file, ws_search_text, ws_write_file,
};
use crate::zip_ops::{zip_extract_to_dir, zip_pack_dir};
use jni::objects::{JClass, JObject, JString, JValue};
use jni::sys::{jboolean, jdouble, jint, jlong, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;
use serde_json::{json, Value};
use zeroize::Zeroize;
use std::panic::{catch_unwind, AssertUnwindSafe};

fn get_str(env: &mut JNIEnv, s: JString) -> String {
    if s.is_null() {
        return String::new();
    }
    env.get_string(&s)
        .map(|js| js.into())
        .unwrap_or_default()
}

fn to_jstring(env: &JNIEnv, s: &str) -> jstring {
    env.new_string(s)
        .map(|js| js.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

// R33: panic payloads never reach JS; only a generic code + diag id.
static PANIC_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
fn panic_error_json() -> String {
    let id = PANIC_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    json!({"ok": false, "status": 0, "error": "rust_internal_error",
           "code": "rust_internal_error", "diagId": format!("panic-{}", id)}).to_string()
}
fn clear_pending_exception(env: &mut JNIEnv) {
    if env.exception_check().unwrap_or(false) { let _ = env.exception_clear(); }
}

fn jni_guard_str<F>(env: &mut JNIEnv, f: F) -> jstring
where
    F: FnOnce(&mut JNIEnv) -> String,
{
    clear_pending_exception(env);
    let out = match catch_unwind(AssertUnwindSafe(|| f(env))) {
        Ok(s) => s,
        Err(_) => panic_error_json(),
    };
    clear_pending_exception(env);
    to_jstring(env, &out)
}

fn jni_guard_void<F>(f: F)
where
    F: FnOnce(),
{
    let _ = catch_unwind(AssertUnwindSafe(f));
}

fn jni_guard_bool<F>(f: F) -> jboolean
where
    F: FnOnce() -> bool,
{
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(true) => JNI_TRUE,
        _ => JNI_FALSE,
    }
}

fn run_async_json<Fut>(fut: Fut) -> String
where
    Fut: std::future::Future<Output = String>,
{
    match crate::try_runtime() {
        Ok(rt) => rt.block_on(fut),
        Err(e) => json!({"ok": false, "status": 0, "error": e}).to_string(),
    }
}

pub fn dispatch_invoke_cmd(cmd: &str, payload_json: &str) -> String {
    // R33 unified guard; R51 locked app rejects sensitive invokes.
    match catch_unwind(AssertUnwindSafe(|| dispatch_invoke_inner(cmd, payload_json))) {
        Ok(s) => s,
        Err(_) => panic_error_json(),
    }
}

fn dispatch_invoke_inner(cmd: &str, payload_json: &str) -> String {
    let val: Value = serde_json::from_str(payload_json).unwrap_or_else(|_| json!({}));
    let cmd = cmd.trim();
    if crate::gateway::is_app_locked() && !matches!(cmd, "engine_info" | "gateway_status") {
        return json!({"ok": false, "error": "app_locked", "reasonCode": "app_locked"}).to_string();
    }
    match cmd {
        "engine_info" => crate::engine_info_json(),
        "build_client_headers" => build_client_headers_json(payload_json),
        "parse_models_catalog" => {
            let raw = val.get("rawBody").and_then(|v| v.as_str()).unwrap_or(payload_json);
            parse_models_catalog_json(raw)
        }
        "parse_station_snapshot" => {
            let fam = val.get("family").and_then(|v| v.as_str()).unwrap_or("newapi");
            let raw = val.get("rawBody").and_then(|v| v.as_str()).unwrap_or("");
            let qpu = val.get("quotaPerUnit").and_then(|v| v.as_f64()).unwrap_or(500_000.0);
            parse_station_snapshot_json(fam, raw, qpu)
        }
        "bg_build_widget_snapshot" => build_widget_snapshot_json(payload_json),
        "parse_checkin_response" => {
            let fam = val.get("family").and_then(|v| v.as_str()).unwrap_or("newapi");
            let st = val.get("status").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let raw = val.get("rawBody").and_then(|v| v.as_str()).unwrap_or("");
            parse_checkin_response_json(fam, st, raw)
        }
        "encrypt_backup" => {
            let pt = val.get("plaintext").and_then(|v| v.as_str()).unwrap_or("");
            let pw = val.get("password").and_then(|v| v.as_str()).unwrap_or("");
            match encrypt_backup_with_password(pt, pw) {
                Ok(data) => json!({"ok": true, "data": data}).to_string(),
                Err(e) => json!({"ok": false, "error": e}).to_string(),
            }
        }
        "decrypt_backup" => {
            let ej = val.get("envelopeJson").and_then(|v| v.as_str()).unwrap_or("");
            let pw = val.get("password").and_then(|v| v.as_str()).unwrap_or("");
            match decrypt_backup_with_password(ej, pw) {
                Ok(data) => json!({"ok": true, "data": data}).to_string(),
                Err(e) => json!({"ok": false, "error": e}).to_string(),
            }
        }
        // R24: foreground manual checkin enters the same per-account lock
        // as background sync (single Rust entry point).
        "bg_sync_account" => run_async_json(run_bg_account_sync_json(payload_json)),
        // Phase2 站型包：官方信封验签（Rust ring Ed25519）+ 索引验签防回滚 + TierB api pipeline
        "stationpack_verify" => crate::stationpack::verify_pack_envelope_json(payload_json),
        "stationpack_verify_index" => {
            let current_seq = val.get("currentSeq").and_then(|v| v.as_u64()).unwrap_or(0);
            let env_val = val.get("envelope").unwrap_or(&val);
            crate::stationpack::verify_index_envelope(env_val, current_seq).to_string()
        }
        "stationpack_run_api" => run_async_json(crate::stationpack::run_api_pipeline_json(payload_json)),
        "gateway_start" => gateway_start_json(payload_json),
        "gateway_stop" => gateway_stop_json(),
        "gateway_sync_routes" => gateway_sync_routes_json(payload_json),
        "gateway_status" => gateway_status_json(),
        "gateway_dry_run_route" => crate::gateway::gateway_dry_run_route_json(payload_json),
        "gateway_clear_logs" => gateway_clear_logs_json(),
        "gateway_unblock_route" => crate::gateway::gateway_unblock_route_json(payload_json),
        "gateway_self_test" => gateway_self_test_json(),
        "gateway_self_test_cancel" => gateway_self_test_cancel_json(),
        "gateway_self_test_progress" => gateway_self_test_progress_json(),
        "http_reset_pool" => {
            let cleared = reset_http_client_pool();
            json!({"ok": true, "cleared": cleared}).to_string()
        }
        other => json!({"ok": false, "error": format!("unknown rust cmd: {}", other)}).to_string(),
    }
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeInvoke(
    mut env: JNIEnv,
    _cls: JClass,
    cmd: JString,
    payload_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let c = get_str(e, cmd);
        let p = get_str(e, payload_json);
        dispatch_invoke_cmd(&c, &p)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeSetAppLocked(
    _env: JNIEnv,
    _cls: JClass,
    locked: jboolean,
) {
    jni_guard_void(|| crate::gateway::set_app_locked(locked != JNI_FALSE));
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeEngineInfo(
    mut env: JNIEnv,
    _cls: JClass,
) -> jstring {
    jni_guard_str(&mut env, |_| crate::engine_info_json())
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeHttpFetch(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<HttpFetchRequest>(&raw) {
            Ok(req) => run_async_json(async move {
                let resp = execute_http_fetch(req).await;
                serde_json::to_string(&resp)
                    .unwrap_or_else(|_| "{\"status\":0,\"error\":\"serialize failed\"}".to_string())
            }),
            Err(err) => json!({"status": 0, "error": format!("请求参数解析失败: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeHttpCancelAll(
    _env: JNIEnv,
    _cls: JClass,
) {
    jni_guard_void(cancel_all_http);
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeHttpCancelBatch(
    mut env: JNIEnv,
    _cls: JClass,
    batch_id: JString,
) {
    jni_guard_void(|| {
        let bid = get_str(&mut env, batch_id);
        cancel_http_batch(&bid);
    });
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeHttpCancelReq(
    mut env: JNIEnv,
    _cls: JClass,
    req_id: JString,
) {
    jni_guard_void(|| {
        let rid = get_str(&mut env, req_id);
        cancel_http_req(&rid);
    });
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeDownloadToFile(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<DownloadToFileRequest>(&raw) {
            Ok(req) => run_async_json(execute_download_to_file(req)),
            Err(err) => json!({"ok": false, "httpStatus": 0, "error": format!("下载参数解析失败: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeApkDownload(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
    callback: JObject,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        let req: ApkDownloadRequest = match serde_json::from_str(&raw) {
            Ok(r) => r,
            Err(err) => {
                return json!({"ok": false, "error": format!("更新下载参数错误: {}", err)}).to_string();
            }
        };
        let jvm = match e.get_java_vm() {
            Ok(vm) => vm,
            Err(_) => {
                return json!({"ok": false, "error": "无法获取 JVM 上下文"}).to_string();
            }
        };
        let global_cb = if callback.is_null() {
            None
        } else {
            e.new_global_ref(callback).ok()
        };
        run_async_json(execute_apk_download_with_progress(req, move |prog_json| {
            if let Some(ref gcb) = global_cb {
                if let Ok(mut guard) = jvm.attach_current_thread() {
                    let _ = guard.with_local_frame(8, |env| -> jni::errors::Result<()> {
                        if let Ok(jstr) = env.new_string(&prog_json) {
                            let obj: &JObject = &jstr;
                            let _ = env.call_method(
                                gcb.as_obj(),
                                "onProgress",
                                "(Ljava/lang/String;)V",
                                &[JValue::Object(obj)],
                            );
                            if env.exception_check().unwrap_or(false) {
                                let _ = env.exception_clear();
                            }
                        }
                        Ok(())
                    });
                }
            }
        }))
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeApkDownloadCancel(
    mut env: JNIEnv,
    _cls: JClass,
    dl_id: JString,
) {
    jni_guard_void(|| {
        let id = get_str(&mut env, dl_id);
        cancel_apk_download(&id);
    });
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeStreamStart(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
    callback: JObject,
) -> jboolean {
    jni_guard_bool(|| {
        if callback.is_null() {
            return false;
        }
        let raw = get_str(&mut env, req_json);
        let req: StreamStartRequest = match serde_json::from_str(&raw) {
            Ok(r) => r,
            Err(_) => return false,
        };
        let jvm = match env.get_java_vm() {
            Ok(vm) => vm,
            Err(_) => return false,
        };
        let global_cb = match env.new_global_ref(callback) {
            Ok(g) => g,
            Err(_) => return false,
        };
        let started = spawn_http_stream(req, move |sid, payload| {
            let _ = catch_unwind(AssertUnwindSafe(|| {
                if let Ok(mut guard) = jvm.attach_current_thread() {
                    let _ = guard.with_local_frame(8, |env| -> jni::errors::Result<()> {
                        if let (Ok(jsid), Ok(jpay)) = (env.new_string(sid), env.new_string(&payload)) {
                            let sid_obj: &JObject = &jsid;
                            let pay_obj: &JObject = &jpay;
                            let _ = env.call_method(
                                global_cb.as_obj(),
                                "onEvent",
                                "(Ljava/lang/String;Ljava/lang/String;)V",
                                &[JValue::Object(sid_obj), JValue::Object(pay_obj)],
                            );
                            if env.exception_check().unwrap_or(false) { let _ = env.exception_clear(); }
                        }
                        Ok(())
                    });
                }
            }));
        });
        started
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeStreamCancel(
    mut env: JNIEnv,
    _cls: JClass,
    stream_id: JString,
) {
    jni_guard_void(|| {
        let sid = get_str(&mut env, stream_id);
        let _ = cancel_stream(&sid);
    });
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWebDavTest(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<WebDavRequest>(&raw) {
            Ok(req) => run_async_json(webdav_test(req)),
            Err(err) => json!({"ok": false, "status": 0, "message": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWebDavUpload(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<WebDavRequest>(&raw) {
            Ok(req) => run_async_json(webdav_upload(req)),
            Err(err) => json!({"ok": false, "status": 0, "message": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWebDavDownload(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<WebDavRequest>(&raw) {
            Ok(req) => run_async_json(webdav_download(req)),
            Err(err) => json!({"ok": false, "status": 0, "message": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeFetchWebPage(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<FetchPageRequest>(&raw) {
            Ok(req) => run_async_json(fetch_web_page(req)),
            Err(err) => json!({"ok": false, "error": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeSearchImages(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<SearchImagesRequest>(&raw) {
            Ok(req) => run_async_json(search_images(req)),
            Err(err) => json!({"ok": false, "error": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeTavilySearch(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        match serde_json::from_str::<TavilySearchRequest>(&raw) {
            Ok(req) => run_async_json(tavily_search(req)),
            Err(err) => json!({"ok": false, "status": 0, "error": format!("参数错误: {}", err)}).to_string(),
        }
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeBuildClientHeaders(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        build_client_headers_json(&raw)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeParseModelsCatalog(
    mut env: JNIEnv,
    _cls: JClass,
    raw_body: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, raw_body);
        parse_models_catalog_json(&raw)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeParseStationSnapshot(
    mut env: JNIEnv,
    _cls: JClass,
    family: JString,
    raw_body: JString,
    quota_per_unit: jdouble,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let fam = get_str(e, family);
        let raw = get_str(e, raw_body);
        parse_station_snapshot_json(&fam, &raw, quota_per_unit)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeBgSyncAccount(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        run_async_json(run_bg_account_sync_json(&raw))
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeBgSyncAccountEx(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
    persist_cb: JObject,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        let jvm = e.get_java_vm().ok();
        let global_cb = if persist_cb.is_null() {
            None
        } else {
            e.new_global_ref(persist_cb).ok()
        };
        let cb_opt: Option<crate::bg_engine::TokenPersistCb> = match (jvm, global_cb) {
            (Some(vm), Some(gcb)) => Some(Box::new(move |patch_json: &str| -> bool {
                if let Ok(mut guard) = vm.attach_current_thread() {
                    let res = guard.with_local_frame(8, |env| -> jni::errors::Result<bool> {
                        if let Ok(jstr) = env.new_string(patch_json) {
                            let obj: &JObject = &jstr;
                            let call_res = env.call_method(
                                gcb.as_obj(),
                                "onPersist",
                                "(Ljava/lang/String;)Z",
                                &[JValue::Object(obj)],
                            );
                            if env.exception_check().unwrap_or(false) {
                                let _ = env.exception_clear();
                                return Ok(false);
                            }
                            if let Ok(val) = call_res {
                                return Ok(val.z().unwrap_or(false));
                            }
                        }
                        Ok(false)
                    });
                    return res.unwrap_or(false);
                }
                false
            })),
            _ => None,
        };
        run_async_json(run_bg_account_sync_json_with_cb(&raw, cb_opt))
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeBgCancelRun(
    mut env: JNIEnv,
    _cls: JClass,
    run_id: JString,
) {
    jni_guard_void(|| {
        let rid = get_str(&mut env, run_id);
        cancel_bg_run(&rid);
    });
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeBgBuildWidgetSnapshot(
    mut env: JNIEnv,
    _cls: JClass,
    req_json: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let raw = get_str(e, req_json);
        build_widget_snapshot_json(&raw)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeParseCheckinResponse(
    mut env: JNIEnv,
    _cls: JClass,
    family: JString,
    http_status: jint,
    raw_body: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let fam = get_str(e, family);
        let raw = get_str(e, raw_body);
        parse_checkin_response_json(&fam, http_status, &raw)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsListFiles(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    sub_path: JString,
    max_entries: jint,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let sub = get_str(e, sub_path);
        ws_list_files(&root, &sub, max_entries)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsGlobFiles(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    pattern: JString,
    max_entries: jint,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let pat = get_str(e, pattern);
        ws_glob_files(&root, &pat, max_entries)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsSearchText(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    query: JString,
    is_regex: jboolean,
    max_hits: jint,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let q = get_str(e, query);
        ws_search_text(&root, &q, is_regex != 0, max_hits)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsReadFileLines(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    rel_path: JString,
    start_line: jint,
    end_line: jint,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let rel = get_str(e, rel_path);
        ws_read_file_lines(&root, &rel, start_line, end_line)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsReadRawFile(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    rel_path: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let rel = get_str(e, rel_path);
        ws_read_raw_file(&root, &rel)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsReadBundle(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    max_files: jint,
    max_chars: jint,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        ws_read_bundle(&root, max_files, max_chars)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsWriteFile(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    rel_path: JString,
    content: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let rel = get_str(e, rel_path);
        let body = get_str(e, content);
        ws_write_file(&root, &rel, &body)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsPatchFile(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    rel_path: JString,
    search_str: JString,
    replace_str: JString,
    replace_all: jboolean,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let rel = get_str(e, rel_path);
        let s = get_str(e, search_str);
        let r = get_str(e, replace_str);
        ws_patch_file(&root, &rel, &s, &r, replace_all != 0)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsDeleteFile(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    rel_path: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let root = get_str(e, root_dir);
        let rel = get_str(e, rel_path);
        ws_delete_file(&root, &rel)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsZipExtract(
    mut env: JNIEnv,
    _cls: JClass,
    zip_path: JString,
    target_dir: JString,
    max_files: jint,
    max_bytes: jlong,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let zp = get_str(e, zip_path);
        let td = get_str(e, target_dir);
        zip_extract_to_dir(&zp, &td, max_files, max_bytes)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeWsZipPack(
    mut env: JNIEnv,
    _cls: JClass,
    root_dir: JString,
    out_zip_path: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let rd = get_str(e, root_dir);
        let oz = get_str(e, out_zip_path);
        zip_pack_dir(&rd, &oz)
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeEncryptBackup(
    mut env: JNIEnv,
    _cls: JClass,
    plaintext: JString,
    password: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let mut pt = get_str(e, plaintext);
        let mut pw = get_str(e, password);
        let res = match encrypt_backup_with_password(&pt, &pw) {
            Ok(env_json) => json!({"ok": true, "data": env_json}).to_string(),
            Err(err) => json!({"ok": false, "error": err}).to_string(),
        };
        pt.zeroize(); pw.zeroize(); res
    })
}

#[no_mangle]
pub extern "system" fn Java_com_adcc_relaypreview_RustCoreBridge_nativeDecryptBackup(
    mut env: JNIEnv,
    _cls: JClass,
    envelope_json: JString,
    password: JString,
) -> jstring {
    jni_guard_str(&mut env, |e| {
        let ej = get_str(e, envelope_json);
        let mut pw = get_str(e, password);
        let res = match decrypt_backup_with_password(&ej, &pw) {
            Ok(plain) => json!({"ok": true, "data": plain}).to_string(),
            Err(err) => json!({"ok": false, "error": err}).to_string(),
        };
        pw.zeroize(); res
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dispatch_invoke_engine_info_and_unknown_cmd() {
        let info: Value = serde_json::from_str(&dispatch_invoke_cmd("engine_info", "{}")).unwrap();
        assert_eq!(info["engine"], "rust+web");
        assert_eq!(info["panicGuard"], "catch_unwind");
        // R33: panic json carries no payload text
        let pj: Value = serde_json::from_str(&panic_error_json()).unwrap();
        assert_eq!(pj["code"], "rust_internal_error");
        assert!(pj["diagId"].as_str().unwrap().starts_with("panic-"));
        // R51 locked-dispatch covered in gateway tests (serialized there
        // to avoid racing the process-global lock flag).

        let unk: Value = serde_json::from_str(&dispatch_invoke_cmd("nope", "{}")).unwrap();
        assert_eq!(unk["ok"], false);
    }
}
