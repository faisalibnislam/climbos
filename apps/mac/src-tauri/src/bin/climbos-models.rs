//! The local models without the app, over stdin/stdout, for the quality gate
//! (packages/leads/quality/evaluate.ts) and tests. One JSON request per line,
//! `{"id":1,"command":"models.embed","params":{…}}`, answered with
//! `{"id":1,"result":…}` or `{"id":1,"error":"…"}`; streamed events come as
//! `{"event":{…}}`. Same commands as the app's shell (src/models/mod.rs).
//! Built only with `--features models-cli`; never part of the app.

use std::io::{BufRead, Write};

use serde_json::{json, Value};

fn main() {
    // The quality gates point at a cache folder (/Volumes/…/climbos-model-cache) they check themselves; the app always
    // requires each file's recorded checksum.
    climbos_mac_lib::models::set_require_pins(false);
    let stdout = std::sync::Mutex::new(std::io::stdout());
    let say = |v: Value| {
        let mut out = stdout.lock().unwrap();
        let _ = writeln!(out, "{v}");
        let _ = out.flush();
    };
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(req) = serde_json::from_str::<Value>(&line) else { continue };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let command = req.get("command").and_then(Value::as_str).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or(Value::Null);
        let outcome = climbos_mac_lib::models::handle(command, &params, &|event| say(json!({ "event": event })));
        say(match outcome {
            Ok(result) => json!({ "id": id, "result": result }),
            Err(error) => json!({ "id": id, "error": error }),
        });
    }
    // Before exiting: llama.cpp aborts at exit while a model is loaded.
    climbos_mac_lib::models::unload_all();
}
