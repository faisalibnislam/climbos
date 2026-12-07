//! `climbOS mcp`: what Claude Desktop and Claude Code launch. It relays MCP messages between Claude (stdin/stdout,
//! one JSON-RPC message per line) and the running climbOS app (server.rs, 127.0.0.1 only). It never opens the
//! database itself.
//!
//! Settings come from the environment the config snippet sets:
//! - `CLIMBOS_MCP_TOKEN`: the connection token (Settings › Connect Claude);
//! - `CLIMBOS_MCP_DATA`: climbOS's data folder, where the app writes its port (default: the app's own).
//!
//! When climbOS isn't open, or the token was revoked, every request gets a JSON-RPC error that says so (Claude shows
//! it), and the next request tries again, so opening climbOS later is enough. Logs go to stderr only.

use std::io::{BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::protocol::{error, NOT_ALLOWED};
use super::server::{port_file, read_line};

pub const NOT_RUNNING: &str = "climbOS isn't open on this Mac. Open climbOS (and sign in), then try again.";
const NO_TOKEN: &str = "This Claude connection has no climbOS token. Copy the snippet again from climbOS › Settings › Connect Claude.";

/// The data folder: CLIMBOS_MCP_DATA, else CLIMBOS_DATA_DIR, else the app's (~/Library/Application Support/app.climbos.climbOS).
pub fn data_dir() -> Option<PathBuf> {
    for k in ["CLIMBOS_MCP_DATA", "CLIMBOS_DATA_DIR"] {
        if let Some(d) = std::env::var_os(k).filter(|d| !d.is_empty()) {
            return Some(PathBuf::from(d));
        }
    }
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Application Support/app.climbos.climbOS"))
}

/// The answer to a request while there is no connection (None for notifications and responses).
pub fn offline_reply(line: &str, why: &str) -> Option<Value> {
    let msg: Value = serde_json::from_str(line).ok()?;
    let id = msg.get("id")?;
    msg.get("method")?;
    Some(error(id, NOT_ALLOWED, why, None))
}

/// Connects and says hello: the stream, or why not.
pub fn connect(data: &std::path::Path, token: &str) -> Result<TcpStream, String> {
    let text = std::fs::read_to_string(port_file(data)).map_err(|_| NOT_RUNNING.to_string())?;
    let port = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("port").and_then(Value::as_u64)).filter(|p| *p > 0 && *p <= 65535).ok_or_else(|| NOT_RUNNING.to_string())? as u16;
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(3)).map_err(|_| NOT_RUNNING.to_string())?;
    let mut hello = json!({ "climbos_token": token }).to_string();
    hello.push('\n');
    stream.write_all(hello.as_bytes()).map_err(|_| NOT_RUNNING.to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let mut reader = BufReader::new(stream.try_clone().map_err(|_| NOT_RUNNING.to_string())?);
    let answer = read_line(&mut reader).and_then(|l| serde_json::from_str::<Value>(&l).ok()).ok_or_else(|| NOT_RUNNING.to_string())?;
    match answer.get("climbos").and_then(Value::as_str) {
        Some("ready") => {
            let _ = stream.set_read_timeout(None);
            Ok(stream)
        }
        _ => Err(answer.get("message").and_then(Value::as_str).unwrap_or(NOT_RUNNING).to_string()),
    }
}

fn write_out(out: &Mutex<std::io::Stdout>, line: &str) {
    let mut o = out.lock().unwrap_or_else(|e| e.into_inner());
    let _ = o.write_all(line.as_bytes());
    let _ = o.write_all(b"\n");
    let _ = o.flush();
}

/// The bridge's main loop; returns the process exit code.
pub fn main() -> i32 {
    let token = std::env::var("CLIMBOS_MCP_TOKEN").unwrap_or_default();
    let data = data_dir();
    let out = Arc::new(Mutex::new(std::io::stdout()));
    // The socket to the app, while connected (the reader thread clears it when the app goes away).
    let link: Arc<Mutex<Option<TcpStream>>> = Arc::new(Mutex::new(None));
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    while let Some(line) = read_line(&mut input) {
        if line.trim().is_empty() {
            continue;
        }
        let mut guard = link.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            let attempt = match (&data, token.trim()) {
                (_, "") => Err(NO_TOKEN.to_string()),
                (None, _) => Err(NOT_RUNNING.to_string()),
                (Some(d), t) => connect(d, t),
            };
            match attempt {
                Ok(stream) => {
                    if let Ok(read_half) = stream.try_clone() {
                        let (out, link) = (out.clone(), link.clone());
                        std::thread::spawn(move || {
                            let mut reader = BufReader::new(read_half);
                            while let Some(l) = read_line(&mut reader) {
                                write_out(&out, &l);
                            }
                            *link.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        });
                        *guard = Some(stream);
                    }
                }
                Err(why) => {
                    eprintln!("[climbos mcp] {why}");
                    if let Some(r) = offline_reply(&line, &why) {
                        write_out(&out, &r.to_string());
                    }
                    continue;
                }
            }
        }
        let sent = guard.as_mut().map(|s| s.write_all(format!("{line}\n").as_bytes()).and_then(|_| s.flush()).is_ok()).unwrap_or(false);
        if !sent {
            *guard = None;
            if let Some(r) = offline_reply(&line, NOT_RUNNING) {
                write_out(&out, &r.to_string());
            }
        }
    }
    0
}

/// Whether this process was started as the bridge (`climbOS mcp`).
pub fn wanted(args: &[String]) -> bool {
    args.get(1).map(String::as_str) == Some("mcp")
}
