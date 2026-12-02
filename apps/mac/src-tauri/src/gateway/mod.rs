//! The local Supabase stand-in in Rust (docs/native-rust-plan.md section 3, Phase 3a): `/rest/v1` (a PostgREST
//! subset), `/auth/v1` and `/storage/v1`, answered for the interface's supabase-js calls over climbos:// and the
//! shell's `data_request`, as gateway.ts did in the background window. Same paths, same JSON byte for byte, same
//! headers (content-range, content-type) and the same PostgREST and GoTrue error shapes.
//!
//! Each request runs in its own transaction as the caller's role with their JWT claims ([`crate::db::as_role`]), so
//! row-level security applies exactly as before. The caller is the person signed in on this Mac (the window tells the
//! shell through its `user` event), or the service role for the main window's service calls, as data-api.ts decided.
//!
//! Switch: on by default; `CLIMBOS_GATEWAY=window` sends these paths to the background window again. The window's
//! own gateway stays for its tasks (Phase 3b) and as that fallback. Until the window says its runtime is ready (keys
//! written, the person known) requests still go to the window.
//!
//! Modules: json.rs (JavaScript's JSON), parse.rs (PostgREST's query language), rest.rs (SQL and handlers),
//! schema.rs (the schema cache), auth.rs (sessions and tokens), storage.rs (objects and signed links).

pub mod auth;
pub mod json;
pub mod parse;
pub mod rest;
pub mod schema;
pub mod storage;

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use crate::db::{Role, Service};
use json::Js;
use parse::Query;
use rest::{RestRequest, RestResponse, JSON_TYPE};
use schema::SchemaCache;
use storage::{ObjectStore, StoreError};

pub const PUBLISHABLE_KEY: &str = "sb_publishable_climbos_local";
pub const ISSUER: &str = "climbos-local";
/// The base the window's gateway saw every request under (client.ts LOCAL_SUPABASE_URL).
const BASE: &str = "http://supabase.climbos.internal";

// ---------------------------------------------------------------- errors

/// A PostgREST error: status, code, message, details, hint (rest.ts RestError).
#[derive(Debug, Clone)]
pub struct RestError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Option<String>,
    pub hint: Option<String>,
}

impl RestError {
    pub fn new(status: u16, code: &str, message: impl Into<String>) -> RestError {
        RestError { status, code: code.into(), message: message.into(), details: None, hint: None }
    }

    pub fn details(mut self, d: impl Into<String>) -> RestError {
        self.details = Some(d.into());
        self
    }

    pub fn body(&self) -> Js {
        let opt = |s: &Option<String>| s.clone().map(Js::Str).unwrap_or(Js::Null);
        Js::obj().with("code", Js::str(self.code.clone())).with("message", Js::str(self.message.clone())).with("details", opt(&self.details)).with("hint", opt(&self.hint))
    }
}

/// A Postgres error as PostgREST answers it (rest.ts pgError). A permission error is 403 here; [`handle_rest`] makes
/// it 401 for the anon role.
impl From<tokio_postgres::Error> for RestError {
    fn from(e: tokio_postgres::Error) -> RestError {
        let Some(d) = e.as_db_error() else { return RestError::new(400, "XX000", e.to_string()) };
        let code = d.code().code().to_string();
        let status = if code == "42501" {
            403
        } else if code == "23505" || code == "23503" {
            409
        } else if code == "42P01" || code == "42883" {
            404
        } else if code == "P0001" || code.starts_with("22") || code.starts_with("23") || code == "42703" {
            400
        } else if code.len() == 5 && code.starts_with("PT") && code[2..].bytes().all(|b| b.is_ascii_digit()) {
            code[2..].parse().unwrap_or(400)
        } else if code == "57014" {
            500
        } else {
            400
        };
        RestError { status, code, message: d.message().to_string(), details: d.detail().map(str::to_string), hint: d.hint().map(str::to_string) }
    }
}

impl From<crate::db::DbError> for RestError {
    fn from(e: crate::db::DbError) -> RestError {
        let more = e.more.as_deref();
        RestError { status: 400, code: e.code.clone().unwrap_or_else(|| "XX000".into()), message: e.message.clone(), details: more.and_then(|m| m.detail.clone()), hint: more.and_then(|m| m.hint.clone()) }
    }
}

// ---------------------------------------------------------------- requests and answers

/// Who a request is from: a role and the JWT claims SQL sees.
#[derive(Debug, Clone)]
pub struct Caller {
    pub role: Role,
    pub claims: Js,
}

impl Caller {
    pub fn anon() -> Caller {
        Caller { role: Role::Anon, claims: Js::obj().with("role", Js::str("anon")) }
    }

    pub fn service() -> Caller {
        Caller { role: Role::ServiceRole, claims: Js::obj().with("role", Js::str("service_role")) }
    }

    /// The person signed in on this Mac (runtime.ts personCaller).
    pub fn person(p: &Person) -> Caller {
        Caller {
            role: Role::Authenticated,
            claims: Js::obj().with("sub", Js::str(p.id.clone())).with("email", Js::str(p.email.clone())).with("role", Js::str("authenticated")).with("aud", Js::str("authenticated")),
        }
    }

