//! Settings › Team in the Mac app (`/__climbos/team…`): the Rust side of apps/mac/src/engine/account/team-api.ts. The
//! list and every change go to the sign-in service with this Mac's session, so the service decides who may do what
//! and its own error messages reach the page. Local team roles follow along.

use serde_json::{json, Value};

use super::person;
use super::service::AuthService;
use super::{AccountError, Identity, SIGNED_OUT_NOTICE};
use crate::db::Service;
use crate::sync::center::{message, Answer};

pub fn handles(path: &str) -> bool {
    path == "/__climbos/team" || path.starts_with("/__climbos/team/")
}

/// What the endpoint needs from the account: who is signed in, and what to do when the service says otherwise.
pub struct TeamApiDeps<'a> {
    pub service: &'a AuthService,
    pub identity: Option<Identity>,
    pub db: &'a Service,
    /// The service says this session is over (removed, or signed out elsewhere).
    pub on_signed_out: &'a (dyn Fn() + Send + Sync),
    /// The signed-in person's own role changed on the service.
    pub on_own_role: &'a (dyn Fn(String) + Send + Sync),
}

pub async fn team_api(method: &str, path: &str, body: &Value, d: TeamApiDeps<'_>) -> Answer {
    let Some(me) = d.identity.clone() else { return message(401, "Sign in with Google first.") };
    let email = body.get("email").and_then(Value::as_str).map(|e| e.trim().to_lowercase()).unwrap_or_default();
    let role = body.get("role").and_then(Value::as_str).filter(|r| *r == "admin" || *r == "member");
    let r: Result<Answer, AccountError> = async {
        let db = || async { d.db.client().await.map_err(|e| AccountError::Other(e.message)) };
        match (method, path) {
            ("GET", "/__climbos/team") => {
                let people = d.service.people(&me.session).await?;
                let mine = people.iter().find(|p| p.get("email").and_then(Value::as_str) == Some(me.email.as_str())).and_then(|p| p.get("role").and_then(Value::as_str)).unwrap_or(&me.role).to_string();
                if mine != me.role {
                    (d.on_own_role)(mine.clone());
                }
                if let Err(e) = person::reconcile_team_roles(&*db().await?, &people).await {
                    eprintln!("[account] couldn't update local roles: {e}");
                }
                Ok((200, json!({ "me": { "email": me.email, "role": mine }, "canManage": mine == "owner" || mine == "admin", "people": people })))
            }
            ("POST", "/__climbos/team/invite") => {
                let Some(role) = role else { return Ok(message(400, "The role is Admin or Member.")) };
                d.service.invite(&me.session, &email, role).await?;
                Ok((200, json!({ "ok": true, "message": format!("{email} can now sign in to climbOS with Google.") })))
            }
            ("POST", "/__climbos/team/role") => {
                let Some(role) = role else { return Ok(message(400, "The role is Admin or Member.")) };
                d.service.set_role(&me.session, &email, role).await?;
                person::set_local_role_by_email(&*db().await?, &email, role).await.map_err(|e| AccountError::Other(e.message))?;
                Ok((200, json!({ "ok": true, "message": format!("{email} is now {}.", if role == "admin" { "an Admin" } else { "a Member" }) })))
            }
            ("POST", "/__climbos/team/remove") => {
                d.service.remove(&me.session, &email).await?;
                person::remove_from_local_team(&*db().await?, &email).await.map_err(|e| AccountError::Other(e.message))?;
                Ok((200, json!({ "ok": true, "message": format!("{email} was removed from the team.") })))
            }
            _ => Ok(message(404, "Not found.")),
        }
    }
    .await;
    match r {
        Ok(a) => a,
        Err(e) if e.is_signed_out() => {
            (d.on_signed_out)();
            message(401, SIGNED_OUT_NOTICE)
        }
        Err(AccountError::Offline(_)) => message(503, "Settings › Team needs an internet connection. Check yours and try again."),
        Err(AccountError::Service { status, message: m }) => message(if status >= 500 { 502 } else { 400 }, &m),
        Err(e) => message(500, &e.message()),
    }
}
