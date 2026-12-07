//! Connect Claude: climbOS's local MCP server (docs/gaps-2026-12.md G37; owner, 2026-12-07: a local MCP server only,
//! no REST API, nothing on the internet).
//!
//! How Claude reaches it:
//!
//! ```text
//! Claude Desktop / Claude Code ──stdio──▶ climbOS mcp (bridge.rs, the app's own binary, launched by Claude)
//!                                            │ newline-delimited JSON-RPC over TCP, 127.0.0.1 only
//!                                            ▼
//!                                  the running climbOS app (server.rs) ──▶ tools.rs as the signed-in person
//! ```
//!
//! Why stdio: Claude Desktop's config file starts local servers only as stdio commands, and Claude Code takes the same
//! command (`claude mcp add … -- <command>`), so one snippet works for both with no extra software. The command is
//! climbOS's own binary with the argument `mcp`; it relays to the app, which owns the database (one app per data
//! folder, datalock.rs), over a loopback socket using the stdio framing the MCP spec recommends for custom byte-stream
//! transports. The socket only listens on 127.0.0.1, and its first line must carry a live connection token.
//!
//! Who it acts as: the token's person, and only while that person is signed in to climbOS on this Mac, is still on
//! the team, and Claude is turned on for the workspace (Owner or Admin, `public.set_mcp_enabled`). Every database call
//! runs with `set local role authenticated` and their JWT claims (`Ctx::query_as`, the gateway's path), RPCs climbOS
//! answers in Rust go through the same overrides the interface uses. Never a superuser or service-role connection.

pub mod bridge;
pub mod protocol;
pub mod routes;
pub mod server;
pub mod tokens;
pub mod tools;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::api::{auth, ApiError, Caller, Ctx, RpcCall, Router, Target};
use tools::{Fut, ToolHost};

/// Tool calls and lists per connection per minute (the spec asks servers to rate-limit tool calls).
pub const RATE_PER_MINUTE: usize = 120;

/// What answers database calls: the API context and, in the app, the router with climbOS's Rust RPC overrides.
#[derive(Clone)]
pub struct Engine {
    pub ctx: Arc<Ctx>,
    pub router: Option<&'static Router>,
}

fn is_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 63 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// A parameter as the database layer binds it (objects and nested arrays as JSON text), as admin.rs `call_as`.
fn param(v: &Value) -> Value {
    match v {
        Value::Object(_) => json!(v.to_string()),
        Value::Array(a) if a.iter().any(|x| x.is_object() || x.is_array()) => json!(v.to_string()),
        other => other.clone(),
    }
}

/// Whether each public function returns a set (cached; functions don't change while the app runs).
fn returns_set_cache() -> &'static Mutex<HashMap<String, bool>> {
    static C: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

impl Engine {
    /// The app's engine (None until the API is installed).
    pub fn app() -> Option<Engine> {
        Some(Engine { ctx: crate::api::ctx()?, router: crate::api::router() })
    }

    pub async fn query(&self, caller: &Caller, sql: &str, params: Vec<Value>) -> Result<Vec<Value>, ApiError> {
        self.ctx.query_as(caller, sql, &params).await
    }

    /// `/rest/v1/rpc/<name>` as the interface calls it: the Rust override if climbOS has one, else the function.
    pub async fn rpc(&self, caller: &Caller, name: &str, args: Map<String, Value>) -> Result<Value, ApiError> {
        if !is_name(name) || !args.keys().all(|k| is_name(k)) {
            return Err(ApiError::message(400, "bad function or argument name"));
        }
        if let Some(Target::Rpc(n, h)) = self.router.and_then(|r| r.find("POST", &format!("/rest/v1/rpc/{name}"))) {
            let out = h(RpcCall { name: n, args, caller: caller.clone(), ctx: self.ctx.clone() }).await?;
            return Ok(out.unwrap_or(Value::Null));
        }
        let cached = returns_set_cache().lock().unwrap_or_else(|e| e.into_inner()).get(name).copied();
        let set = match cached {
            Some(s) => s,
            None => {
                let rows = self.ctx.query("select bool_or(p.proretset) as s from pg_proc p where p.proname = $1 and p.pronamespace = 'public'::regnamespace", &[json!(name)]).await?;
                let s = rows.first().and_then(|r| r.get("s")).and_then(Value::as_bool);
                let Some(s) = s else {
                    return Err(ApiError::rest(404, "42883", format!("Could not find the function public.{name}"), None, None));
                };
                returns_set_cache().lock().unwrap_or_else(|e| e.into_inner()).insert(name.into(), s);
                s
            }
        };
        let names: Vec<&String> = args.keys().collect();
        let list = names.iter().enumerate().map(|(i, n)| format!("{n} => ${}", i + 1)).collect::<Vec<_>>().join(", ");
        let params: Vec<Value> = names.iter().map(|n| param(&args[n.as_str()])).collect();
        let sql = if set {
            format!("select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) as v from public.{name}({list}) r")
        } else {
            format!("select public.{name}({list}) as v")
        };
        let rows = self.ctx.query_as(caller, &sql, &params).await?;
        Ok(rows.into_iter().next().and_then(|r| r.get("v").cloned()).unwrap_or(Value::Null))
    }
}