    fn sub(&self) -> Option<&str> {
        self.claims.get("sub").and_then(Js::as_str).filter(|s| !s.is_empty())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Person {
    pub id: String,
    pub email: String,
}

pub struct GwRequest {
    pub method: String,
    /// Path and query, e.g. `/rest/v1/contacts?select=id`.
    pub url: String,
    /// Lowercase names.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl GwRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

#[derive(Debug)]
pub struct GwResponse {
    pub status: u16,
    /// Lowercase names in name order (how the window passed a Response's headers on).
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl GwResponse {
    fn new(status: u16, mut headers: Vec<(String, String)>, body: Vec<u8>) -> GwResponse {
        for h in &mut headers {
            h.0 = h.0.to_ascii_lowercase();
        }
        headers.sort_by(|a, b| a.0.cmp(&b.0));
        headers.dedup_by(|a, b| a.0 == b.0);
        GwResponse { status, headers, body }
    }

    /// gateway.ts jsonResponse: the body as JSON (none for 204 and 304), JSON's content type unless `headers` says.
    fn json(status: u16, body: Option<&Js>, headers: Vec<(String, String)>) -> GwResponse {
        let mut h = vec![("content-type".to_string(), JSON_TYPE.to_string())];
        for (k, v) in headers {
            match h.iter_mut().find(|(x, _)| x.eq_ignore_ascii_case(&k)) {
                Some(e) => e.1 = v,
                None => h.push((k, v)),
            }
        }
        let text = if status == 204 || status == 304 { Vec::new() } else { body.map(|b| b.stringify().into_bytes()).unwrap_or_default() };
        GwResponse::new(status, h, text)
    }

    fn message(status: u16, msg: &str) -> GwResponse {
        GwResponse::json(status, Some(&Js::obj().with("message", Js::str(msg))), Vec::new())
    }

    /// [u32 LE meta length][{status, headers} JSON][body], data-api.ts's packReply.
    pub fn pack(&self) -> Vec<u8> {
        let mut headers = Js::obj();
        for (k, v) in &self.headers {
            headers.set(k.clone(), Js::str(v.clone()));
        }
        let meta = Js::obj().with("status", Js::Num(self.status as f64)).with("headers", headers).stringify();
        let mut out = Vec::with_capacity(4 + meta.len() + self.body.len());
        out.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        out.extend_from_slice(meta.as_bytes());
        out.extend_from_slice(&self.body);
        out
    }
}

// ---------------------------------------------------------------- RPCs answered outside the database

pub type RpcFuture = Pin<Box<dyn Future<Output = Result<Option<Js>, RestError>> + Send>>;
/// An RPC answered in Rust instead of the database function of the same name (rest.ts RpcOverride): it gets the
/// call's arguments and the caller and returns the JSON body (None for 204). Handlers check access themselves.
pub type RpcOverride = Arc<dyn Fn(Js, Caller) -> RpcFuture + Send + Sync>;

static OVERRIDES: OnceLock<RwLock<HashMap<String, RpcOverride>>> = OnceLock::new();

fn overrides() -> &'static RwLock<HashMap<String, RpcOverride>> {
    OVERRIDES.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Registers an RPC answered in Rust (for the slices porting the engine's RPC overrides).
pub fn register_rpc(name: &str, f: RpcOverride) {
    overrides().write().unwrap_or_else(|e| e.into_inner()).insert(name.to_string(), f);
}

// ---------------------------------------------------------------- the gateway

pub struct Options {
    /// The data folder: `local-keys.json`, `auth-key.json`, `storage/`.
    pub data: PathBuf,
    /// Only the signed-in person's sessions work (the Mac app). Off: every valid token works (tests).
    pub restrict_sessions: bool,
}

pub struct Gateway {
    db: Arc<Service>,
    secret_key: String,
    auth: auth::Auth,
    store: ObjectStore,
    schema: RwLock<(Arc<SchemaCache>, Instant)>,
    restrict_sessions: bool,
    person: RwLock<Option<Person>>,
}

/// The keys the window keeps in `local-keys.json` (runtime.ts LocalKeys).
fn load_keys(file: &Path) -> Result<(String, String), String> {
    let read = || -> Option<(String, String)> {
        let v = json::parse(&std::fs::read_to_string(file).ok()?).ok()?;
        Some((v.get("secretKey")?.as_str()?.to_string(), v.get("storageSecret")?.as_str()?.to_string()))
    };
    if let Some(k) = read() {
        return Ok(k);
    }
    if file.exists() {
        return Err("local-keys.json has no secret key yet.".into());
    }
    let b64 = |n| base64::Engine::encode(&base64::engine::general_purpose::STANDARD, auth::random_bytes(n));
    let fresh = Js::obj()
        .with("secretKey", Js::Str(format!("sb_secret_{}", auth::b64url(&auth::random_bytes(24)))))
        .with("storageSecret", Js::Str(auth::b64url(&auth::random_bytes(32))))
        .with("connectionsKey", Js::Str(b64(32)))
        .with("unsubscribeSecret", Js::Str(auth::b64url(&auth::random_bytes(32))));
    let _ = write_new(file, &fresh.stringify());
    read().ok_or_else(|| "Couldn't read local-keys.json.".into())
}

/// Writes a file that mustn't exist yet (owner-only), so two first runs can't overwrite each other's keys.
pub fn write_new(file: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut f = opts.open(file)?;
    f.write_all(text.as_bytes())?;
    f.sync_all()
}

/// A schema cache older than this may be read again when a request names a table or function it doesn't know.
const SCHEMA_RELOAD_AFTER: Duration = Duration::from_secs(2);

/// Percent-decoding as decodeURIComponent does it (None where it would throw "URI malformed").
fn decode_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok().filter(|_| hex.bytes().all(|c| c.is_ascii_hexdigit()))?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A part of a path after `prefix` (JavaScript's slice by length: empty when the path is shorter).
fn after(path: &str, len: usize) -> &str {
    path.get(len..).unwrap_or("")
}

/// The file part of a multipart/form-data body (how supabase-js sends a File or Blob from a browser): its bytes and type.
fn multipart_file(content_type: &str, body: &[u8]) -> Option<(Vec<u8>, String)> {
    let boundary = content_type.split(';').map(str::trim).find_map(|p| p.strip_prefix("boundary="))?.trim_matches('"');
    let delim = format!("--{boundary}");
    let find = |hay: &[u8], needle: &[u8], from: usize| hay.get(from..)?.windows(needle.len()).position(|w| w == needle).map(|p| p + from);
    let mut at = find(body, delim.as_bytes(), 0)? + delim.len();
    loop {
        if body.get(at..at + 2) == Some(b"--") {
            return None;
        }
        at += 2; // \r\n after the delimiter
        let head_end = find(body, b"\r\n\r\n", at)?;
        let head = String::from_utf8_lossy(&body[at..head_end]).to_string();
        let start = head_end + 4;
        let next = find(body, format!("\r\n{delim}").as_bytes(), start)?;
        let disposition = head.lines().find(|l| l.to_ascii_lowercase().starts_with("content-disposition:")).unwrap_or("");
        if disposition.contains("filename=") {
            let ty = head.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("content-type")).map(|(_, v)| v.trim().to_string())).unwrap_or_default();
            return Some((body[start..next].to_vec(), if ty.is_empty() { "application/octet-stream".into() } else { ty }));
        }
        at = next + 2 + delim.len();
    }
}

/// JavaScript's Array.prototype.slice bounds for one argument.
fn slice_bound(v: f64, len: usize) -> usize {
    let v = if v.is_nan() { 0.0 } else { v.trunc() };
    if v < 0.0 {
        (len as f64 + v).max(0.0) as usize
    } else {
        v.min(len as f64) as usize
    }
}

fn read_json(body: &[u8]) -> Result<Option<Js>, RestError> {
    let text = String::from_utf8_lossy(body);
    if text.is_empty() {
        return Ok(None);
    }
    json::parse(&text).map(Some).map_err(|_| RestError::new(400, "PGRST102", "Couldn't read the JSON body"))
}

/// The request's claims for SQL (`auth.uid()` reads the first), as [`crate::db::as_role`] sets them.
const CLAIMS_SQL: &str = "select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)";

/// A pooled connection with a transaction open on it: committed by [`Tx::commit`], rolled back by
/// [`Tx::rollback`], and closed (never handed back mid-transaction) if dropped before either.
struct Tx {
    client: Option<deadpool_postgres::Object>,
}

impl Tx {
    /// `begin`, then what [`crate::db::as_role`] does (`set local role` and the request's claims: `request.jwt.claim.sub`
    /// and `request.jwt.claims` with `role` set), sent together so they cost one round trip instead of four.
    async fn begin(db: &Service, caller: &Caller) -> Result<Tx, RestError> {
        let client = db.client().await?;
        let tx = Tx { client: Some(client) };
        let sub = caller.sub().unwrap_or("").to_string();
        let claims = caller.claims.clone().with("role", Js::str(caller.role.name())).stringify();
        let setup = format!("begin; set local role {}", caller.role.name());
        let params = [Some(sub), Some(claims)];
        let (a, b) = futures_util::future::join(tx.c().batch_execute(&setup), rest::query_text(tx.c(), CLAIMS_SQL, &params)).await;
        a?;
        b?;
        Ok(tx)
    }

    fn c(&self) -> &tokio_postgres::Client {
        self.client.as_ref().expect("an open transaction")
    }

    async fn end(mut self, sql: &str) -> Result<(), RestError> {
        let client = self.client.take().expect("an open transaction");
        match client.batch_execute(sql).await {
            Ok(()) => Ok(()),
            Err(e) => {
                drop(deadpool_postgres::Object::take(client));
                Err(e.into())
            }
        }
    }
}

impl Drop for Tx {
    fn drop(&mut self) {
        if let Some(c) = self.client.take() {
            drop(deadpool_postgres::Object::take(c));
        }
    }
}

impl Gateway {
    pub async fn open(db: Arc<Service>, opts: Options) -> Result<Gateway, String> {
        let (secret_key, storage_secret) = load_keys(&opts.data.join("local-keys.json"))?;
        let auth = auth::Auth::open(&opts.data.join("auth-key.json"), ISSUER)?;
        let client = db.client().await.map_err(|e| e.message)?;
        client.batch_execute(auth::REFRESH_TOKENS_SQL).await.map_err(|e| format!("Couldn't set up sessions: {e}"))?;
        let schema = schema::load(&client, "public").await.map_err(|e| format!("Couldn't read the database's tables: {e}"))?;
        drop(client);
        Ok(Gateway {
            db,
            secret_key,
            auth,
            store: ObjectStore::new(opts.data.join("storage"), &storage_secret),
            schema: RwLock::new((Arc::new(schema), Instant::now())),
            restrict_sessions: opts.restrict_sessions,
            person: RwLock::new(None),
        })
    }

    pub fn set_person(&self, p: Option<Person>) {
        *self.person.write().unwrap_or_else(|e| e.into_inner()) = p;
    }

    /// The person saved as signed in on this Mac (runtime.ts reads `local_user` at launch).
    pub async fn saved_person(&self) -> Option<Person> {
        let client = self.db.client().await.ok()?;
        let row = client.query_opt("select value from climbos_local.settings where key = 'local_user'", &[]).await.ok()??;
        let v: serde_json::Value = serde_json::from_str(&row.get::<_, String>(0)).ok()?;
        person_of(&v)
    }

    pub fn person(&self) -> Option<Person> {
        self.person.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn secret_key(&self) -> &str {
        &self.secret_key
    }

    pub fn auth(&self) -> &auth::Auth {
        &self.auth
    }

    fn schema(&self) -> Arc<SchemaCache> {
        self.schema.read().unwrap_or_else(|e| e.into_inner()).0.clone()
    }

    /// Reads the schema again (tables and functions created since).
    pub async fn reload_schema(&self) -> Result<(), RestError> {
        let client = self.db.client().await?;
        let s = schema::load(&client, "public").await?;
        *self.schema.write().unwrap_or_else(|e| e.into_inner()) = (Arc::new(s), Instant::now());
        Ok(())
    }

    fn session_allowed(&self, sub: &str) -> bool {
        !self.restrict_sessions || self.person().is_some_and(|p| p.id == sub)
    }

    /// Who a request is from, by its apikey and Authorization headers (gateway.ts who).
    pub fn who(&self, headers: &[(String, String)]) -> Caller {
        let get = |n: &str| headers.iter().find(|(k, _)| k == n).map(|(_, v)| v.as_str()).unwrap_or("");
        let apikey = get("apikey");
        let auth_header = get("authorization");
        let bearer = if auth_header.len() >= 6 && auth_header[..6].eq_ignore_ascii_case("bearer") && auth_header[6..].starts_with(char::is_whitespace) { auth_header[6..].trim_start() } else { auth_header };
        if !bearer.is_empty() && bearer != PUBLISHABLE_KEY && bearer != self.secret_key {
            if let Some(claims) = self.auth.verify(bearer) {
                if let Some(sub) = claims.get("sub").and_then(Js::as_str).filter(|s| !s.is_empty()) {
                    if self.session_allowed(sub) {
                        return Caller { role: Role::Authenticated, claims };
                    }
                }
            }
        }
        if apikey == self.secret_key || bearer == self.secret_key {
            return Caller::service();
        }
        Caller::anon()
    }

    /// Answers one request under /rest/v1, /auth/v1 or /storage/v1. `caller` skips the headers (callers the shell
    /// already trusts).
    pub async fn handle(&self, req: GwRequest, given: Option<Caller>) -> GwResponse {
        let Ok(url) = url::Url::parse(&format!("{BASE}{}", req.url)) else { return GwResponse::message(503, "Invalid URL") };
        let caller = given.unwrap_or_else(|| self.who(&req.headers));
        let path = url.path().to_string();
        let out = if path.starts_with("/rest/v1/") {
            Ok(self.rest(&req, &url, &caller).await)
        } else if path.starts_with("/auth/v1/") {
            self.auth_api(&req, &url, &caller).await
        } else if path.starts_with("/storage/v1/") {
            self.storage_api(&req, &url, &caller).await
        } else if path.starts_with("/realtime/v1/") {
            // Live updates aren't served locally yet; screens fall back to refreshing.
            Ok(GwResponse::message(404, "Realtime isn't available in the Mac app yet"))
        } else {
            Ok(GwResponse::message(404, &format!("Not part of the local Supabase: {path}")))
        };
        out.unwrap_or_else(|e| match e {
            Failure::Rest(e) => GwResponse::json(e.status, Some(&e.body()), Vec::new()),
            Failure::Other(m) => GwResponse::message(500, &m),
        })
    }

    async fn rest(&self, req: &GwRequest, url: &url::Url, caller: &Caller) -> GwResponse {
        let method = req.method.to_ascii_uppercase();
        let query = Query::parse(url.query().unwrap_or(""));
        let out = async {
            let path = decode_component(after(url.path(), "/rest/v1/".len())).ok_or_else(|| RestError::new(400, "XX000", "URI malformed"))?;
            let body = if method == "GET" || method == "HEAD" { None } else { read_json(&req.body)? };
            let r = RestRequest { method: &method, path: &path, query: &query, headers: &req.headers, body: body.as_ref() };
            self.handle_rest(&r, caller).await
        }
        .await;
        match out {
            Ok(out) if out.status == 204 || method == "HEAD" => GwResponse::new(out.status, out.headers, Vec::new()),
            Ok(out) => GwResponse::json(out.status, Some(&out.body), out.headers),
            Err(err) => {
                // Gaps in the local stand-in show up here (expected "no row" answers aside).
                if err.code != "PGRST116" {
                    let search = url.query().map(|q| format!("?{q}")).unwrap_or_default();
                    eprintln!("[local-supabase] {method} {}{search} -> {} {} {}", url.path(), err.status, err.code, err.message);
                }
                GwResponse::json(err.status, Some(&err.body()), Vec::new())
            }
        }
    }

    /// rest.ts handleRest: an RPC answered in Rust, else the request in a transaction as the caller. A request naming
    /// a table or function the schema cache doesn't know reads the schema again once and tries again.
    pub async fn handle_rest(&self, req: &RestRequest<'_>, caller: &Caller) -> Result<RestResponse, RestError> {
        let mut parts = req.path.split('/');
        if let (Some("rpc"), Some(name)) = (parts.next(), parts.next()) {
            let f = overrides().read().unwrap_or_else(|e| e.into_inner()).get(name).cloned();
            if let Some(f) = f {
                let body = f(rest::rpc_args(req, None, name), caller.clone()).await?;
                return match body {
                    None => Ok(RestResponse { status: 204, headers: Vec::new(), body: Js::Null }),
                    Some(Js::Arr(rows)) if rest::wants_object(req) => rest::finish(req, rows, None, 200),
                    Some(b) => Ok(RestResponse { status: 200, headers: vec![("content-type".into(), JSON_TYPE.into())], body: b }),
                };
            }
        }
        let mut out = self.in_tx(req, caller).await;
        if let Err(e) = &out {
            let stale = self.schema.read().unwrap_or_else(|e| e.into_inner()).1.elapsed() > SCHEMA_RELOAD_AFTER;
            if rest::schema_miss(e) && stale && self.reload_schema().await.is_ok() {
                out = self.in_tx(req, caller).await;
            }
        }
        out.map_err(|mut e| {
            if e.code == "42501" && caller.role == Role::Anon {
                e.status = 401;
            }
            e
        })
    }

    async fn in_tx(&self, req: &RestRequest<'_>, caller: &Caller) -> Result<RestResponse, RestError> {
        let schema = self.schema();
        let table = req.path.split('/').next().unwrap_or("");
        if (req.method == "GET" || req.method == "HEAD") && !table.is_empty() && table != "rpc" {
            return self.read(&schema, req, caller, table).await;
        }
        let tx = Tx::begin(&self.db, caller).await?;
        match rest::handle(tx.c(), &schema, req).await {
            Ok(r) => {
                tx.end("commit").await?;
                Ok(r)
            }
            Err(e) => {
                let _ = tx.end("rollback").await;
                Err(e)
            }
        }
    }

    /// A table read: nothing in it can need a rollback, so the transaction's start, the claims, the count, the rows
    /// and the commit go to Postgres together, in one round trip.
    async fn read(&self, schema: &SchemaCache, req: &RestRequest<'_>, caller: &Caller, table: &str) -> Result<RestResponse, RestError> {
        use futures_util::future::{join5, ready, Either};
        let plan = rest::plan_read(schema, req, table)?;
        let mut tx = Tx { client: Some(self.db.client().await?) };
        let c = tx.c();
        let sub = caller.sub().unwrap_or("").to_string();
        let claims = caller.claims.clone().with("role", Js::str(caller.role.name())).stringify();
        let claim_params = [Some(sub), Some(claims)];
        let setup = format!("begin; set local role {}", caller.role.name());
        fn opt<'a>(c: &'a tokio_postgres::Client, p: &'a Option<(String, Vec<Option<String>>)>) -> impl Future<Output = Result<Vec<tokio_postgres::Row>, tokio_postgres::Error>> + 'a {
            match p {
                Some((text, params)) => Either::Left(rest::query_text(c, text, params)),
                None => Either::Right(ready(Ok(Vec::new()))),
            }
        }
        let (a, b, n, r, end) = join5(c.batch_execute(&setup), rest::query_text(c, CLAIMS_SQL, &claim_params), opt(c, &plan.count), opt(c, &plan.rows), c.batch_execute("commit")).await;
        // The commit ends the transaction either way (Postgres rolls back one that failed).
        match end {
            Ok(()) => drop(tx.client.take()),
            Err(_) => drop(tx),
        }
        a?;
        b?;
        let n = n?;
        let rows = r?;
        let total = plan.count.as_ref().map(|_| rest::first_int(&n));
        rest::finish_read(req, total, plan.rows.as_ref().and_then(|_| rest::first_text(&rows)))
    }

    async fn auth_api(&self, req: &GwRequest, url: &url::Url, caller: &Caller) -> Result<GwResponse, Failure> {
        let method = req.method.to_ascii_uppercase();
        let sub = after(url.path(), "/auth/v1/".len());
        let json = |status, body: Js| GwResponse::json(status, Some(&body), Vec::new());
        let db = || async { self.db.client().await.map_err(|e| Failure::Other(e.message)) };
        if sub == ".well-known/jwks.json" {
            return Ok(json(200, self.auth.jwks()));
        }
        if sub == "settings" {
            return Ok(json(200, Js::obj().with("external", Js::obj()).with("disable_signup", Js::Bool(true)).with("mailer_autoconfirm", Js::Bool(true))));
        }
        if sub == "user" && method == "GET" {
            let user = match caller.sub() {
                Some(id) => auth::Auth::user_record(&**db().await?, id).await?,
                None => None,
            };
            return Ok(match user {
                Some(u) => json(200, u),
                None => json(401, Js::obj().with("code", Js::Num(401.0)).with("error_code", Js::str("bad_jwt")).with("msg", Js::str("Invalid or expired session"))),
            });
        }
        if sub == "token" && method == "POST" {
            let body = read_json(&req.body)?;
            let token = body.as_ref().and_then(|b| b.get("refresh_token")).filter(|t| t.truthy());
            if url.query_pairs().find(|(k, _)| k == "grant_type").map(|(_, v)| v.into_owned()).as_deref() == Some("refresh_token") {
                if let Some(t) = token {
                    if let Some(s) = self.auth.refresh(&**db().await?, &t.js_string()).await.map_err(Failure::Other)? {
                        return Ok(json(200, s));
                    }
                }
            }
            return Ok(json(400, Js::obj().with("code", Js::Num(400.0)).with("error_code", Js::str("refresh_token_not_found")).with("msg", Js::str("Invalid Refresh Token"))));
        }
        if sub == "logout" {
            if let Some(id) = caller.sub() {
                auth::Auth::sign_out(&**db().await?, id).await?;
            }
            return Ok(GwResponse::json(204, None, Vec::new()));
        }
        if sub == "authorize" {
            // Google sign-in isn't used locally: the window signs people in on launch.
            return Ok(GwResponse::new(302, vec![("location".into(), "/app".into())], Vec::new()));
        }
        if let Some(id) = sub.strip_prefix("admin/users/").filter(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')) {
            if method == "DELETE" {
                if caller.role != Role::ServiceRole {
                    return Ok(json(403, Js::obj().with("msg", Js::str("Not allowed"))));
                }
                db().await?.execute("delete from auth.users where id = $1::text::uuid", &[&id]).await?;
                return Ok(json(200, Js::obj()));
            }
        }
        Ok(json(404, Js::obj().with("code", Js::Num(404.0)).with("msg", Js::Str(format!("Not available in the Mac app: /auth/v1/{sub}")))))
    }

    fn send_file(file: Option<(Vec<u8>, String)>) -> GwResponse {
        match file {
            None => GwResponse::json(404, Some(&Js::obj().with("statusCode", Js::str("404")).with("error", Js::str("not_found")).with("message", Js::str("Object not found"))), Vec::new()),
            Some((data, ty)) => GwResponse::new(200, vec![("content-type".into(), ty), ("content-length".into(), data.len().to_string()), ("cache-control".into(), "private, max-age=60".into())], data),
        }
    }

    async fn storage_api(&self, req: &GwRequest, url: &url::Url, caller: &Caller) -> Result<GwResponse, Failure> {
        let method = req.method.to_ascii_uppercase();
        let rest = decode_component(after(url.path(), "/storage/v1/object/".len())).ok_or_else(|| Failure::Other("URI malformed".into()))?;
        match self.storage_inner(req, url, caller, &method, &rest).await {
            Ok(r) => Ok(r),
            Err(e) => {
                let (status, message) = match e {
                    StorageFailure::Store(StoreError::Msg { status, message }) => (status, Some(message)),
                    StorageFailure::Store(StoreError::Shell) => (400, None),
                    StorageFailure::Rest(e) => (e.status, Some(e.message)),
                };
                let mut body = Js::obj().with("statusCode", Js::Str(status.to_string())).with("error", Js::str("Error"));
                if let Some(m) = message {
                    body.set("message", Js::Str(m));
                }
                Ok(GwResponse::json(status, Some(&body), Vec::new()))
            }
        }
    }

    async fn storage_inner(&self, req: &GwRequest, url: &url::Url, caller: &Caller, method: &str, rest: &str) -> Result<GwResponse, StorageFailure> {
        let signed_in = caller.role != Role::Anon;
        let store = &self.store;
        let json = |status, body: Js| GwResponse::json(status, Some(&body), Vec::new());
        let msg = |status, m: &str| GwResponse::message(status, m);
        let token = || url.query_pairs().find(|(k, _)| k == "token").map(|(_, v)| v.into_owned()).unwrap_or_default();
        let split = |s: &str| -> (String, String) {
            match s.find('/') {
                Some(i) => (s[..i].to_string(), s[i + 1..].to_string()),
                None => (s.to_string(), String::new()),
            }
        };
        let bytes = || -> (Vec<u8>, String) {
            let ct = req.header("content-type").unwrap_or("");
            if ct.starts_with("multipart/form-data") {
                if let Some(f) = multipart_file(ct, &req.body) {
                    return f;
                }
            }
            (req.body.clone(), req.header("content-type").unwrap_or("application/octet-stream").to_string())
        };
        let num = |b: &Option<Js>, k: &str| b.as_ref().and_then(|b| b.get(k)).filter(|v| !v.is_null()).map(|v| v.as_f64().unwrap_or(f64::NAN));

        if let Some(bucket) = rest.strip_prefix("list/").filter(|_| method == "POST") {
            if !signed_in {
                return Ok(msg(401, "Sign in first"));
            }
            let body = read_json(&req.body)?;
            let prefix = body.as_ref().and_then(|b| b.get("prefix")).filter(|v| !v.is_null()).map(|v| v.js_string()).unwrap_or_default();
            let items = store.list(bucket, &prefix)?;
            let offset = num(&body, "offset").unwrap_or(0.0);
            let limit = num(&body, "limit").unwrap_or(100.0);
            let (a, b) = (slice_bound(offset, items.len()), slice_bound(offset + limit, items.len()));
            return Ok(json(200, Js::Arr(if a < b { items[a..b].to_vec() } else { Vec::new() })));
        }
        if let Some(target) = rest.strip_prefix("upload/sign/") {
            let (bucket, path) = split(target);
            if method == "POST" {
                if !signed_in {
                    return Ok(msg(401, "Sign in first"));
                }
                let t = store.sign(&bucket, &path, 7200.0, "upload");
                return Ok(json(200, Js::obj().with("url", Js::Str(format!("/object/upload/sign/{bucket}/{path}?token={t}"))).with("token", Js::Str(t))));
            }
            if method == "PUT" {
                if !store.check_signed(&bucket, &path, &token(), "upload") {
                    return Ok(msg(400, "Invalid or expired upload link"));
                }
                let (data, ty) = bytes();
                let key = store.put(&bucket, &path, &data, &ty, true)?;
                return Ok(json(200, Js::obj().with("Key", Js::Str(key))));
            }
        }
        if let Some(target) = rest.strip_prefix("sign/") {
            if method == "GET" {
                let (bucket, path) = split(target);
                if !store.check_signed(&bucket, &path, &token(), "read") {
                    return Ok(msg(400, "Invalid or expired link"));
                }
                return Ok(Self::send_file(store.get(&bucket, &path)?));
            }
            if !signed_in {
                return Ok(msg(401, "Sign in first"));
            }
            let body = read_json(&req.body)?;
            let expires = num(&body, "expiresIn").unwrap_or(3600.0);
            if let Some(paths) = body.as_ref().and_then(|b| b.get("paths")).filter(|p| !p.is_null()) {
                let list = match paths {
                    Js::Arr(a) => a.iter().map(|p| p.js_string()).collect::<Vec<_>>(),
                    _ => Vec::new(),
                };
                let out = list
                    .into_iter()
                    .map(|p| {
                        let t = store.sign(target, &p, expires, "read");
                        Js::obj().with("error", Js::Null).with("path", Js::Str(p.clone())).with("signedURL", Js::Str(format!("/object/sign/{target}/{p}?token={t}")))
                    })
                    .collect();
                return Ok(json(200, Js::Arr(out)));
            }
            let (bucket, path) = split(target);
            let t = store.sign(&bucket, &path, expires, "read");
            return Ok(json(200, Js::obj().with("signedURL", Js::Str(format!("/object/sign/{bucket}/{path}?token={t}")))));
        }
        if let Some(target) = rest.strip_prefix("public/").filter(|_| method == "GET") {
            let (bucket, path) = split(target);
            let client = self.db.client().await.map_err(|e| StorageFailure::Rest(e.into()))?;
            let public = client.query_opt("select public from storage.buckets where id = $1::text", &[&bucket]).await.map_err(|e| StorageFailure::Rest(e.into()))?;
            if !public.and_then(|r| r.get::<_, Option<bool>>(0)).unwrap_or(false) {
                return Ok(msg(404, "Not found"));
            }
            return Ok(Self::send_file(store.get(&bucket, &path)?));
        }
        if let Some(target) = rest.strip_prefix("authenticated/").filter(|_| method == "GET") {
            if !signed_in {
                return Ok(msg(401, "Sign in first"));
            }
            let (bucket, path) = split(target);
            return Ok(Self::send_file(store.get(&bucket, &path)?));
        }
        if !signed_in {
            return Ok(msg(401, "Sign in first"));
        }
        let (bucket, path) = split(rest);
        match method {
            "DELETE" => {
                let body = read_json(&req.body)?;
                let prefixes = match body.as_ref().and_then(|b| b.get("prefixes")) {
                    Some(Js::Arr(a)) => a.iter().map(|p| p.js_string()).collect(),
                    _ => Vec::new(),
                };
                Ok(json(200, Js::Arr(store.remove(&bucket, &prefixes)?)))
            }
            "POST" | "PUT" => {
                let (data, ty) = bytes();
                let upsert = method == "PUT" || req.header("x-upsert") == Some("true");
                let key = store.put(&bucket, &path, &data, &ty, upsert)?;
                Ok(json(200, Js::obj().with("Key", Js::Str(key.clone())).with("Id", Js::Str(key))))
            }
            "GET" => Ok(Self::send_file(store.get(&bucket, &path)?)),
            _ => Ok(msg(405, "Not supported")),
        }
    }
}

/// An error that ends a request: a PostgREST error (answered with its own status) or anything else (500).
enum Failure {
    Rest(RestError),
    Other(String),
}

impl From<RestError> for Failure {
    fn from(e: RestError) -> Failure {
        Failure::Rest(e)
    }
}

impl From<tokio_postgres::Error> for Failure {
    fn from(e: tokio_postgres::Error) -> Failure {
        Failure::Other(e.as_db_error().map(|d| d.message().to_string()).unwrap_or_else(|| e.to_string()))
    }
}

enum StorageFailure {
    Store(StoreError),
    Rest(RestError),
}

impl From<StoreError> for StorageFailure {
    fn from(e: StoreError) -> Self {
        StorageFailure::Store(e)
    }
}

impl From<RestError> for StorageFailure {
    fn from(e: RestError) -> Self {
        StorageFailure::Rest(e)
    }
}

// ---------------------------------------------------------------- in the app

/// Whether the Rust gateway answers (`CLIMBOS_GATEWAY=window` turns it off).
pub fn enabled() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| std::env::var("CLIMBOS_GATEWAY").map(|v| v.trim() != "window").unwrap_or(true))
}

/// What the background window has said: whether its runtime is ready, and who is signed in.
struct WindowState {
    ready: bool,
    person: Option<Person>,
    /// Whether a `user` event has come (until then the person is the one saved in climbos_local.settings, as the
    /// window starts with it without an event).
    person_said: bool,
}

static WINDOW: Mutex<WindowState> = Mutex::new(WindowState { ready: false, person: None, person_said: false });
static DATA: OnceLock<PathBuf> = OnceLock::new();
static INSTANCE: tokio::sync::OnceCell<Arc<Gateway>> = tokio::sync::OnceCell::const_new();

/// The data folder (lib.rs, at launch).
pub fn install(data: PathBuf) {
    let _ = DATA.set(data);
}

fn person_of(v: &serde_json::Value) -> Option<Person> {
    Some(Person { id: v.get("id")?.as_str()?.to_string(), email: v.get("email").and_then(|e| e.as_str()).unwrap_or("").to_string() })
}

/// The background window's events (background.ts notify, through background.rs bridge_event): `runtime` when it's
/// ready, `user` when the person signed in changes.
pub fn on_window_event(params: &serde_json::Value) {
    let topic = params.get("topic").and_then(|t| t.as_str()).unwrap_or("");
    let mut w = WINDOW.lock().unwrap_or_else(|e| e.into_inner());
    match topic {
        "runtime" if params.get("ready").and_then(|r| r.as_bool()) == Some(true) => w.ready = true,
        "user" => {
            w.person = params.get("user").and_then(person_of);
            w.person_said = true;
            if let Some(g) = INSTANCE.get() {
                g.set_person(w.person.clone());
            }
        }
        _ => {}
    }
}

/// The app's gateway, opened on first use once the window is ready and the database service is up.
async fn instance() -> Option<Arc<Gateway>> {
    if !enabled() || !WINDOW.lock().unwrap_or_else(|e| e.into_inner()).ready {
        return None;
    }
    let data = DATA.get()?.clone();
    let db = crate::db::service().ok()?;
    let g = INSTANCE
        .get_or_try_init(|| async {
            let g = Gateway::open(db, Options { data, restrict_sessions: true }).await?;
            let saved = g.saved_person().await;
            let w = WINDOW.lock().unwrap_or_else(|e| e.into_inner());
            g.set_person(if w.person_said { w.person.clone() } else { saved });
            drop(w);
            eprintln!("[local-supabase] answering /rest, /auth and /storage in Rust");
            Ok::<_, String>(Arc::new(g))
        })
        .await;
    match g {
        Ok(g) => Some(g.clone()),
        Err(e) => {
            eprintln!("[local-supabase] the Rust gateway didn't open, the window answers: {e}");
            None
        }
    }
}

const PATHS: [&str; 4] = ["/rest/v1/", "/auth/v1/", "/storage/v1/", "/realtime/v1/"];

/// A data call (background.rs data_call: the climbos:// protocol and `data_request`) answered here instead of in
/// the window: the packed reply, or None to pass it to the window (switched off, not ready, or another path).
/// `meta` is `{method, url, headers, service?}` as JSON or URI-encoded JSON; `from` is the calling window's label.
pub fn try_data_call(from: &str, meta: &str, body: &[u8]) -> Option<Vec<u8>> {
    if !enabled() {
        return None;
    }
    let text = if meta.starts_with('{') { meta.to_string() } else { decode_component(meta)? };
    let m: serde_json::Value = serde_json::from_str(&text).ok()?;
    let url = m.get("url")?.as_str()?.to_string();
    let path = url.split('?').next().unwrap_or("");
    if !PATHS.iter().any(|p| path.starts_with(p)) {
        return None;
    }
    let method = m.get("method").and_then(|v| v.as_str()).unwrap_or("GET").to_string();
    let headers: Vec<(String, String)> = m.get("headers").and_then(|h| h.as_object()).map(|h| h.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.to_ascii_lowercase(), v.to_string()))).collect()).unwrap_or_default();
    let service = m.get("service").and_then(|v| v.as_bool()) == Some(true) && from == "main";
    let body = body.to_vec();
    tauri::async_runtime::block_on(async move {
        let g = instance().await?;
        // A page may ask for the service role only from the main window; everything else is the person signed in.
        let caller = if service { Caller::service() } else { g.person().as_ref().map(Caller::person).unwrap_or_else(Caller::anon) };
        Some(g.handle(GwRequest { method, url, headers, body }, Some(caller)).await.pack())
    })
}

#[cfg(test)]
mod tests;
