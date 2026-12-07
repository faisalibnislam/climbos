//! Importing a file on this computer or a live database (rpc.ts): the file and folder choosers, the working space for
//! big imports, the preview (with the up-front space check), climbos_directory_import_local, People Data Labs' free
//! company dataset (check and import), and saved database connections (read only). Staff only (platform Owners and
//! Admins), as the SQL functions.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use climbos_directory::local::chunks::SourceError;
use climbos_directory::local::normalise_data::lists;
use climbos_directory::local::sources::preview_source;

use super::databases::{check_read_query, connection_label, list_tables, validate_connection, DbConnectionInfo};
use super::import_space::{import_space_check, sample_rows};
use super::rpc::{as_checker, js_num, require_admin, route, str_arg};
use super::sources::preview_database;
use super::types::{Caller, RpcError, RpcResult};
use super::LocalDirectory;
use crate::api::Router;

pub fn register(r: &mut Router) {
    route(r, "climbos_directory_pick_file", pick);
    route(r, "climbos_directory_working_space", working_space_view);
    route(r, "climbos_directory_set_working_space", set_working_space);
    route(r, "climbos_directory_preview", preview);
    route(r, "climbos_directory_import_local", import_local);
    route(r, "climbos_directory_pdl_check", pdl_check_rpc);
    route(r, "climbos_directory_pdl_import", pdl_import);
    route(r, "climbos_directory_db_connections", db_connections);
    route(r, "climbos_directory_db_connect", db_connect);
    route(r, "climbos_directory_db_forget", db_forget);
}

// ------------------------------------------------------------------------------------------------ choosers

/// What the system's chooser answers: the chosen path, None when cancelled, Err when there's no chooser here.
pub type Picker = Arc<dyn Fn() -> Result<Option<String>, ()> + Send + Sync>;

static PICK_FILE: Mutex<Option<Picker>> = Mutex::new(None);
static PICK_FOLDER: Mutex<Option<Picker>> = Mutex::new(None);

/// Tests: answer the file chooser (None goes back to the app's).
pub fn set_file_picker(p: Option<Picker>) {
    *PICK_FILE.lock().unwrap_or_else(|e| e.into_inner()) = p;
}

/// Tests: answer the folder chooser (None goes back to the app's).
pub fn set_folder_picker(p: Option<Picker>) {
    *PICK_FOLDER.lock().unwrap_or_else(|e| e.into_inner()) = p;
}

/// The system's Open panel through the dialog plugin (main.ts shellPickFile / shellPickFolder): the chosen path, None
/// when the person cancels, Err without the app (no window to show it on).
fn system_pick(folder: bool) -> Result<Option<String>, ()> {
    use tauri_plugin_dialog::DialogExt;
    let app = crate::api::ctx().and_then(|c| c.app.clone()).ok_or(())?;
    let dialog = app.dialog().file();
    let picked = if folder {
        dialog.set_title("Choose a folder for big imports' working files").blocking_pick_folder()
    } else {
        dialog
            .set_title("Choose contact data to import")
            .add_filter("Contact data", &["csv", "tsv", "txt", "sql", "gz", "db", "sqlite", "sqlite3", "xlsx", "json", "ndjson", "jsonl", "parquet"])
            .blocking_pick_file()
    };
    let path = picked.and_then(|p| p.into_path().ok()).map(|p| p.display().to_string());
    Ok(if folder { path.map(|p| p.trim_end_matches('/').to_string()).filter(|p| !p.is_empty()) } else { path.filter(|p| !p.is_empty()) })
}

fn pick_file() -> Result<Option<String>, ()> {
    let hook = PICK_FILE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match hook {
        Some(h) => h(),
        None => system_pick(false),
    }
}

fn pick_folder() -> Result<Option<String>, ()> {
    let hook = PICK_FOLDER.lock().unwrap_or_else(|e| e.into_inner()).clone();
    match hook {
        Some(h) => h(),
        None => system_pick(true),
    }
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// The file at a path the person gave: "~/" is their home folder; it must be a full path and be there.
fn expand(p: Option<&Value>) -> Result<String, RpcError> {
    let t = str_arg(p, 4096).ok_or_else(|| RpcError::new(400, "22023", "Choose a file."))?;
    let full = match t.strip_prefix("~/") {
        Some(rest) => home().join(rest).to_string_lossy().into_owned(),
        None => t,
    };
    if !full.starts_with('/') {
        return Err(RpcError::new(400, "22023", "Give the file's full path, starting with / or ~/."));
    }
    if !Path::new(&full).exists() {
        return Err(RpcError::new(400, "22023", "There's no file at that path."));
    }
    Ok(full)
}

fn pick(_d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&_d.pg, caller, false)?;
    let path = pick_file().map_err(|_| RpcError::new(400, "P0001", "Type or paste the file's path instead."))?;
    Ok(json!({ "path": path }))
}

