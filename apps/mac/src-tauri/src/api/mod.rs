//! climbOS's own API in Rust (docs/native-rust-plan.md section 3, "Engine host and routing"): the `climbos://`
//! requests the Node engine answered (`/__climbos/…` endpoints and the RPCs it overrides), answered here instead.
//!
//! app_scheme.rs asks [`find`] first. When a Rust handler is registered for the path (or for the RPC name of a
//! `/rest/v1/rpc/<name>` call) and native PostgreSQL is running, the request is answered here; otherwise it goes to
//! the engine and the background window exactly as before. So each slice moves over one endpoint at a time and the
//! interface never changes.
//!
//! Every other part of the app adds its handlers with `pub fn register(router: &mut crate::api::Router)`, called once
//! from [`build`]. For example:
//!
//! ```ignore
//! pub fn register(r: &mut crate::api::Router) {
//!     // /__climbos/… endpoints: the request (caller, JSON body, the database) in, a reply out.
//!     r.post("/__climbos/thing", |req| async move {
//!         let person = req.caller.person()?;            // 401 "Sign in first." for anon
//!         let body = req.json()?;                       // 400 "Couldn't read the JSON body"
//!         let rows = req.ctx.query_as(&req.caller, "select …", &[body["x"].clone()]).await?;
//!         Ok(Reply::json(200, json!({ "ok": "Saved", "rows": rows })))
//!     });
//!     // An RPC answered here instead of the database function of that name: its arguments in, JSON out
//!     // (`None` is 204, as an RPC override returning nothing).
//!     r.rpc("climbos_directory_search", |call| async move { Ok(Some(json!([]))) });
//! }
//! ```
//!
//! Replies and errors keep the shapes the TypeScript gave: `{ message }` bodies for endpoints, PostgREST's
//! `{ code, message, details, hint }` for RPCs, database errors mapped to PostgREST's statuses (`pgError` in rest.ts).

pub mod ai;
pub mod auth;
pub mod budget;
pub mod paid_finders;
pub mod csp;
pub mod endpoints;
pub mod jobs;
pub mod secrets;
pub mod startup;

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use serde::de::DeserializeOwned;
use serde_json::{json, Map, Value};

use crate::db::{DbError, QueryRequest, Role, Service};
use crate::AppHandle;

pub use auth::Caller;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;
/// An endpoint: the whole request in, a reply out.
pub type Handler = Arc<dyn Fn(Request) -> BoxFuture<Result<Reply, ApiError>> + Send + Sync>;
/// An RPC override: the call's arguments and caller in, the JSON body out (`None`: 204, no body).
pub type RpcHandler = Arc<dyn Fn(RpcCall) -> BoxFuture<Result<Option<Value>, ApiError>> + Send + Sync>;

// ------------------------------------------------------------------------------------------------ request and reply

/// What every handler can reach: the data folder, the app (None in tests) and the database.
pub struct Ctx {
    pub data_dir: PathBuf,
    pub app: Option<AppHandle>,
    /// The database service; None uses the app's ([`crate::db::service`]). Tests give their own.
    pub db: Option<Arc<Service>>,
    /// Who is signed in on this Mac, as the background window last said (auth.rs).
    pub person: auth::PersonCache,
    /// The session signing key from `<data>/auth-key.json`, once read (auth.rs).
    pub key: auth::KeyCache,
    /// Settings that stand in for the environment (tests).
    env: std::sync::Mutex<HashMap<String, String>>,
    /// Web addresses opened in the browser (tests read them).
    opened: std::sync::Mutex<Vec<String>>,
    /// Stand-ins a part of the app looks up by name (tests: fake models, a budget).
    ext: std::sync::Mutex<HashMap<&'static str, Arc<dyn std::any::Any + Send + Sync>>>,
}

impl Ctx {
    pub fn new(data_dir: PathBuf, app: Option<AppHandle>, db: Option<Arc<Service>>) -> Ctx {
        Ctx { data_dir, app, db, person: Default::default(), key: Default::default(), env: Default::default(), opened: Default::default(), ext: Default::default() }
    }

    /// Sets a setting the endpoints read as if it were in the environment (tests).
    pub fn set_env(&self, name: &str, value: &str) {
        self.env.lock().unwrap_or_else(|e| e.into_inner()).insert(name.into(), value.into());
    }

