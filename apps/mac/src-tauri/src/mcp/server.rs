//! The app's side: a loopback-only socket the `climbOS mcp` bridge connects to. Messages are newline-delimited
//! JSON-RPC (the MCP stdio framing). The first line must be `{"climbos_token": "cmcp_…"}`; the answer is
//! `{"climbos": "ready"}` or `{"climbos": "refused", "message": …}` and the socket closes. A browser can reach a
//! loopback port, but it can't send that first line with a live token, so it is closed at once.
//!
//! The port is written to `<data>/mcp-port` (`{"port": N, "pid": P}`, readable only by this user) for the bridge.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use super::protocol::{self, Session};
use super::{tokens, Conn, Engine, REVOKED_MESSAGE};

/// The longest message accepted (a tool call is a few kilobytes).
pub const MAX_LINE: usize = 1 << 20;
/// The hello line must arrive this soon.
const HELLO_WAIT: Duration = Duration::from_secs(10);
/// At most this many Claude connections at once.
const MAX_CONNECTIONS: usize = 16;

pub const PORT_FILE: &str = "mcp-port";

static OPEN: AtomicUsize = AtomicUsize::new(0);

/// A listener on 127.0.0.1 only, on a port the system picks.
pub fn bind() -> std::io::Result<TcpListener> {
    TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
}

pub fn port_file(data: &Path) -> PathBuf {
    data.join(PORT_FILE)
}

fn write_port_file(data: &Path, port: u16) -> std::io::Result<()> {
    let file = port_file(data);
    let tmp = data.join(format!("{PORT_FILE}.tmp"));
    std::fs::write(&tmp, json!({ "port": port, "pid": std::process::id() }).to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(tmp, file)
}

/// The data folder, recorded at start (the port file goes there).
static DATA: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Starts Connect Claude for the app (lib.rs, once the database is ready): listens only when this Mac has a live
/// connection, so a Mac that never connected Claude opens no port. Making the first connection calls `listen`.
/// Errors are logged; climbOS works without it.
pub fn start(data: PathBuf) {
    let _ = DATA.set(data);
    let Some(engine) = Engine::app() else {
        eprintln!("[mcp] not started: the API isn't installed");
        return;
    };
    crate::rt::spawn(async move {
        match tokens::any_live(&engine.ctx).await {
            Ok(true) => listen(),
            Ok(false) => {}
            Err(e) => eprintln!("[mcp] couldn't read the connections: {e:?}"),
        }
    });
}

/// Listens on 127.0.0.1 (once; after `start` has recorded the data folder).
pub fn listen() {
    static STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let Some(data) = DATA.get().cloned() else { return };
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(engine) = Engine::app() else {
        STARTED.store(false, Ordering::SeqCst);
        eprintln!("[mcp] not started: the API isn't installed");
        return;
    };
    let listener = match bind() {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[mcp] couldn't listen on 127.0.0.1: {e}");
            return;
        }
    };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    if let Err(e) = write_port_file(&data, port) {
        eprintln!("[mcp] couldn't write {}: {e}", port_file(&data).display());
    }
    eprintln!("[mcp] Connect Claude listening on 127.0.0.1:{port}");
    std::thread::Builder::new().name("mcp-accept".into()).spawn(move || serve(listener, engine)).ok();
}

/// Accepts connections until the listener closes.
pub fn serve(listener: TcpListener, engine: Engine) {
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        // Loopback only, whatever the listener says.
        if !stream.peer_addr().is_ok_and(|a| a.ip().is_loopback()) {
            continue;
        }
        if OPEN.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
            continue;
        }
        let engine = engine.clone();
        OPEN.fetch_add(1, Ordering::SeqCst);
        let spawned = std::thread::Builder::new().name("mcp-conn".into()).spawn(move || {
            connection(stream, engine);
            OPEN.fetch_sub(1, Ordering::SeqCst);
        });
        if spawned.is_err() {
            OPEN.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

/// One line, at most MAX_LINE bytes; None at the end of the stream or past the limit.
pub fn read_line(reader: &mut impl BufRead) -> Option<String> {
    let mut buf = Vec::new();
    let n = reader.by_ref().take(MAX_LINE as u64 + 1).read_until(b'\n', &mut buf).ok()?;
    if n == 0 || (buf.len() > MAX_LINE && buf.last() != Some(&b'\n')) {
        return None;
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    String::from_utf8(buf).ok()
}

fn send(stream: &mut TcpStream, v: &Value) -> bool {
    let mut line = v.to_string();
    line.push('\n');
    stream.write_all(line.as_bytes()).and_then(|_| stream.flush()).is_ok()
}

fn connection(stream: TcpStream, engine: Engine) {
    let _ = stream.set_read_timeout(Some(HELLO_WAIT));
    let Ok(mut out) = stream.try_clone() else { return };
    let mut reader = BufReader::new(stream);
    let token = read_line(&mut reader).and_then(|l| serde_json::from_str::<Value>(&l).ok()).and_then(|v| v.get("climbos_token").and_then(Value::as_str).map(str::to_string));
    let Some(token) = token else { return };
    let conn = tauri::async_runtime::block_on(async {
        match tokens::find(&engine.ctx, &token).await {
            Ok(Some(t)) => Conn::open(engine, t).await.ok(),
            _ => None,
        }
    });
    let Some(conn) = conn else {
        send(&mut out, &json!({ "climbos": "refused", "message": REVOKED_MESSAGE }));
        return;
    };
    if !send(&mut out, &json!({ "climbos": "ready", "version": protocol::version() })) {
        return;
    }
    let _ = reader.get_ref().set_read_timeout(None);
    let mut session = Session::default();
    while let Some(line) = read_line(&mut reader) {
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => tauri::async_runtime::block_on(protocol::handle(&mut session, msg, &conn)),
            Err(_) => Some(protocol::parse_error()),
        };
        if let Some(r) = reply {
            if !send(&mut out, &r) {
                break;
            }
        }
    }
}
