//! pg_dump's custom (-Fc), directory (-Fd) and tar (-Ft) archives. climbOS doesn't bundle PostgreSQL's tools: when
//! pg_restore is on this Mac (the engine finds it, so CLIMBOS_PG_RESTORE in its environment counts) it converts the
//! archive to plain SQL as a stream, which the dump reader parses (never runs).

use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use regex::Regex;

use super::dump::{dump_chunks, sampled, tables_from};
use super::{permanent, Ctx, OpenArgs, Sink, SourceTable};

pub(crate) const NO_PG_RESTORE: &str = "This is a pg_dump archive (custom, directory or tar format). climbOS reads plain-format dumps directly; for this one it needs PostgreSQL's pg_restore, which isn't on this Mac. Install PostgreSQL's tools (for example `brew install libpq`), or export the dump again with `pg_dump --format=plain`.";

/// The archive format of a pg_dump file or folder, or None when it isn't one.
pub(crate) fn archive_kind(path: &Path) -> Option<&'static str> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.is_dir() {
        return path.join("toc.dat").exists().then_some("directory");
    }
    let mut b = [0u8; 512];
    let n = super::read_up_to(&mut std::fs::File::open(path).ok()?, &mut b).ok()?;
    if n >= 5 && &b[..5] == b"PGDMP" {
        return Some("custom");
    }
    // A tar archive whose first member is pg_dump's table of contents.
    if n == 512 && &b[..7] == b"toc.dat" && &b[257..262] == b"ustar" {
        return Some("tar");
    }
    None
}

/// "schema.name" (as the dump reader names tables) split back into its parts.
pub(crate) fn split_table(name: &str) -> (Option<String>, String) {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r#"^((?:[^."]|"[^"]*")+)\.((?:[^."]|"[^"]*")+)$"#).unwrap());
    let unq = |s: &str| {
        let s = s.strip_prefix('"').unwrap_or(s);
        s.strip_suffix('"').unwrap_or(s).to_string()
    };
    match re.captures(name) {
        Some(m) => (Some(unq(&m[1])), unq(&m[2])),
        None => (None, unq(name)),
    }
}

/// pg_restore's own error, said plainly.
pub(crate) fn restore_error(stderr: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?m)^pg_restore: (error: )?").unwrap());
    let cleaned = re.replace_all(stderr, "");
    let msg = cleaned.trim().split('\n').take(3).collect::<Vec<_>>().join(" ");
    if msg.to_lowercase().contains("unsupported version") {
        return permanent(format!(
            "This dump was made by a newer PostgreSQL than the pg_restore on this Mac ({msg}). Update PostgreSQL's tools, or export the dump again with `pg_dump --format=plain`."
        ));
    }
    permanent(format!("pg_restore couldn't read this dump: {}.", if msg.is_empty() { "it stopped without saying why" } else { &msg }))
}

/// pg_restore writing plain SQL to its output. `table` limits it to that table's rows; `schema_only` gives just the
/// CREATE TABLEs. Its error output is kept for the message when it fails.
struct Restore {
    child: Child,
    stderr: Arc<Mutex<String>>,
    killed: bool,
}

impl Restore {
    fn start(bin: &str, archive: &Path, table: Option<&str>, schema_only: bool) -> Result<Restore, String> {
        let mut cmd = Command::new(bin);
        cmd.args(["--no-owner", "--no-privileges", "-f", "-"]);
        if schema_only {
            cmd.arg("--schema-only");
        }
        if let Some(t) = table {
            let (schema, name) = split_table(t);
            cmd.args(["--data-only", "-t", &name]);
            if let Some(s) = schema {
                cmd.args(["-n", &s]);
            }
        }
        cmd.arg(archive).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| format!("pg_restore didn't start: {e}."))?;
        let stderr = Arc::new(Mutex::new(String::new()));
        if let Some(mut err) = child.stderr.take() {
            let keep = stderr.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = err.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut s = keep.lock().unwrap();
                    if s.len() < 4000 {
                        s.push_str(&String::from_utf8_lossy(&buf[..n]));
                    }
                }
            });
        }
        Ok(Restore { child, stderr, killed: false })
    }

    fn stdout(&mut self) -> std::process::ChildStdout {
        self.child.stdout.take().expect("pg_restore's output")
    }

    fn kill(&mut self) {
        self.killed = true;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// Waits for pg_restore; its error when it failed (not when it was stopped).
    fn done(&mut self) -> Result<(), String> {
        let status = self.child.wait().map_err(|e| format!("pg_restore stopped: {e}."))?;
        if status.success() || self.killed {
            return Ok(());
        }
        // Let the error output's reader finish.
        std::thread::sleep(std::time::Duration::from_millis(20));
        Err(restore_error(&self.stderr.lock().unwrap()))
    }
}

impl Drop for Restore {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            self.kill();
        }
    }
}

/// An archive's tables (from its schema) and sample rows of the chosen table (from its data).
pub(crate) fn archive_tables(bin: &str, archive: &Path, table: Option<&str>) -> Result<Vec<SourceTable>, String> {
    let mut schema = Restore::start(bin, archive, None, true)?;
    let mut tables = tables_from(schema.stdout(), |_| false)?;
    schema.done()?;
    let chosen = table.and_then(|t| tables.iter().position(|x| x.name == t)).or(if tables.is_empty() { None } else { Some(0) });
    if let Some(i) = chosen {
        let name = tables[i].name.clone();
        let mut data = Restore::start(bin, archive, Some(&name), false)?;
        let got = tables_from(data.stdout(), |r| sampled(r, &name) >= 5)?;
        data.kill();
        tables[i].sample = got.into_iter().find(|t| t.name == name).map(|t| t.sample).unwrap_or_default();
    }
    Ok(tables)
}

/// A table of a pg_dump archive as CSV chunks, converted to plain SQL by pg_restore as it's read.
pub(crate) fn chunks(a: &OpenArgs, ctx: &Ctx, sink: &mut Sink) -> Result<(), String> {
    let bin = a.pg_restore.as_deref().ok_or_else(|| permanent(NO_PG_RESTORE))?;
    let mut r = Restore::start(bin, &a.path, Some(&a.table), false)?;
    let out = r.stdout();
    let result = dump_chunks(out, a, ctx, sink, &mut || r.done());
    if result.is_err() {
        r.kill();
    }
    result
}