    pub fn env_override(&self, name: &str) -> Option<String> {
        self.env.lock().unwrap_or_else(|e| e.into_inner()).get(name).cloned()
    }

    /// Sets a stand-in (tests).
    pub fn set_ext<T: Send + Sync + 'static>(&self, name: &'static str, v: T) {
        self.ext.lock().unwrap_or_else(|e| e.into_inner()).insert(name, Arc::new(v));
    }

    pub fn ext<T: Send + Sync + 'static>(&self, name: &str) -> Option<Arc<T>> {
        self.ext.lock().unwrap_or_else(|e| e.into_inner()).get(name).cloned().and_then(|a| a.downcast::<T>().ok())
    }

    pub fn opened(&self, url: &str) {
        self.opened.lock().unwrap_or_else(|e| e.into_inner()).push(url.into());
    }

    pub fn opened_urls(&self) -> Vec<String> {
        self.opened.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The database service (503 "climbOS is still starting." until native PostgreSQL is ready).
    pub fn db(&self) -> Result<Arc<Service>, ApiError> {
        match &self.db {
            Some(db) => Ok(db.clone()),
            None => crate::db::service().map_err(|e| ApiError::message(503, e.message)),
        }
    }

    /// One statement as the app (no role switch); rows as JSON objects.
    pub async fn query(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>, ApiError> {
        let req = QueryRequest { sql: sql.into(), params: params.to_vec(), ..Default::default() };
        Ok(self.db()?.query(&req).await?.rows)
    }

    /// One statement as the caller (`set local role` and their claims, so row-level security applies).
    pub async fn query_as(&self, caller: &Caller, sql: &str, params: &[Value]) -> Result<Vec<Value>, ApiError> {
        let req = QueryRequest { sql: sql.into(), params: params.to_vec(), role: Some(caller.role), claims: Some(caller.claims.clone()), ..Default::default() };
        self.db()?.query(&req).await.map(|r| r.rows).map_err(|e| ApiError::from_db(e, caller.role))
    }
}

/// One request to a Rust endpoint.
pub struct Request {
    /// Upper case: GET, POST, …
    pub method: String,
    /// The path without the query, percent-decoded.
    pub path: String,
    pub query: Vec<(String, String)>,
    /// Header names in lower case.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    pub caller: Caller,
    pub ctx: Arc<Ctx>,
}

impl Request {
    /// The JSON body; `Value::Null` when there is none. A body that isn't JSON: 400, as createLocalHandler said.
    pub fn json(&self) -> Result<Value, ApiError> {
        if self.body.iter().all(u8::is_ascii_whitespace) {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&self.body).map_err(|_| ApiError::message(400, "Couldn't read the JSON body"))
    }

    /// The JSON body as a type.
    pub fn json_as<T: DeserializeOwned>(&self) -> Result<T, ApiError> {
        serde_json::from_value(self.json()?).map_err(|_| ApiError::message(400, "Couldn't read the JSON body"))
    }

    pub fn query_param(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(&name.to_ascii_lowercase()).map(String::as_str)
    }
}

/// An RPC call: its arguments (the JSON body's object for POST, the query parameters for GET) and its caller.
pub struct RpcCall {
    pub name: String,
    pub args: Map<String, Value>,
    pub caller: Caller,
    pub ctx: Arc<Ctx>,
}

/// A reply: status, headers and body bytes.
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

const JSON_TYPE: &str = "application/json; charset=utf-8";

impl Reply {
    /// JSON with `cache-control: no-store`, as createLocalHandler's `reply`.
    pub fn json(status: u16, body: Value) -> Reply {
        if status == 204 {
            return Reply::no_content();
        }
        Reply { status, headers: vec![("content-type".into(), JSON_TYPE.into()), ("cache-control".into(), "no-store".into())], body: body.to_string().into_bytes() }
    }

    pub fn ok(body: Value) -> Reply {
        Reply::json(200, body)
    }

    /// `{ "message": … }` with a status.
    pub fn message(status: u16, message: &str) -> Reply {
        Reply::json(status, json!({ "message": message }))
    }

    pub fn no_content() -> Reply {
        Reply { status: 204, headers: vec![("content-type".into(), JSON_TYPE.into()), ("cache-control".into(), "no-store".into())], body: Vec::new() }
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    /// The body as JSON (tests).
    pub fn body_json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

/// A failed request: a status and a JSON body.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub status: u16,
    pub body: Value,
}

impl ApiError {
    /// `{ "message": … }`, the endpoints' shape.
    pub fn message(status: u16, message: impl Into<String>) -> ApiError {
        ApiError { status, body: json!({ "message": message.into() }) }
    }

    /// PostgREST's error body (RestError in rest.ts).
    pub fn rest(status: u16, code: &str, message: impl Into<String>, details: Option<String>, hint: Option<String>) -> ApiError {
        ApiError { status, body: json!({ "code": code, "message": message.into(), "details": details, "hint": hint }) }
    }

    /// 401 "Sign in first.", what every engine endpoint said to anon.
    pub fn sign_in() -> ApiError {
        ApiError::message(401, "Sign in first.")
    }

    /// A database error as PostgREST reports it (`pgError` in rest.ts): the status from the SQLSTATE, the body with
    /// code, message, details and hint.
    pub fn from_db(e: DbError, role: Role) -> ApiError {
        let code = e.code.clone().unwrap_or_else(|| "XX000".into());
        let status = pg_status(&code, role);
        let (details, hint) = e.more.map(|m| (m.detail, m.hint)).unwrap_or((None, None));
        ApiError::rest(status, &code, e.message, details, hint)
    }

    /// The SQLSTATE of a database error, when this came from one.
    pub fn code(&self) -> Option<&str> {
        self.body.get("code").and_then(Value::as_str)
    }

    pub fn text(&self) -> &str {
        self.body.get("message").and_then(Value::as_str).unwrap_or("")
    }

    pub fn reply(&self) -> Reply {
        Reply::json(self.status, self.body.clone())
    }
}

impl From<DbError> for ApiError {
    fn from(e: DbError) -> Self {
        ApiError::from_db(e, Role::Authenticated)
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.status, self.text())
    }
}

/// PostgREST's status for a SQLSTATE (rest.ts pgError).
pub fn pg_status(code: &str, role: Role) -> u16 {
    match code {
        "42501" => {
            if role == Role::Anon {
                401
            } else {
                403
            }
        }
        "23505" | "23503" => 409,
        "42P01" | "42883" => 404,
        "57014" => 500,
        c if c == "P0001" || c.starts_with("22") || c.starts_with("23") || c == "42703" => 400,
        c if c.len() == 5 && c.starts_with("PT") && c[2..].bytes().all(|b| b.is_ascii_digit()) => c[2..].parse().unwrap_or(400),
        _ => 400,
    }
}

// ------------------------------------------------------------------------------------------------ the router

enum Match {
    Exact(String),
    Prefix(String),
}

struct Route {
    method: Option<String>,
    path: Match,
    handler: Handler,
}

/// The table of Rust handlers: endpoints by path (and method), RPC overrides by name.
#[derive(Default)]
pub struct Router {
    routes: Vec<Route>,
    rpcs: HashMap<String, RpcHandler>,
}

fn handler<F, Fut>(f: F) -> Handler
where
    F: Fn(Request) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Reply, ApiError>> + Send + 'static,
{
    Arc::new(move |req| Box::pin(f(req)))
}

impl Router {
    pub fn new() -> Router {
        Router::default()
    }

    fn add(&mut self, method: Option<&str>, path: Match, h: Handler) {
        self.routes.push(Route { method: method.map(str::to_ascii_uppercase), path, handler: h });
    }

    /// Any method on exactly this path. The handler answers 405 itself for methods it doesn't take, as the
    /// TypeScript endpoints did.
    pub fn any<F, Fut>(&mut self, path: &str, f: F)
    where
        F: Fn(Request) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Reply, ApiError>> + Send + 'static,
    {
        self.add(None, Match::Exact(path.into()), handler(f));
    }

    pub fn get<F, Fut>(&mut self, path: &str, f: F)
    where
        F: Fn(Request) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Reply, ApiError>> + Send + 'static,
    {
        self.add(Some("GET"), Match::Exact(path.into()), handler(f));
    }

    pub fn post<F, Fut>(&mut self, path: &str, f: F)
    where
        F: Fn(Request) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Reply, ApiError>> + Send + 'static,
    {
        self.add(Some("POST"), Match::Exact(path.into()), handler(f));
    }

    /// Every path starting with `prefix` (say "/__climbos/models/"), any method.
    pub fn prefix<F, Fut>(&mut self, prefix: &str, f: F)
    where
        F: Fn(Request) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Reply, ApiError>> + Send + 'static,
    {
        self.add(None, Match::Prefix(prefix.into()), handler(f));
    }

    /// An RPC override: `/rest/v1/rpc/<name>` is answered here instead of by the database function.
    pub fn rpc<F, Fut>(&mut self, name: &str, f: F)
    where
        F: Fn(RpcCall) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Option<Value>, ApiError>> + Send + 'static,
    {
        self.rpcs.insert(name.into(), Arc::new(move |call| Box::pin(f(call))));
    }

    /// The RPC names answered here.
    pub fn rpc_names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.rpcs.keys().cloned().collect();
        v.sort();
        v
    }

    /// The handler for a method and path: exact paths first, then the longest prefix. A method-specific route
    /// wins over an any-method one.
    fn endpoint(&self, method: &str, path: &str) -> Option<Handler> {
        let fits = |r: &&Route| r.method.as_deref().is_none_or(|m| m == method);
        let exact = self.routes.iter().filter(fits).filter(|r| matches!(&r.path, Match::Exact(p) if p == path)).min_by_key(|r| r.method.is_none());
        if let Some(r) = exact {
            return Some(r.handler.clone());
        }
        self.routes
            .iter()
            .filter(fits)
            .filter_map(|r| match &r.path {
                Match::Prefix(p) if path.starts_with(p.as_str()) => Some((p.len(), r)),
                _ => None,
            })
            .max_by_key(|(len, r)| (*len, r.method.is_some()))
            .map(|(_, r)| r.handler.clone())
    }

    /// What answers a climbos:// path here, if anything does.
    pub fn find(&self, method: &str, path: &str) -> Option<Target> {
        if let Some(name) = path.strip_prefix("/rest/v1/rpc/") {
            let name = percent_decode(name)?;
            return self.rpcs.get(&name).map(|h| Target::Rpc(name, h.clone()));
        }
        if path.starts_with("/__climbos/") {
            return self.endpoint(&method.to_ascii_uppercase(), path).map(Target::Endpoint);
        }
        None
    }

    /// Answers a request that [`Router::find`] matched. Never fails: errors become their replies.
    pub async fn answer(&self, req: Request) -> Reply {
        let Some(target) = self.find(&req.method, &req.path) else {
            return Reply::message(404, "Not found.");
        };
        let head = req.method == "HEAD";
        let mut out = match target {
            Target::Endpoint(h) => h(req).await.unwrap_or_else(|e| e.reply()),
            Target::Rpc(name, h) => rpc_answer(name, h, req).await,
        };
        if head {
            out.body.clear();
        }
        out
    }
}