// ------------------------------------------------------------------------------------------------ working space

/// climbos_directory_working_space: the folder, its free space, and the Mac's.
fn working_space_view(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    Ok(serde_json::to_value(d.working_space.view()).unwrap_or(Value::Null))
}

/// climbos_directory_set_working_space { pick: true } (the system's folder chooser) | { path } | { reset: true }.
fn set_working_space(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let ws = &d.working_space;
    let view = |r: Result<_, String>| r.map(|v| serde_json::to_value(v).unwrap_or(Value::Null)).map_err(|e| RpcError::new(400, "22023", e));
    if a.get("reset") == Some(&json!(true)) {
        return view(ws.set(None));
    }
    let mut path = a.get("path").and_then(Value::as_str).map(|p| {
        let t = climbos_directory::clean::js::trim(p);
        // "~/…" is the home folder.
        match t.strip_prefix('~').filter(|r| r.starts_with('/')) {
            Some(rest) => format!("{}{rest}", home().display()),
            None => t.to_string(),
        }
    });
    if a.get("pick") == Some(&json!(true)) {
        path = pick_folder().map_err(|_| RpcError::new(400, "P0001", "Type or paste the folder's path instead."))?;
        if path.is_none() {
            return view(Ok(ws.view()));
        }
    }
    let path = path.filter(|p| !p.is_empty()).ok_or_else(|| RpcError::new(400, "22023", "Choose a folder."))?;
    let trimmed = path.trim_end_matches('/');
    view(ws.set(Some(if trimmed.is_empty() { "/" } else { trimmed })))
}

// ------------------------------------------------------------------------------------------------ preview

/// rpc.ts readable(): the source's own message as 400 22023 (RPC errors pass through).
fn readable(e: SourceError) -> RpcError {
    RpcError::new(400, "22023", e.message)
}

/// A file's or a database's preview (columns, sample rows, tables).
fn preview_of(d: &LocalDirectory, a: &Value) -> Result<Value, RpcError> {
    if let Some(connection) = str_arg(a.get("connection_id"), 60) {
        let query = str_arg(a.get("query"), 10_000);
        if let Some(q) = &query {
            check_read_query(Some(q)).map_err(readable)?;
        }
        return preview_database(&d.connections, &connection, str_arg(a.get("table"), 300).as_deref(), query.as_deref()).map_err(readable);
    }
    let path = expand(a.get("path"))?;
    preview_source(Path::new(&path), str_arg(a.get("table"), 300).as_deref(), Some(&d.duck)).map_err(readable)
}

fn preview(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let mut pv = preview_of(d, a)?;
    // The up-front space check for the dialog's check step: the file's size and rows (sampled for text files; about
    // 300 bytes a row for a database) against the disks this import will use.
    let from_db = pv.get("connection_id").is_some_and(|c| !c.is_null() && c != "");
    let kind = pv.get("kind").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = pv.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
    let bytes = pv.get("bytes").and_then(Value::as_f64).unwrap_or(0.0);
    let text_file = !from_db && ["csv", "sql", "json"].contains(&kind.as_str()) && Path::new(&path).is_file();
    let rows = match pv.get("rows").and_then(Value::as_f64) {
        Some(r) => r,
        None if text_file => sample_rows(Path::new(&path), bytes),
        None => 0.0,
    };
    let bytes = if from_db { bytes.max(rows * 300.0) } else { bytes };
    let ws = d.working_space.view();
    let space = import_space_check(bytes, rows, &d.root, Some(&ws));
    if let Some(o) = pv.as_object_mut() {
        o.insert("space".into(), space.json());
    }
    Ok(pv)
}

// ------------------------------------------------------------------------------------------------ live databases

fn public_connection(c: &DbConnectionInfo) -> Value {
    let mut v = serde_json::to_value(c).unwrap_or(Value::Null);
    if let Some(o) = v.as_object_mut() {
        o.insert("label".into(), json!(format!("{} · {}", c.engine.label(), connection_label(c))));
    }
    v
}

