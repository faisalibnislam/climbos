//! climbOS for Mac: the Tauri shell.
//!
//! It starts the engine (one Node process that owns the database, sync, jobs
//! and helper processes), passes messages between the UI and the engine over
//! the engine's stdin and stdout (no local port is opened), and stops the
//! engine's whole process group when the app quits (docs/Plan.md 10.4a).

use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, RunEvent};

mod updates;

struct Running {
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
struct Engine {
    running: Mutex<Option<Running>>,
}

/// Node to run the engine with: the app's own (the `node` sidecar beside the
/// app binary, Contents/MacOS/node, from scripts/prepare-node.mjs), then
/// `CLIMBOS_NODE`, then a Homebrew Node or the one on PATH (development).
fn node_path() -> PathBuf {
    let sidecar = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(if cfg!(windows) { "node.exe" } else { "node" })));
    if let Some(p) = sidecar.filter(|p| p.is_file()) {
        return p;
    }
    if let Ok(p) = std::env::var("CLIMBOS_NODE") {
        return p.into();
    }
    #[cfg(unix)]
    for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
        if Path::new(p).exists() {
            return p.into();
        }
    }
    "node".into()
}

/// The engine inside the app's resources; development runs without bundled
/// resources fall back to the source tree.
fn engine_script(app: &AppHandle) -> PathBuf {
    let bundled = app
        .path()
        .resource_dir()
        .map(|d| d.join("dist-engine/main.mjs"))
        .ok()
        .filter(|p| p.exists());
    bundled.unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist-engine/main.mjs"))
}

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    if guard.is_some() {
        return Ok(());
    }

    // CLIMBOS_DATA_DIR, when set, wins (release launch checks run on a scratch folder).
    let data_dir = match std::env::var_os("CLIMBOS_DATA_DIR") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => app
            .path()
            .app_data_dir()
            .map_err(|e| format!("No data folder: {e}"))?,
    };
    let mut cmd = Command::new(node_path());
    cmd.arg(engine_script(app))
        .env("CLIMBOS_VERSION", app.package_info().version.to_string())
        // macOS: ~/Library/Application Support/app.climbos.climbOS; Windows: %APPDATA%\app.climbos.climbOS.
        .env("CLIMBOS_DATA_DIR", data_dir)
        // Tells the engine it can ask this shell for native dialogs (pick_file below).
        .env("CLIMBOS_SHELL", "tauri")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    // Its own process group, so quitting can stop it and anything it started.
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start the climbOS engine: {e}"))?;
    let stdin = child.stdin.take().ok_or("The engine has no input")?;
    let stdout = child.stdout.take().ok_or("The engine has no output")?;
    let pid = child.id();

    let handle = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(l) => {
                    if l.contains("\"pick_file\"") {
                        if let Some(request) = pick_file_request(&l) {
                            pick_file(handle.clone(), request);
                            continue;
                        }
                    }
                    let _ = handle.emit("engine", l);
                }
                Err(_) => break,
            }
        }
        // Output closed: the engine has stopped (or is stopping).
        let state = handle.state::<Engine>();
        let mut guard = state.running.lock().unwrap();
        let code = match guard.as_mut() {
            Some(r) if r.child.id() == pid => {
                let code = r.child.wait().ok().and_then(|s| s.code());
                *guard = None;
                code
            }
            _ => None,
        };
        drop(guard);
        let _ = handle.emit("engine-exit", code);
    });

    *guard = Some(Running { child, stdin });
    Ok(())
}

#[cfg(unix)]
fn stop_group(pid: u32, force: bool) {
    // SAFETY: kill(2) with a negative pid signals a process group; errors
    // (the group is already gone) are ignored.
    unsafe {
        libc::kill(-(pid as i32), if force { libc::SIGKILL } else { libc::SIGTERM });
    }
}

/// Windows (later): taskkill /T stops the engine and every process it started.
#[cfg(windows)]
fn stop_group(pid: u32, force: bool) {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T"]);
    if force {
        cmd.arg("/F");
    }
    let _ = cmd.stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Asks the engine to stop (it saves its work and stops its helpers), then
/// makes sure its process group is gone.
fn stop_engine(app: &AppHandle) {
    let running = app.state::<Engine>().running.lock().unwrap().take();
    let Some(Running { mut child, mut stdin }) = running else {
        return;
    };
    let pid = child.id();
    let _ = writeln!(stdin, "{{\"id\":0,\"method\":\"shutdown\"}}");
    let _ = stdin.flush();
    drop(stdin);

    let wait_until = |child: &mut Child, limit: Duration| {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
        false
    };
    if !wait_until(&mut child, Duration::from_secs(4)) {
        stop_group(pid, false);
        if !wait_until(&mut child, Duration::from_secs(1)) {
            stop_group(pid, true);
            let _ = child.wait();
        }
    }
    // Anything left in the engine's group.
    stop_group(pid, true);
}

/// The engine asks for a native Open panel with `{"event":"pick_file","requestId":…,"title":…,"extensions":[…]}`.
fn pick_file_request(line: &str) -> Option<(String, String, Vec<String>)> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("event")?.as_str()? != "pick_file" {
        return None;
    }
    let id = v.get("requestId")?.as_str()?.to_string();
    let title = v.get("title").and_then(|t| t.as_str()).unwrap_or("Choose a file").to_string();
    let exts = v
        .get("extensions")
        .and_then(|e| e.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    Some((id, title, exts))
}

/// Shows the system's Open panel (macOS now, Windows later) and sends the chosen path back to the engine.
fn pick_file(app: AppHandle, (id, title, exts): (String, String, Vec<String>)) {
    use tauri_plugin_dialog::DialogExt;
    thread::spawn(move || {
        let mut dialog = app.dialog().file().set_title(&title);
        if !exts.is_empty() {
            let refs: Vec<&str> = exts.iter().map(String::as_str).collect();
            dialog = dialog.add_filter("Contact data", &refs);
        }
        let path = dialog.blocking_pick_file().and_then(|p| p.into_path().ok()).map(|p| p.display().to_string());
        let reply = serde_json::json!({ "id": 0, "method": "pick_file.result", "params": { "requestId": id, "path": path } });
        let state = app.state::<Engine>();
        let mut guard = state.running.lock().unwrap();
        if let Some(running) = guard.as_mut() {
            let _ = writeln!(running.stdin, "{reply}");
            let _ = running.stdin.flush();
        }
    });
}

#[tauri::command]
fn engine_send(app: AppHandle, line: String) -> Result<(), String> {
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    let running = guard.as_mut().ok_or("The engine isn't running")?;
    writeln!(running.stdin, "{line}").map_err(|e| e.to_string())?;
    running.stdin.flush().map_err(|e| e.to_string())
}

#[tauri::command]
fn engine_restart(app: AppHandle) -> Result<(), String> {
    stop_engine(&app);
    start_engine(&app)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![engine_send, engine_restart])
        .setup(|app| {
            if let Err(e) = updates::install(app.handle()) {
                eprintln!("Updates: {e}");
            }
            if let Err(e) = start_engine(app.handle()) {
                eprintln!("{e}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("climbOS couldn't start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_engine(app);
            }
        });
}
