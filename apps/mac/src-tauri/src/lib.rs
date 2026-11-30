//! climbOS for Mac: the Tauri shell.
//!
//! It starts the engine (one Node process that owns the database, sync, jobs
//! and helper processes), passes messages between the UI and the engine over
//! the engine's stdin and stdout (no local port is opened), and stops the
//! engine's whole process group when the app quits (docs/Plan.md 10.4a).

use std::io::{BufRead, BufReader, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, RunEvent};

struct Running {
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
struct Engine {
    running: Mutex<Option<Running>>,
}

/// Node to run the engine with. Release builds will ship their own (to do);
/// until then a Homebrew Node is used, or `CLIMBOS_NODE` if set.
fn node_path() -> PathBuf {
    if let Ok(p) = std::env::var("CLIMBOS_NODE") {
        return p.into();
    }
    for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
        if Path::new(p).exists() {
            return p.into();
        }
    }
    "node".into()
}

fn engine_script(app: &AppHandle) -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist-engine/main.mjs")
    } else {
        app.path()
            .resource_dir()
            .expect("the app's resource folder")
            .join("dist-engine/main.mjs")
    }
}

fn start_engine(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Engine>();
    let mut guard = state.running.lock().unwrap();
    if guard.is_some() {
        return Ok(());
    }

    let mut cmd = Command::new(node_path());
    cmd.arg(engine_script(app))
        .env("CLIMBOS_VERSION", app.package_info().version.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        // Its own process group, so quitting can stop it and anything it started.
        .process_group(0);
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

fn signal_group(pid: u32, signal: i32) {
    // SAFETY: kill(2) with a negative pid signals a process group; errors
    // (the group is already gone) are ignored.
    unsafe {
        libc::kill(-(pid as i32), signal);
    }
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
        signal_group(pid, libc::SIGTERM);
        if !wait_until(&mut child, Duration::from_secs(1)) {
            signal_group(pid, libc::SIGKILL);
            let _ = child.wait();
        }
    }
    // Anything left in the engine's group.
    signal_group(pid, libc::SIGKILL);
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
        .manage(Engine::default())
        .invoke_handler(tauri::generate_handler![engine_send, engine_restart])
        .setup(|app| {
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