fn db_connections(d: &Arc<LocalDirectory>, _a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    Ok(json!(d.connections.list().iter().map(public_connection).collect::<Vec<_>>()))
}

fn db_connect(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let conns = &d.connections;
    let r = (|| -> Result<Value, RpcError> {
        let input = validate_connection(a).map_err(readable)?;
        let password = a.get("password").and_then(Value::as_str).filter(|p| !p.is_empty()).map(|p| climbos_directory::clean::js::slice16(p, 1000).into_owned());
        let saved = input.id.as_deref().and_then(|id| conns.get(id));
        // A new connection, or new details, are tried before anything is saved; the password goes to the Keychain
        // only once it works.
        let pw = match (&password, &saved) {
            (Some(p), _) => p.clone(),
            (None, Some(s)) => conns.password(&s.id).map_err(readable)?,
            (None, None) => return Err(readable(SourceError::new("Enter the password."))),
        };
        let trial = DbConnectionInfo {
            id: saved.as_ref().map(|s| s.id.clone()).unwrap_or_else(|| "new".into()),
            engine: input.engine,
            host: input.host.clone(),
            port: input.port,
            database: input.database.clone(),
            user: input.user.clone(),
            ssl: input.ssl,
            created_at: String::new(),
        };
        let mut client = conns.open(&trial, Some(&pw)).map_err(readable)?;
        let tables = list_tables(client.as_mut());
        client.close();
        let tables = tables.map_err(readable)?;
        let mut save_input = a.clone();
        if let Some(o) = save_input.as_object_mut() {
            match &saved {
                Some(s) => o.insert("id".into(), json!(s.id)),
                None => o.remove("id"),
            };
        }
        let info = conns.save(&save_input, password.as_deref()).map_err(readable)?;
        as_checker(&d.pg, caller, |tx| {
            tx.audit(
                "admin.directory_db_connected",
                "directory_connection",
                Some(&info.id),
                &json!({ "engine": info.engine, "host": info.host, "port": info.port, "database": info.database, "user": info.user, "ssl": info.ssl }),
            )
        })?;
        Ok(json!({ "connection": public_connection(&info), "tables": tables.iter().map(|t| json!({ "name": t.label, "rows": t.rows.map(super::rpc::jnum) })).collect::<Vec<_>>() }))
    })();
    // rpc.ts readable(): RPC errors as they are, anything else as 400 with its message.
    r.map_err(|e| if e.status >= 500 { RpcError::new(400, "22023", e.message) } else { e })
}

fn db_forget(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    if let Some(id) = str_arg(a.get("connection_id"), 60) {
        if d.connections.get(&id).is_some() {
            d.connections.forget(&id).map_err(|e| RpcError::new(500, "XX000", e.message))?;
        }
    }
    Ok(json!({ "ok": true }))
}

// ------------------------------------------------------------------------------------------------ import_local

