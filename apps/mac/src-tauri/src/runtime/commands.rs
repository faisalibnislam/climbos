//! The background window's way into the Rust runtime while both exist (`rust` mode): one command, `rt_call`, guarded
//! like every background command (only that window, on the app's own pages). The window gets the runtime's launch
//! steps, person, sync state and team as `climbos://rt` events.

use serde_json::{json, Value};
use tauri::{Manager, Webview};

use super::{get, mode, starting};
use crate::sync::center::Caller;

/// `command`: "mode", "window_started" (its gateway and jobs are up), "status", "local_api" {method, path, body, caller}, "lease", "sign_in", "cancel_sign_in",
/// "sign_out", "retry_sync", "note_arrived" {count}.
#[tauri::command]
pub async fn rt_call(webview: Webview, command: String, params: Value) -> Result<Value, String> {
    crate::background::guard(&webview)?;
    if command == "window_started" {
        super::launch::window_started(webview.app_handle());
        return Ok(Value::Null);
    }
    call(&command, &params).await
}

pub async fn call(command: &str, params: &Value) -> Result<Value, String> {
    if command == "mode" {
        return Ok(json!({ "mode": mode(), "starting": starting() }));
    }
    if command == "note_arrived" {
        crate::sync::center::note_arrived(params.get("count").and_then(Value::as_u64).unwrap_or(0) as usize, crate::sync::controller::now_ms());
        return Ok(Value::Null);
    }
    let Some(rt) = get() else {
        return if command == "status" { Ok(json!({ "mode": mode(), "started": false })) } else { Err("climbOS is still starting. Try again in a moment.".into()) };
    };
    match command {
        "status" => Ok(rt.status()),
        "local_api" => {
            let caller = Caller { role: params["caller"]["role"].as_str().unwrap_or("anon").to_string(), claims: params["caller"]["claims"].clone() };
            let answer = rt.local_api(params["method"].as_str().unwrap_or("GET"), params["path"].as_str().unwrap_or(""), &params["body"], &caller).await;
            Ok(match answer {
                Some((status, body)) => json!({ "status": status, "body": body }),
                None => Value::Null,
            })
        }
        "lease" => Ok(json!({ "holds": rt.lease_tick().await })),
        "sign_in" => {
            rt.start_sign_in();
            Ok(serde_json::to_value(rt.launch()).unwrap_or_default())
        }
        "cancel_sign_in" => {
            rt.cancel_sign_in();
            Ok(Value::Null)
        }
        "sign_out" => {
            rt.sign_out().await;
            Ok(Value::Null)
        }
        "retry_sync" => {
            rt.retry_sync();
            Ok(serde_json::to_value(rt.sync_state()).unwrap_or_default())
        }
        other => Err(format!("The runtime doesn't know {other:?}.")),
    }
}