/// What a path matched.
pub enum Target {
    Endpoint(Handler),
    Rpc(String, RpcHandler),
}

/// The arguments of an RPC call (rest.ts rpcArgs): the query without PostgREST's own parameters for GET/HEAD, the
/// body's object otherwise.
pub fn rpc_args(req: &Request) -> Result<Map<String, Value>, ApiError> {
    if req.method == "GET" || req.method == "HEAD" {
        return Ok(req.query.iter().filter(|(k, _)| !["select", "order", "limit", "offset"].contains(&k.as_str())).map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect());
    }
    let body = req.json().map_err(|_| ApiError::rest(400, "PGRST102", "Couldn't read the JSON body", None, None))?;
    Ok(match body {
        Value::Object(m) => m,
        _ => Map::new(),
    })
}

async fn rpc_answer(name: String, h: RpcHandler, req: Request) -> Reply {
    let wants_object = req.header("accept").is_some_and(|a| a.contains("application/vnd.pgrst.object+json"));
    let offset: usize = req.query_param("offset").and_then(|o| o.parse().ok()).unwrap_or(0);
    let args = match rpc_args(&req) {
        Ok(a) => a,
        Err(e) => return e.reply(),
    };
    let call = RpcCall { name, args, caller: req.caller, ctx: req.ctx };
    let body = match h(call).await {
        Ok(b) => b,
        Err(e) => return e.reply(),
    };
    let Some(body) = body else {
        return Reply { status: 204, headers: Vec::new(), body: Vec::new() };
    };
    // rest.ts finish(): an array asked for as one object must have exactly one row.
    if let (true, Value::Array(rows)) = (wants_object, &body) {
        if rows.len() != 1 {
            return ApiError::rest(406, "PGRST116", "JSON object requested, multiple (or no) rows returned", Some(format!("The result contains {} rows", rows.len())), None).reply();
        }
        let range = format!("{offset}-{offset}/*");
        return Reply { status: 200, headers: vec![("content-type".into(), JSON_TYPE.into()), ("content-range".into(), range)], body: rows[0].to_string().into_bytes() };
    }
    Reply { status: 200, headers: vec![("content-type".into(), JSON_TYPE.into())], body: body.to_string().into_bytes() }
}

