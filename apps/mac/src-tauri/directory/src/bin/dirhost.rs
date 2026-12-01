//! The Directory's commands over stdin/stdout, without the app window: the
//! engine's tests, the bench and a bare `node dist-engine/main.mjs` start this
//! and speak to it as they would to the Tauri shell (src/engine/shell.ts):
//!
//!   in:  {"event":"shell","requestId":"…","command":"duck.read","params":{…}}
//!   out: {"id":0,"method":"shell.result","params":{"requestId":"…","result":…}} (or "error")
//!   out: {"id":0,"method":"shell.event","params":{"topic":"…",…}}
//!
//! Each request runs on its own thread. It stops when its input closes (the engine has gone).

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

fn main() {
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let send = {
        let out = out.clone();
        move |v: Value| {
            // Node's readline also ends a line at U+2028 and U+2029, so they go escaped (still the same JSON).
            let line = v.to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029");
            let mut o = out.lock().unwrap();
            let _ = writeln!(o, "{line}");
            let _ = o.flush();
        }
    };
    let emit: climbos_directory::Emit = {
        let send = send.clone();
        Arc::new(move |params: Value| send(json!({ "id": 0, "method": "shell.event", "params": params })))
    };
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v.get("event").and_then(Value::as_str) != Some("shell") {
            continue;
        }
        let id = v.get("requestId").and_then(Value::as_str).unwrap_or_default().to_string();
        let command = v.get("command").and_then(Value::as_str).unwrap_or_default().to_string();
        let params = v.get("params").cloned().unwrap_or(Value::Null);
        let (send, emit) = (send.clone(), emit.clone());
        std::thread::spawn(move || {
            let reply = match climbos_directory::handle(&command, &params, &emit) {
                Ok(result) => json!({ "requestId": id, "result": result }),
                Err(error) => json!({ "requestId": id, "error": error }),
            };
            send(json!({ "id": 0, "method": "shell.result", "params": reply }));
        });
    }
    climbos_directory::duck::host().exit_all();
}
