//! Sign-in and the local account in Rust (docs/native-rust-plan.md Phase 3): the port of the background window's
//! apps/mac/src/engine/account/* and window/account.ts.
//! - [`service`]: the climbOS sign-in service (apps/auth, Convex) client;
//! - [`signin`]: one Google sign-in through the browser and a loopback listener, with PKCE;
//! - [`core`]: this Mac's sign-in: the launch check, the 10-minute checks, signing out, what a sign-in means for the
//!   local team (join, start, upload, refuse);
//! - [`person`]: the signed-in Google person as this Mac's local person and their team role;
//! - [`team_api`]: Settings › Team (`/__climbos/team…`).
//!
//! identity.json keeps the same place and format, so the owner stays signed in across the move.

pub mod core;
pub mod person;
pub mod service;
pub mod signin;
pub mod team_api;

use serde::{Deserialize, Serialize};

use service::{Redeemed, TeamBundle};

/// Why an account call didn't work.
#[derive(Debug, Clone, PartialEq)]
pub enum AccountError {
    /// The service couldn't be reached or didn't answer in time.
    Offline(String),
    /// The service answered with an error; `message` is its own words when it gave some.
    Service { status: u16, message: String },
    /// A sign-in stopped short of an answer: cancelled, timeout, state, google, unverified, browser.
    SignIn { reason: String, message: String },
    Other(String),
}

impl AccountError {
    pub fn offline() -> AccountError {
        AccountError::Offline("climbOS's sign-in service can't be reached. Check your internet connection.".into())
    }

    pub fn message(&self) -> String {
        match self {
            AccountError::Offline(m) | AccountError::Other(m) => m.clone(),
            AccountError::Service { message, .. } | AccountError::SignIn { message, .. } => message.clone(),
        }
    }

    /// The service's "signed out, revoked or removed" answer.
    pub fn is_signed_out(&self) -> bool {
        matches!(self, AccountError::Service { status: 401, .. })
    }
}

impl std::fmt::Display for AccountError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

/// What the launch screen shows (protocol.ts `LaunchProgress`, the same JSON).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchProgress {
    pub step: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_invited: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// This Mac's person was removed from the team (sync/wipe.rs): `{ title, detail, erased, by }` for the sign-in
    /// screen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<serde_json::Value>,
}

impl LaunchProgress {
    pub fn step(step: &str) -> LaunchProgress {
        LaunchProgress { step: step.into(), ..Default::default() }
    }

    pub fn with(step: &str, detail: &str) -> LaunchProgress {
        LaunchProgress { step: step.into(), detail: Some(detail.into()), ..Default::default() }
    }
}

/// identity.json: who is signed in on this Mac (identity-core.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub email: String,
    pub name: Option<String>,
    pub role: String,
    pub session: String,
    pub signed_in_at: String,
}

/// Reads identity.json's text; None when it's missing or not an identity.
pub fn parse_identity(text: Option<&str>) -> Option<Identity> {
    let v: serde_json::Value = serde_json::from_str(text?).ok()?;
    let s = |k: &str| v.get(k).and_then(serde_json::Value::as_str).map(str::to_string);
    let role = s("role").filter(|r| !r.is_empty())?;
    Some(Identity { email: s("email")?, name: s("name"), role, session: s("session")?, signed_in_at: s("signedInAt").unwrap_or_else(|| crate::db::values::iso_from_unix_ms(crate::sync::controller::now_ms() as i64)) })
}

// ---------------------------------------------------------------- what a sign-in means for the team (team-setup.ts)

#[derive(Debug, Clone, PartialEq)]
pub enum TeamPlan {
    /// No local team: save the service's bundle with this Mac's device id and copy the team's data.
    Join(TeamBundle),
    /// No local team and none on the service, and this is the Owner: start a team here and upload its bundle.
    Create,
    /// A local team the service doesn't have yet, and this is the Owner: upload its bundle.
    Upload,
    /// The local team is the service's team (or the service has none and this isn't the Owner): nothing to do.
    Keep,
    Refuse(String),
}

pub const NOT_SET_UP: &str = "Your team isn't set up yet. Ask the Owner to sign in first.";
pub const OTHER_TEAM: &str = "This computer belongs to a different climbOS team than your Google account. Sign in with the account for this computer's team, or ask your climbOS admin for help.";

pub fn plan_team(local_team_id: Option<&str>, role: &str, team: Option<&TeamBundle>) -> TeamPlan {
    match (local_team_id, team) {
        (None, Some(t)) => TeamPlan::Join(t.clone()),
        (None, None) if role == "owner" => TeamPlan::Create,
        (None, None) => TeamPlan::Refuse(NOT_SET_UP.into()),
        (Some(local), Some(t)) if t.team_id != local => TeamPlan::Refuse(OTHER_TEAM.into()),
        (Some(_), None) if role == "owner" => TeamPlan::Upload,
        _ => TeamPlan::Keep,
    }
}

/// The join bundle for a local team (POST /team), without this Mac's device id.
pub fn bundle_of(team: &crate::sync::crypto::Team, relay_url: &str) -> TeamBundle {
    TeamBundle {
        team_id: team.team_id.clone(),
        team_key: team.team_key.clone(),
        connections_key: team.connections_key.clone(),
        unsubscribe_secret: team.unsubscribe_secret.clone(),
        relay_url: Some(team.relay_url.clone().unwrap_or_else(|| relay_url.to_string())),
        key_epoch: team.key_epoch,
        previous_keys: team.previous_keys.clone(),
    }
}

pub const SIGNED_OUT_NOTICE: &str = "You were signed out. You may have been removed from the team.";

/// What a finished sign-in returned (kept for the tests' fake service).
pub type SignInResult = Result<Redeemed, AccountError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_like_team_setup_ts() {
        let b = TeamBundle { team_id: "t1".into(), team_key: "k".into(), connections_key: "c".into(), unsubscribe_secret: "u".into(), relay_url: None, ..Default::default() };
        assert_eq!(plan_team(None, "member", Some(&b)), TeamPlan::Join(b.clone()));
        assert_eq!(plan_team(None, "owner", None), TeamPlan::Create);
        assert_eq!(plan_team(None, "admin", None), TeamPlan::Refuse(NOT_SET_UP.into()));
        assert_eq!(plan_team(Some("t2"), "owner", Some(&b)), TeamPlan::Refuse(OTHER_TEAM.into()));
        assert_eq!(plan_team(Some("t1"), "owner", None), TeamPlan::Upload);
        assert_eq!(plan_team(Some("t1"), "member", Some(&b)), TeamPlan::Keep);
    }

    #[test]
    fn reads_identity_json() {
        let id = parse_identity(Some(r#"{"email":"a@b.c","name":null,"role":"owner","session":"s","signedInAt":"2026-12-01T00:00:00.000Z"}"#)).unwrap();
        assert_eq!(id.role, "owner");
        assert_eq!(serde_json::to_value(&id).unwrap()["signedInAt"], "2026-12-01T00:00:00.000Z");
        assert!(parse_identity(Some("{}")).is_none());
        assert!(parse_identity(Some("not json")).is_none());
        assert!(parse_identity(None).is_none());
    }

    #[test]
    fn launch_progress_is_the_typescripts_json() {
        let p = LaunchProgress { step: "needs_signin".into(), not_invited: Some("a@b.c".into()), ..Default::default() };
        assert_eq!(serde_json::to_value(p).unwrap(), serde_json::json!({ "step": "needs_signin", "notInvited": "a@b.c" }));
    }
}