/// Percent-decoding of a path; None when it isn't UTF-8 or a `%` isn't followed by two hex digits.
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

// ------------------------------------------------------------------------------------------------ the app's router

/// Each part of the app's `register`, called once to build the router. Add a line in your own block.
fn register_all(r: &mut Router) {
    // --- API layer and desktop endpoints (native-api)
    endpoints::register(r);
    startup::register(r);
    ai::endpoints::register(r);
    // --- paid contact finders: the team's monthly cap and the log (G1)
    paid_finders::register(r);
    // --- other slices below
    // --- the window's job kinds in Rust (native-jobs)
    crate::tasks::register(r);
    // --- team sync, sign-in, Settings › Team, the sync center and Admin › Devices (native-sync)
    crate::runtime::routes::register(r);
    // --- the Directory (native-directory): its jobs and RPC overrides (directory/routes.rs)
    #[cfg(feature = "app")]
    crate::directory::routes::register(r);
    // --- Admin › Data (native-data): every climbos_data_* call, the erase override, the data_* jobs and housekeeping
    //     (after the Directory's routes, so its admin_directory_erase override is the one that answers)
    #[cfg(feature = "app")]
    crate::data::routes::register(r);
    // --- native-models slice: /__climbos/models*, smart search and similar companies
    #[cfg(feature = "app")]
    crate::native_models::register(r);
    // --- Connect Claude (local-mcp): Settings and Admin › Connect Claude
    #[cfg(feature = "app")]
    crate::mcp::routes::register(r);
    // --- LinkedIn link lookup (G17): leads, the Directory and web search results; never LinkedIn itself
    #[cfg(feature = "app")]
    crate::tasks::enrich::linkedin_lookup::register(r);
}