fn import_local(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let name = str_arg(a.get("name"), 120).ok_or_else(|| RpcError::new(400, "22023", "Give the dataset a name."))?;
    let from_db = str_arg(a.get("connection_id"), 60).is_some();
    let path = if from_db { String::new() } else { expand(a.get("path"))? };
    let empty = json!({});
    let mapping = match a.get("mapping") {
        None | Some(Value::Null) => &empty,
        Some(m) => m,
    };
    let fields = &lists().d.directory_fields;
    let target_ok = |t: &str| t == "extra" || t == "ignore" || fields.iter().any(|f| f == t);
    let key_ok = |k: &str| !k.is_empty() && k.len() <= 4 && k.chars().all(|c| c.is_ascii_digit());
    let valid = mapping.as_object().is_some_and(|m| m.iter().all(|(k, v)| key_ok(k) && v.as_str().is_some_and(target_ok)));
    if !valid {
        return Err(RpcError::new(400, "22023", "The column mapping is not valid."));
    }
    let targets: Vec<&str> = mapping.as_object().map(|m| m.values().filter_map(Value::as_str).collect()).unwrap_or_default();
    if !targets.iter().any(|t| *t == "email" || *t == "linkedin") {
        return Err(RpcError::new(400, "22023", "Map a column to Email or LinkedIn: people are matched by them."));
    }
    let used: Vec<&&str> = targets.iter().filter(|t| **t != "extra" && **t != "ignore").collect();
    let distinct: std::collections::HashSet<&&&str> = used.iter().collect();
    if distinct.len() != used.len() {
        return Err(RpcError::new(400, "22023", "Each field can be used for one column only."));
    }
    let pv = preview_of(d, a)?;
    let s = |k: &str| pv.get(k).and_then(Value::as_str).map(str::to_string);
    let kind = s("kind").unwrap_or_default();
    if ["sql", "sqlite", "pgdump", "xlsx"].contains(&kind.as_str()) && s("table").is_none() {
        return Err(RpcError::new(400, "22023", "Choose which table to import."));
    }
    let query = s("query");
    let db_table = pv.get("db_table").filter(|t| !t.is_null()).cloned();
    if from_db && query.is_none() && db_table.is_none() {
        return Err(RpcError::new(400, "22023", "Choose a table or write a query."));
    }
    let rows = pv.get("rows").filter(|r| !r.is_null()).cloned();
    let payload = if from_db {
        json!({
            "format": kind, "connection_id": pv.get("connection_id"), "db_table": if query.is_some() { Value::Null } else { db_table.clone().unwrap_or(Value::Null) },
            "query": query, "rows_estimate": rows, "table": if query.is_some() { Value::Null } else { pv.get("table").cloned().unwrap_or(Value::Null) },
        })
    } else {
        let table = s("table");
        let from_tables = || pv.get("tables").and_then(Value::as_array).and_then(|ts| ts.iter().find(|t| t.get("name").and_then(Value::as_str) == table.as_deref())).and_then(|t| t.get("rows")).filter(|r| !r.is_null()).cloned();
        json!({
            "local_path": path, "format": kind, "table": table, "encoding": pv.get("encoding").cloned().unwrap_or(Value::Null),
            "delimiter": pv.get("delimiter").cloned().unwrap_or(Value::Null),
            "fields": pv.get("fields").and_then(Value::as_array).map(|f| json!(f.iter().take(300).collect::<Vec<_>>())).unwrap_or(Value::Null),
            "rows_estimate": rows.clone().or_else(from_tables).unwrap_or(Value::Null),
        })
    };
    let filename = s("filename").unwrap_or_default();
    let what = if from_db {
        format!("{filename} · {}", if query.is_some() { "custom query".to_string() } else { s("table").unwrap_or_else(|| "null".into()) })
    } else {
        Path::new(&path).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()
    };
    let bytes = pv.get("bytes").cloned().unwrap_or(json!(0));
    let headers: Vec<String> = pv.get("headers").and_then(Value::as_array).map(|h| h.iter().take(300).map(|x| climbos_directory::clean::js::slice16(&super::rpc::js_str(Some(x)), 100).into_owned()).collect()).unwrap_or_default();
    let keep_blocked = a.get("keep_blocked") != Some(&json!(false));
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(false)?;
        let ds = tx.value(
            "insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
             values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, 'importing', $9) returning id",
            &[
                json!(name),
                json!(str_arg(a.get("source"), 2000)),
                json!(str_arg(a.get("licence"), 2000)),
                json!(climbos_directory::clean::js::slice16(&what, 200)),
                bytes.clone(),
                json!(json!(headers).to_string()),
                json!(mapping.to_string()),
                json!(keep_blocked),
                json!(me),
            ],
            "id",
        )?;
        let ds = super::rpc::js_str(Some(&ds));
        let progress = json!({ "bytes_total": if from_db { Value::Null } else { bytes.clone() }, "stage": "Waiting to start", "detail": if from_db { what.clone() } else { format!("{what} on this computer") } });
        let job = tx.value(
            "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
             values ('directory_import', $1, $2, $3::jsonb, $4::jsonb) returning id",
            &[json!(ds), json!(me), json!(payload.to_string()), json!(progress.to_string())],
            "id",
        )?;
        let job = super::rpc::js_str(Some(&job));
        tx.audit(
            "admin.directory_import_started",
            "directory_dataset",
            Some(&ds),
            &json!({ "job_id": job, "source": if from_db { "local_database" } else { "local_file" }, "filename": what, "format": kind, "bytes": bytes, "keep_blocked": keep_blocked }),
        )?;
        tx.dispatch(&job)?;
        Ok(json!({ "dataset_id": ds, "job_id": job }))
    })
}

// ------------------------------------------------------------------------------------------------ People Data Labs

pub const PDL_DATASET_URL: &str = "https://www.peopledatalabs.com/company-dataset";
pub const PDL_LICENCE: &str = "CC BY 4.0: People Data Labs Free Company Dataset (peopledatalabs.com). Credit People Data Labs wherever it is shown.";

