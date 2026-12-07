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
    /// Someone was removed: change the team key (sync/rotation.rs). Err: the relay couldn't be reached; it's retried.
    pub on_removed: &'a (dyn Fn(String) -> super::core::BoxFut<'static, Result<(), String>> + Send + Sync),
}

/// Only an Owner or Admin removes people, and an Admin can't remove the Owner (team roles, owner 2026-12-01). The
/// sign-in service checks the same; this answers before asking it, with the team's roles on this Mac.
pub fn may_remove(my_role: &str, their_role: Option<&str>) -> Result<(), &'static str> {
    match (my_role, their_role) {
        ("owner", _) => Ok(()),
        ("admin", Some("owner")) => Err("An Admin can't remove the Owner."),
        ("admin", _) => Ok(()),
        _ => Err("Only an Owner or Admin can remove people."),
    }
}

/// The removal's message: whether the team's key changed now or will once the cloud is back.
pub fn removed_message(email: &str, rotated: &Result<(), String>) -> String {
    match rotated {
        Ok(()) => format!("{email} was removed from the team. The team's key was changed, and their Mac erases the team's data the next time it connects."),
        Err(_) => format!("{email} was removed from the team. The team's key changes as soon as climbOS's cloud can be reached (climbOS keeps trying)."),
    }
}

/// Shown when climbOS's cloud (the sign-in service) can't be reached.
pub const CLOUD_UNREACHABLE: &str = "Can't reach climbOS's cloud right now, so this can't be done. Check the internet connection and try again.";
/// Shown only when the service answers and this Mac has no Google session.
pub const SIGN_IN_FIRST: &str = "Sign in with Google first.";

/// No session saved on this Mac. That's a real "signed out" only when the service can be reached; otherwise the
/// person may well be signed in and the cloud is simply out of reach, so say that.
async fn no_session(service: &AuthService) -> Answer {
    if service.reachable().await {
        message(401, SIGN_IN_FIRST)
    } else {
        message(503, CLOUD_UNREACHABLE)
    }
}

pub async fn team_api(method: &str, path: &str, body: &Value, d: TeamApiDeps<'_>) -> Answer {
    let Some(me) = d.identity.clone() else { return no_session(d.service).await };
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
                let theirs = {
                    let c = db().await?;
                    crate::sync::store::query_one(&c, "select tm.role from public.team_members tm join auth.users u on u.id = tm.user_id where lower(u.email) = $1", &[crate::sync::store::p(&email)])
                        .await
                        .ok()
                        .flatten()
                        .and_then(|r| crate::sync::store::text(&r, "role"))
                };
                if let Err(m) = may_remove(&me.role, theirs.as_deref()) {
                    return Ok(message(403, m));
                }
                if email == me.email {
                    return Ok(message(400, "You can't remove yourself."));
                }
                d.service.remove(&me.session, &email).await?;
                person::remove_from_local_team(&*db().await?, &email).await.map_err(|e| AccountError::Other(e.message))?;
                let rotated = (d.on_removed)(email.clone()).await;
                Ok((200, json!({ "ok": true, "keyChanged": rotated.is_ok(), "message": removed_message(&email, &rotated) })))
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
        Err(AccountError::Offline(_)) => message(503, CLOUD_UNREACHABLE),
        Err(AccountError::Service { status, message: m }) => message(if status >= 500 { 502 } else { 400 }, &m),
        Err(e) => message(500, &e.message()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_owners_and_admins_remove_and_admins_never_the_owner() {
        assert!(may_remove("owner", Some("admin")).is_ok());
        assert!(may_remove("owner", Some("member")).is_ok());
        assert!(may_remove("admin", Some("member")).is_ok());
        assert!(may_remove("admin", Some("admin")).is_ok());
        assert!(may_remove("admin", None).is_ok());
        assert_eq!(may_remove("admin", Some("owner")), Err("An Admin can't remove the Owner."));
        assert_eq!(may_remove("member", Some("member")), Err("Only an Owner or Admin can remove people."));
        assert!(removed_message("a@b.c", &Ok(())).contains("key was changed"));
        assert!(removed_message("a@b.c", &Err("down".into())).contains("as soon as"));
    }

    #[test]
    fn no_session_says_the_cloud_is_out_of_reach_when_it_is() {
        tauri::async_runtime::block_on(async {
            // A closed port: nothing answers.
            let (status, body) = no_session(&AuthService::new("http://127.0.0.1:9")).await;
            assert_eq!(status, 503);
            assert_eq!(body["message"], CLOUD_UNREACHABLE);
            assert!(!CLOUD_UNREACHABLE.contains("Sign in"));
        });
    }

    #[test]
    fn no_session_asks_to_sign_in_only_when_the_service_answers() {
        tauri::async_runtime::block_on(async {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                use std::io::{Read, Write};
                let (mut sock, _) = listener.accept().unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf);
                let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            });
            let (status, body) = no_session(&AuthService::new(&url)).await;
            assert_eq!(status, 401);
            assert_eq!(body["message"], SIGN_IN_FIRST);
            let _ = server.join();
        });
    }
}