static ROUTER: OnceLock<Router> = OnceLock::new();
static CTX: OnceLock<Arc<Ctx>> = OnceLock::new();

/// Builds the app's router.
pub fn build() -> Router {
    let mut r = Router::new();
    register_all(&mut r);
    r
}

/// Sets up the API for the app (lib.rs setup): the router and the data folder; the parts' `register` add their job
/// kinds as the router is built.
#[cfg(feature = "app")]
pub fn install(app: &AppHandle, data_dir: PathBuf) {
    let _ = CTX.set(Arc::new(Ctx::new(data_dir.clone(), Some(app.clone()), None)));
    let _ = ROUTER.set(build());
    // CLIMBOS_DIRECTORY_CHECK=<csv file>: the Directory's launch check, once Postgres is up (directory/wiring.rs).
    crate::directory::wiring::start_launch_check(&data_dir);
}

/// The headless cloud engine (engine.rs): the context its job kinds read (the data folder; no app, the app's database
/// service). No router: the engine serves no interface.
pub fn install_headless(data_dir: PathBuf) {
    let _ = CTX.set(Arc::new(Ctx::new(data_dir, None, None)));
}

pub fn router() -> Option<&'static Router> {
    ROUTER.get()
}

pub fn ctx() -> Option<Arc<Ctx>> {
    CTX.get().cloned()
}

/// Whether Rust answers this climbos:// request now: a handler exists and native PostgreSQL is ready (until it is,
/// or while climbOS runs on PGlite, the engine answers as before).
pub fn handles(method: &str, path: &str) -> bool {
    router().is_some_and(|r| r.find(method, path).is_some()) && crate::db::service().is_ok()
}

#[cfg(test)]
pub(crate) mod tests;