/// One Claude connection: its token, the person it acts as and its rate limit.
pub struct Conn {
    pub engine: Engine,
    pub token: tokens::Token,
    pub caller: Caller,
    recent: Mutex<VecDeque<Instant>>,
}

pub const OFF_MESSAGE: &str = "Claude is turned off for this workspace. An Owner or Admin can turn it on in climbOS › Admin › Connect Claude.";
pub const REVOKED_MESSAGE: &str = "This climbOS connection was revoked or isn't valid. Make a new one in climbOS › Settings › Connect Claude.";
pub const SIGN_IN_MESSAGE: &str = "Sign in to climbOS on this Mac as the person who made this connection, then try again.";
pub const OFF_TEAM_MESSAGE: &str = "You're no longer on this workspace's team, so this connection can't be used.";

impl Conn {
    /// A connection for a live token: acts as its person, with their email in the claims (`auth.email()` readers).
    pub async fn open(engine: Engine, token: tokens::Token) -> Result<Conn, String> {
        let email = engine
            .ctx
            .query("select email from auth.users where id = $1::uuid", &[json!(token.user_id)])
            .await
            .ok()
            .and_then(|r| r.first().and_then(|r| r.get("email")).and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        let caller = Caller::person(&auth::Person { id: token.user_id.clone(), email, name: String::new() });
        Ok(Conn { engine, token, caller, recent: Mutex::new(VecDeque::new()) })
    }

    fn rate_ok(&self) -> bool {
        let now = Instant::now();
        let mut q = self.recent.lock().unwrap_or_else(|e| e.into_inner());
        while q.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(60)) {
            q.pop_front();
        }
        if q.len() >= RATE_PER_MINUTE {
            return false;
        }
        q.push_back(now);
        true
    }

    async fn check(&self) -> Result<(), String> {
        let ctx = &self.engine.ctx;
        match tokens::live(ctx, &self.token.id).await {
            Ok(Some(t)) if t == self.token => {}
            Ok(_) => return Err(REVOKED_MESSAGE.into()),
            Err(e) => return Err(tools::readable(&e)),
        }
        let me = auth::person(ctx).await.map_err(|e| tools::readable(&e))?;
        if me.as_ref().map(|p| p.id.as_str()) != Some(self.token.user_id.as_str()) {
            return Err(SIGN_IN_MESSAGE.into());
        }
        let rows = self
            .engine
            .query(
                &self.caller,
                "select public.is_workspace_member($1::uuid) as member, coalesce((select s.enabled from public.mcp_settings s where s.workspace_id = $1::uuid), false) as enabled",
                vec![json!(self.token.workspace_id)],
            )
            .await
            .map_err(|e| tools::readable(&e))?;
        let flag = |k: &str| rows.first().and_then(|r| r.get(k)).and_then(Value::as_bool).unwrap_or(false);
        if !flag("member") {
            return Err(OFF_TEAM_MESSAGE.into());
        }
        if !flag("enabled") {
            return Err(OFF_MESSAGE.into());
        }
        if !self.rate_ok() {
            return Err(format!("Too many requests: at most {RATE_PER_MINUTE} a minute. Wait a moment and try again."));
        }
        Ok(())
    }
}

impl ToolHost for Conn {
    fn allowed(&self) -> Fut<'_, Result<(), String>> {
        Box::pin(self.check())
    }

    fn workspace(&self) -> &str {
        &self.token.workspace_id
    }

    fn query(&self, sql: &str, params: Vec<Value>) -> Fut<'_, Result<Vec<Value>, ApiError>> {
        let sql = sql.to_string();
        Box::pin(async move { self.engine.query(&self.caller, &sql, params).await })
    }

    fn rpc(&self, name: &str, args: Map<String, Value>) -> Fut<'_, Result<Value, ApiError>> {
        let name = name.to_string();
        Box::pin(async move { self.engine.rpc(&self.caller, &name, args).await })
    }
}