const NEVER_FETCH_HOSTS: [&str; 11] = ["linkedin.com", "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "youtube.com", "youtu.be", "threads.net", "pinterest.com"];
const INTERNAL_SUFFIXES: [&str; 7] = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp"];

/// packages/leads http.ts assertPublicUrl(url, true): http or https on the standard ports, no credentials, no social
/// network, and a name that resolves only to public addresses.
pub fn assert_public_url(raw: &str) -> Result<url::Url, String> {
    let u = url::Url::parse(raw).map_err(|_| format!("Not a valid URL: {raw}"))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err(format!("Only http and https are allowed: {u}"));
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("URLs with credentials are not allowed".into());
    }
    if let Some(p) = u.port() {
        if p != 80 && p != 443 {
            return Err(format!("Non-standard port blocked: {p}"));
        }
    }
    let host = u.host_str().unwrap_or_default().trim_start_matches('[').trim_end_matches(']').to_string();
    let h = host.to_lowercase();
    let h = h.trim_end_matches('.');
    if NEVER_FETCH_HOSTS.iter().any(|s| h == *s || h.ends_with(&format!(".{s}"))) {
        return Err(format!("Social networks are never fetched: {host}"));
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if crate::net::is_private(ip) {
            return Err(format!("Private or internal address blocked: {host}"));
        }
        return Ok(u);
    }
    if h == "localhost" || h == "metadata" || h == "metadata.google.internal" || !h.contains('.') || INTERNAL_SUFFIXES.iter().any(|s| h.ends_with(s)) {
        return Err(format!("Internal hostname blocked: {host}"));
    }
    use std::net::ToSocketAddrs;
    let addrs: Vec<std::net::SocketAddr> = (host.as_str(), 443).to_socket_addrs().map_err(|_| format!("Could not resolve {host}"))?.collect();
    if addrs.is_empty() || addrs.iter().any(|a| crate::net::is_private(a.ip())) {
        return Err(format!("{host} resolves to a private or internal address"));
    }
    Ok(u)
}

