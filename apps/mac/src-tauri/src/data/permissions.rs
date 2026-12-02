//! Who may manage data (docs/Plan.md 10.20; permissions.ts): the team's Owner and Admins do everything in Admin › Data;
//! only the Owner empties the trash early or does anything that removes the whole team's data (restoring the whole
//! directory to a snapshot); Members search but don't manage. The one place these rules are mapped to roles: the
//! team-wide role from public.team_role() (supabase/migrations/20261201060000_team_roles.sql).

use super::jobs::Fail;
use super::pg::{so, Pg};
use super::rpc::Caller;
use crate::db::Role;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataRole {
    Owner,
    Admin,
}

impl DataRole {
    pub fn name(self) -> &'static str {
        match self {
            DataRole::Owner => "owner",
            DataRole::Admin => "admin",
        }
    }
}

/// The caller's data role, or None when they may not manage data.
pub async fn data_role(pg: &Pg, caller: &Caller) -> Result<Option<DataRole>, Fail> {
    let Some(sub) = caller.sub().filter(|_| caller.role == "authenticated") else { return Ok(None) };
    let tx = pg.begin_as(Role::Authenticated, Some(&sub)).await?;
    // The caller's own claims (team_role() reads auth.uid()).
    let r = tx.one("select public.team_role() as role", vec![]).await;
    let role = tx.finish(r).await?.and_then(|r| so(&r, "role"));
    Ok(match role.as_deref() {
        Some("owner") => Some(DataRole::Owner),
        Some("admin") => Some(DataRole::Admin),
        _ => None,
    })
}

/// A 403 unless the caller may manage data (an Owner when `owner`); their user id and role.
pub async fn require_data_manager(pg: &Pg, caller: &Caller, owner: bool) -> Result<(String, DataRole), Fail> {
    let role = data_role(pg, caller).await?.ok_or_else(|| Fail::forbidden("Only Owners and Admins can manage data."))?;
    if owner && role != DataRole::Owner {
        return Err(Fail::forbidden("Only Owners can do this."));
    }
    Ok((caller.sub().unwrap_or_default(), role))
}
