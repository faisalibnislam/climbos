//! The climbOS sign-in service (apps/auth, a Convex app): Google sign-in, the team's invite list and its join bundle.
//! The Rust side of apps/mac/src/engine/account/convex.ts; apps/auth/README.md is the contract. The session token is
//! a bearer secret: it is sent only to the service and never logged.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::AccountError;

/// The Convex site URL climbOS uses when the build or CLIMBOS_AUTH_URL names none (runtime.ts's fallback).
pub const DEFAULT_AUTH_URL: &str = "https://polite-cobra-661.convex.site";

/// The team's join bundle, as the Owner's Mac uploads it (POST /team).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamBundle {
    pub team_id: String,
    pub team_key: String,
    pub connections_key: String,
    pub unsubscribe_secret: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
    /// The key's number and the earlier keys (sync/rotation.rs): a Mac that missed a change of key while it was away
    /// gets the new one at its next sign-in. A sign-in service from before 1.5.11 drops both (then 0 and none).
    #[serde(default, skip_serializing_if = "crate::account::service::zero")]
    pub key_epoch: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub previous_keys: Vec<String>,
}

pub(crate) fn zero(n: &u32) -> bool {
    *n == 0
}

/// Built once per sign-in, so the larger Ok (it carries the team bundle) isn't boxed.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq)]
pub enum Redeemed {
    Ok { session: String, email: String, name: Option<String>, role: String, team: Option<TeamBundle> },
    NotInvited { email: String },
    Expired,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Checked {
    Ok { email: String, role: String, name: Option<String> },
    SignedOut,
}

pub struct AuthService {
    pub base_url: String,
    http: reqwest::Client,
}

fn error_text(body: &Map<String, Value>, fallback: &str) -> String {
    body.get("error").and_then(Value::as_str).unwrap_or(fallback).to_string()
}

impl AuthService {
    pub fn new(base_url: &str) -> AuthService {
        AuthService { base_url: base_url.trim_end_matches('/').to_string(), http: reqwest::Client::new() }
    }

    async fn call(&self, method: &str, path: &str, token: Option<&str>, body: Option<Value>, timeout: Duration) -> Result<(u16, Map<String, Value>), AccountError> {
        let url = format!("{}{path}", self.base_url);
        let mut req = if method == "GET" { self.http.get(url) } else { self.http.post(url) };
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        if let Some(b) = body {
            req = req.header("content-type", "application/json").body(b.to_string());
        }
        let res = req.timeout(timeout).send().await.map_err(|_| AccountError::offline())?;
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        let body: Map<String, Value> = serde_json::from_str(&text).unwrap_or_default();
        if status >= 500 {
            return Err(AccountError::Service { status, message: error_text(&body, "climbOS's sign-in service ran into a problem. Try again in a minute.") });
        }
        Ok((status, body))
    }

    fn ensure_ok(r: (u16, Map<String, Value>)) -> Result<Map<String, Value>, AccountError> {
        if r.0 == 200 {
            return Ok(r.1);
        }
        Err(AccountError::Service { status: r.0, message: error_text(&r.1, "That didn't work. Try again.") })
    }

    /// Exchanges a sign-in ticket and its PKCE verifier for a session (POST /session/redeem).
    pub async fn redeem(&self, ticket: &str, verifier: &str, device_id: &str, device_name: &str) -> Result<Redeemed, AccountError> {
        let (status, b) = self.call("POST", "/session/redeem", None, Some(json!({ "ticket": ticket, "verifier": verifier, "deviceId": device_id, "deviceName": device_name })), Duration::from_secs(15)).await?;
        let s = |k: &str| b.get(k).and_then(Value::as_str).map(str::to_string);
        match b.get("status").and_then(Value::as_str) {
            Some("ok") if s("session").is_some() => Ok(Redeemed::Ok {
                session: s("session").unwrap_or_default(),
                email: s("email").unwrap_or_default(),
                name: s("name"),
                role: s("role").unwrap_or_else(|| "member".into()),
                team: b.get("team").cloned().filter(|t| !t.is_null()).and_then(|t| serde_json::from_value(t).ok()),
            }),
            Some("not_invited") => Ok(Redeemed::NotInvited { email: s("email").unwrap_or_default() }),
            Some("expired") => Ok(Redeemed::Expired),
            _ => Err(AccountError::Service { status, message: error_text(&b, "Sign-in didn't work. Try again.") }),
        }
    }

    /// Whether the service answers at all (any HTTP answer counts). 5 s, like the launch check. Used to tell "nobody is
    /// signed in" apart from "the service can't be reached" when this Mac has no session.
    pub async fn reachable(&self) -> bool {
        self.http.get(format!("{}/", self.base_url)).timeout(Duration::from_secs(5)).send().await.is_ok()
    }

    /// Whether the session is still good (POST /session/check). 5 s: launch mustn't wait long when offline.
    pub async fn check(&self, token: &str) -> Result<Checked, AccountError> {
        let (status, b) = self.call("POST", "/session/check", Some(token), None, Duration::from_secs(5)).await?;
        if status == 401 {
            return Ok(Checked::SignedOut);
        }
        if status != 200 {
            return Err(AccountError::Service { status, message: "climbOS couldn't check your sign-in.".into() });
        }
        let s = |k: &str| b.get(k).and_then(Value::as_str).map(str::to_string);
        Ok(Checked::Ok { email: s("email").unwrap_or_default(), role: s("role").unwrap_or_else(|| "member".into()), name: s("name") })
    }

    pub async fn sign_out(&self, token: &str) -> Result<(), AccountError> {
        self.call("POST", "/session/signout", Some(token), None, Duration::from_secs(5)).await.map(|_| ())
    }

    /// The team list (GET /people).
    pub async fn people(&self, token: &str) -> Result<Vec<Value>, AccountError> {
        let b = Self::ensure_ok(self.call("GET", "/people", Some(token), None, Duration::from_secs(15)).await?)?;
        Ok(b.get("people").and_then(Value::as_array).cloned().unwrap_or_default())
    }

    pub async fn invite(&self, token: &str, email: &str, role: &str) -> Result<(), AccountError> {
        Self::ensure_ok(self.call("POST", "/people/invite", Some(token), Some(json!({ "email": email, "role": role })), Duration::from_secs(15)).await?).map(|_| ())
    }

    pub async fn set_role(&self, token: &str, email: &str, role: &str) -> Result<(), AccountError> {
        Self::ensure_ok(self.call("POST", "/people/role", Some(token), Some(json!({ "email": email, "role": role })), Duration::from_secs(15)).await?).map(|_| ())
    }

    pub async fn remove(&self, token: &str, email: &str) -> Result<(), AccountError> {
        Self::ensure_ok(self.call("POST", "/people/remove", Some(token), Some(json!({ "email": email })), Duration::from_secs(15)).await?).map(|_| ())
    }

    /// The Owner hands the team to someone already on it (POST /people/transfer); the Owner becomes an Admin.
    pub async fn transfer_owner(&self, token: &str, email: &str) -> Result<(), AccountError> {
        Self::ensure_ok(self.call("POST", "/people/transfer", Some(token), Some(json!({ "email": email })), Duration::from_secs(15)).await?).map(|_| ())
    }

    /// The Owner's Mac stores the team's join bundle (POST /team).
    pub async fn put_team(&self, token: &str, bundle: &TeamBundle) -> Result<(), AccountError> {
        Self::ensure_ok(self.call("POST", "/team", Some(token), Some(serde_json::to_value(bundle).unwrap_or_default()), Duration::from_secs(15)).await?).map(|_| ())
    }
}