/// company-import.ts pdlCheck: the download link's size, file name and whether it can resume, before anything is
/// downloaded. Some storage links refuse HEAD: a one-byte range answers the same questions.
pub fn pdl_check(url: &str) -> Result<Value, String> {
    if !url.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
        return Err("Paste the https download link People Data Labs gave you.".into());
    }
    assert_public_url(url)?;
    if crate::linkedin_guard::refuses(url) {
        return Err(crate::linkedin_guard::REFUSED.into());
    }
    let client = reqwest::blocking::Client::builder().timeout(std::time::Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let fetch_failed = |_| "fetch failed".to_string();
    let mut res = client.head(url).send().map_err(fetch_failed)?;
    if !res.status().is_success() {
        res = client.get(url).header("Range", "bytes=0-0").send().map_err(fetch_failed)?;
    }
    let status = res.status().as_u16();
    if !res.status().is_success() && status != 206 {
        return Err(format!("The link answered {status}. Links from People Data Labs expire: get a new one from their form."));
    }
    let header = |k: &str| res.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let range = header("content-range").and_then(|r| r.rsplit_once('/').map(|(_, n)| n.to_string())).filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
    let length = range.or_else(|| if status == 200 { header("content-length") } else { None });
    let disposition = header("content-disposition").and_then(|d| {
        let re = regex::Regex::new(r#"(?i)filename\*?=(?:UTF-8'')?"?([^";]+)"?"#).ok()?;
        re.captures(&d).map(|c| c[1].to_string())
    });
    let raw_name = disposition.unwrap_or_else(|| res.url().path().to_string());
    let decoded = url::form_urlencoded::parse(format!("x={}", raw_name.replace('+', "%2B")).as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or(raw_name);
    let base = decoded.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string();
    let filename = climbos_directory::clean::js::slice16(&base, 200).into_owned();
    let filename = if filename.is_empty() { "pdl-company-dataset".to_string() } else { filename };
    let resumable = status == 206 || header("accept-ranges").is_some_and(|a| a.to_lowercase().contains("bytes"));
    let bytes = length.filter(|l| !l.is_empty() && l.chars().all(|c| c.is_ascii_digit())).and_then(|l| l.parse::<f64>().ok());
    Ok(json!({ "bytes": bytes.map(super::rpc::jnum), "filename": filename, "resumable": resumable }))
}

/// Tests: answer pdl_check without the network.
pub type PdlCheck = Arc<dyn Fn(&str) -> Result<Value, String> + Send + Sync>;
static PDL_CHECK: Mutex<Option<PdlCheck>> = Mutex::new(None);

pub fn set_pdl_check(f: Option<PdlCheck>) {
    *PDL_CHECK.lock().unwrap_or_else(|e| e.into_inner()) = f;
}

/// The pasted download link's size and name, before anything is downloaded.
fn pdl_check_rpc(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let url = str_arg(a.get("url"), 4000).ok_or_else(|| RpcError::new(400, "22023", "Paste the download link People Data Labs gave you."))?;
    let hook = PDL_CHECK.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let r = match hook {
        Some(f) => f(&url),
        None => pdl_check(&url),
    };
    match r {
        Ok(mut v) => {
            if let Some(o) = v.as_object_mut() {
                o.insert("licence".into(), json!(PDL_LICENCE));
            }
            Ok(v)
        }
        Err(m) => {
            let fetch_failed = m.to_lowercase().contains("fetch failed");
            Err(RpcError::new(400, "P0001", if fetch_failed { "That link couldn't be reached. Check it and try again.".to_string() } else { climbos_directory::clean::js::slice16(&m, 300).into_owned() }))
        }
    }
}

/// Downloads and imports the dataset in the background (a directory_company_import job).
fn pdl_import(d: &Arc<LocalDirectory>, a: &Value, caller: &Caller) -> RpcResult {
    require_admin(&d.pg, caller, false)?;
    let url = str_arg(a.get("url"), 4000).filter(|u| u.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")));
    let url = url.ok_or_else(|| RpcError::new(400, "22023", "Paste the https download link People Data Labs gave you."))?;
    let n = js_num(a.get("bytes"));
    let bytes = (n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 && n > 0.0).then_some(n as i64);
    let name = str_arg(a.get("name"), 120).unwrap_or_else(|| "People Data Labs companies".into());
    let parsed = url::Url::parse(&url).ok();
    as_checker(&d.pg, caller, |tx| {
        let me = tx.require_admin(false)?;
        if !tx.query("select 1 from public.directory_jobs where kind = 'directory_company_import' and status in ('queued', 'running')", &[])?.is_empty() {
            return Err(RpcError::new(409, "P0001", "A company dataset is already being imported. Wait for it to finish."));
        }
        // The name is only for the list.
        let from_path = parsed.as_ref().map(|u| u.path().trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string()).unwrap_or_default();
        let filename = if from_path.is_empty() { "pdl-company-dataset".to_string() } else { climbos_directory::clean::js::slice16(&from_path, 200).into_owned() };
        let ds = tx.value(
            "insert into public.directory_datasets (name, source, licence, filename, file_bytes, headers, mapping, keep_blocked, status, created_by)
             values ($1, $2, $3, $4, $5, '[]', '{}', true, 'importing', $6) returning id",
            &[json!(name), json!(format!("People Data Labs Free Company Dataset ({PDL_DATASET_URL})")), json!(PDL_LICENCE), json!(filename), json!(bytes.unwrap_or(0)), json!(me)],
            "id",
        )?;
        let ds = super::rpc::js_str(Some(&ds));
        let detail = match bytes {
            Some(b) => format!("{:.1} GB to download", b as f64 / 1e9),
            None => "Size not given by the server".into(),
        };
        let job = tx.value(
            "insert into public.directory_jobs (kind, dataset_id, requested_by, payload, progress)
             values ('directory_company_import', $1, $2, $3::jsonb, $4::jsonb) returning id",
            &[json!(ds), json!(me), json!(json!({ "url": url, "dataset_name": name, "bytes": bytes }).to_string()), json!(json!({ "stage": "Waiting to start", "detail": detail, "bytes_total": bytes }).to_string())],
            "id",
        )?;
        let job = super::rpc::js_str(Some(&job));
        // The audit row names the host only: the link may carry a temporary token.
        let host = parsed.as_ref().map(|u| match u.port() {
            Some(p) => format!("{}:{p}", u.host_str().unwrap_or_default()),
            None => u.host_str().unwrap_or_default().to_string(),
        });
        tx.audit("admin.directory_import_started", "directory_dataset", Some(&ds), &json!({ "job_id": job, "source": "people_data_labs", "host": host, "bytes": bytes }))?;
        tx.dispatch(&job)?;
        Ok(json!({ "dataset_id": ds, "job_id": job }))
    })
}
