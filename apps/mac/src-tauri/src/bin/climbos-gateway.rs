//! The Rust gateway without the app, over stdin/stdout, for the parity tests
//! (apps/mac/src/engine/local-supabase/gateway-parity.test.ts): the same requests go to the TypeScript gateway and
//! to this one, and the answers are compared byte for byte. Built only with `--features gateway-cli`; never part of
//! the app.
//!
//! `climbos-gateway --socket <dir> [--port 5432] --database <name> [--user climbos_app] --data <folder>`
//!
//! One JSON request per line: `{"id":1,"method":"GET","url":"/rest/v1/x?select=id","headers":{…},"body":<base64 or
//! null>,"caller":{"role":"authenticated","claims":{…}} or null}`, answered with
//! `{"id":1,"status":200,"headers":{…},"body":<base64>,"ms":0.4}`. `{"id":2,"command":"reload_schema"}` reads the
//! schema again. A line `{"ready":true}` is written once the gateway is open.

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::Instant;

use base64::Engine as _;
use climbos_mac_lib::db::{self, Role};
use climbos_mac_lib::gateway::{json, Caller, Gateway, GwRequest, Options};
use serde_json::{json, Value};

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    let b64 = base64::engine::general_purpose::STANDARD;
    let target = db::Target {
        socket_dir: PathBuf::from(arg("--socket").expect("--socket")),
        port: arg("--port").and_then(|p| p.parse().ok()).unwrap_or(5432),
        database: arg("--database").expect("--database"),
        user: arg("--user").unwrap_or_else(|| "climbos_app".into()),
    };
    let data = PathBuf::from(arg("--data").expect("--data"));
    let g = tauri::async_runtime::block_on(async {
        let svc = db::open_standalone(None, target, 8).await.expect("database");
        Gateway::open(svc, Options { data, restrict_sessions: false }).await.expect("gateway")
    });
    let stdout = std::io::stdout();
    let say = |v: Value| {
        let mut out = stdout.lock();
        let _ = writeln!(out, "{v}");
        let _ = out.flush();
    };
    say(json!({ "ready": true }));
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        if req.get("command").and_then(Value::as_str) == Some("reload_schema") {
            let ok = tauri::async_runtime::block_on(g.reload_schema()).is_ok();
            say(json!({ "id": id, "ok": ok }));
            continue;
        }
        let caller = req.get("caller").filter(|c| !c.is_null()).map(|c| {
            let role = match c.get("role").and_then(Value::as_str) {
                Some("authenticated") => Role::Authenticated,
                Some("service_role") => Role::ServiceRole,
                _ => Role::Anon,
            };
            let claims = c.get("claims").map(|v| json::parse(&v.to_string()).unwrap_or(json::Js::Null)).unwrap_or_else(json::Js::obj);
            Caller { role, claims }
        });
        let headers = req.get("headers").and_then(Value::as_object).map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.to_ascii_lowercase(), v.to_string()))).collect()).unwrap_or_default();
        let body = req.get("body").and_then(Value::as_str).and_then(|s| b64.decode(s).ok()).unwrap_or_default();
        let gw = GwRequest {
            method: req.get("method").and_then(Value::as_str).unwrap_or("GET").to_string(),
            url: req.get("url").and_then(Value::as_str).unwrap_or("/").to_string(),
            headers,
            body,
        };
        let t = Instant::now();
        let out = tauri::async_runtime::block_on(g.handle(gw, caller));
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        let headers: serde_json::Map<String, Value> = out.headers.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect();
        say(json!({ "id": id, "status": out.status, "headers": headers, "body": b64.encode(&out.body), "ms": ms }));
    }
}
