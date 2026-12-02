//! The signed-in Google person becomes this Mac's local person (the auth.users row the app signs in as), with the
//! team role the sign-in service gives them (Convex is the source of truth for roles): the Rust side of
//! apps/mac/src/engine/account/local-person.ts and team-roles.ts. All of it runs as the app's own connection (no
//! auth.uid()), which the team_members guard trusts.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_postgres::Client;

use crate::db::DbError;
use crate::sync::store::{self, in_tx, p};

/// climbos_local.settings key: the Google email this Mac's local person was linked to.
const LINKED_KEY: &str = "local_user_google";

/// The person signed in on this Mac (protocol.ts `LocalUser`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalUser {
    pub id: String,
    pub email: String,
    pub name: String,
}

pub async fn setting(c: &Client, key: &str) -> Result<Option<String>, DbError> {
    Ok(store::query_one(c, "select value from climbos_local.settings where key = $1", &[p(key)]).await?.and_then(|r| store::text(&r, "value")))
}

pub async fn set_setting(c: &Client, key: &str, value: &str) -> Result<(), DbError> {
    store::execute(c, "insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", &[p(key), p(value)]).await?;
    Ok(())
}

/// The auth.users row for an email, made if missing (auth-core.ts ensureUser).
pub async fn ensure_user(c: &Client, email: &str, name: &str) -> Result<LocalUser, DbError> {
    if let Some(r) = store::query_one(c, "select id::text from auth.users where lower(email) = lower($1)", &[p(email)]).await? {
        return Ok(LocalUser { id: store::text(&r, "id").unwrap_or_default(), email: email.into(), name: name.into() });
    }
    let r = store::query_one(c, "insert into auth.users (email, raw_user_meta_data) values ($1, $2::jsonb) returning id::text", &[p(email), p(json!({ "full_name": name, "name": name }).to_string())]).await?;
    Ok(LocalUser { id: r.and_then(|r| store::text(&r, "id")).unwrap_or_default(), email: email.into(), name: name.into() })
}

/// Ends the local person's app sessions (auth-core.ts signOut): their refresh tokens stop working.
pub async fn revoke_sessions(c: &Client, user_id: &str) -> Result<(), DbError> {
    // The table is the gateway's (auth-core.ts); none yet means no sessions to end.
    if store::query_one(c, "select to_regclass('climbos_local.refresh_tokens') is not null as ok", &[]).await?.and_then(|r| r.get("ok").and_then(Value::as_bool)) != Some(true) {
        return Ok(());
    }
    store::execute(c, "update climbos_local.refresh_tokens set revoked = true where user_id::text = $1", &[p(user_id)]).await?;
    Ok(())
}

/// Puts the person on the team and returns their role (`public.team_admit`): the first person on a brand-new
/// database becomes Owner; later people get the role they were added with, else Member.
pub async fn admit_to_team(c: &Client, user_id: &str) -> Result<String, DbError> {
    Ok(store::query_one(c, "select public.team_admit($1::uuid)::text as role", &[p(user_id)]).await?.and_then(|r| store::text(&r, "role")).unwrap_or_default())
}

/// Finds or makes the local person for a Google account and puts them on the team with `role`.
///
/// A Mac set up before Google sign-in already has a local person. The first Google sign-in on it takes that person
/// over (same row, same work, now with the Google email and name), so the Owner's existing Mac keeps one Owner. After
/// that the row stays linked to that Google account; someone else signing in on the same Mac gets their own row.
pub async fn link_local_person(c: &Client, current: Option<&LocalUser>, email: &str, name: Option<&str>, role: &str) -> Result<LocalUser, DbError> {
    let email = email.trim().to_lowercase();
    let linked_to = setting(c, LINKED_KEY).await?;
    let existing = store::query_one(c, "select u.id::text as id, p.full_name from auth.users u left join public.profiles p on p.id = u.id where lower(u.email) = $1", &[p(&email)]).await?;
    let google_name = name.filter(|n| !n.is_empty());
    let user = if let Some(e) = existing {
        let full = store::text(&e, "full_name").filter(|n| !n.is_empty());
        LocalUser { id: store::text(&e, "id").unwrap_or_default(), email: email.clone(), name: full.or(google_name.map(str::to_string)).unwrap_or_else(|| email.clone()) }
    } else if let (Some(cur), None) = (current, linked_to.as_ref()) {
        // Take over the pre-Google local person: their row gets the Google email and name.
        let name = google_name.map(str::to_string).or_else(|| Some(cur.name.clone()).filter(|n| !n.is_empty())).unwrap_or_else(|| email.clone());
        in_tx(c, async {
            store::execute(c, "update auth.users set email = $2, raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', $3::text, 'name', $3::text) where id = $1::uuid", &[p(&cur.id), p(&email), p(&name)]).await?;
            store::execute(c, "update public.profiles set email = $2, full_name = $3 where id = $1::uuid", &[p(&cur.id), p(&email), p(&name)]).await?;
            Ok(())
        })
        .await?;
        LocalUser { id: cur.id.clone(), email: email.clone(), name }
    } else {
        ensure_user(c, &email, google_name.unwrap_or(&email)).await?
    };
    set_setting(c, LINKED_KEY, &email).await?;
    set_setting(c, "local_user", &serde_json::to_string(&user).unwrap_or_default()).await?;
    admit_to_team(c, &user.id).await?;
    apply_team_role(c, &user.id, role).await?;
    Ok(user)
}

/// Sets someone's local team role to what the sign-in service says. Making someone Owner moves the old local Owner to
/// Admin in the same transaction (there's exactly one Owner). The one Owner can't be made Admin or Member here; the
/// role stays and false is returned.
pub async fn apply_team_role(c: &Client, user_id: &str, role: &str) -> Result<bool, DbError> {
    let now = store::query_one(c, "select role::text from public.team_members where user_id = $1::uuid", &[p(user_id)]).await?.and_then(|r| store::text(&r, "role"));
    if now.as_deref() == Some(role) {
        return Ok(true);
    }
    let r = in_tx(c, async {
        if role == "owner" {
            store::execute(c, "update public.team_members set role = 'admin' where role = 'owner' and user_id <> $1::uuid", &[p(user_id)]).await?;
        }
        store::execute(c, "insert into public.team_members (user_id, role, added_by) values ($1::uuid, $2, $1::uuid) on conflict (user_id) do update set role = excluded.role", &[p(user_id), p(role)]).await?;
        Ok(())
    })
    .await;
    match r {
        Ok(()) => Ok(true),
        Err(e) => {
            eprintln!("[account] kept the local team role {} (wanted {role}): {e}", now.as_deref().unwrap_or("none"));
            Ok(false)
        }
    }
}

/// Brings local team roles in line with the sign-in service's team list: Admins and Members whose role differs
/// locally. The Owner is only ever set by their own sign-in. People missing from the list are left alone.
pub async fn reconcile_team_roles(c: &Client, people: &[Value]) -> Result<(), DbError> {
    let local = store::query(c, "select t.user_id::text as user_id, lower(u.email) as email, t.role::text as role from public.team_members t join auth.users u on u.id = t.user_id", &[]).await?;
    for row in &local {
        let email = store::text(row, "email").unwrap_or_default();
        let have = store::text(row, "role").unwrap_or_default();
        let want = people.iter().find(|p| p.get("email").and_then(Value::as_str).map(str::to_lowercase).as_deref() == Some(email.as_str())).and_then(|p| p.get("role").and_then(Value::as_str));
        if have == "owner" || want == Some("owner") {
            continue;
        }
        if let Some(want) = want.filter(|w| *w != have) {
            apply_team_role(c, &store::text(row, "user_id").unwrap_or_default(), want).await?;
        }
    }
    Ok(())
}

/// Takes someone off the local team (never the Owner). Their work stays.
pub async fn remove_from_local_team(c: &Client, email: &str) -> Result<(), DbError> {
    store::execute(c, "delete from public.team_members t using auth.users u where u.id = t.user_id and lower(u.email) = lower($1) and t.role <> 'owner'", &[p(email)]).await?;
    Ok(())
}

/// Changes one person's local role by email, when they're on this Mac's copy of the team.
pub async fn set_local_role_by_email(c: &Client, email: &str, role: &str) -> Result<(), DbError> {
    let id = store::query_one(c, "select id::text from auth.users where lower(email) = lower($1)", &[p(email)]).await?.and_then(|r| store::text(&r, "id"));
    if let Some(id) = id {
        if store::query_one(c, "select 1 as x from public.team_members where user_id = $1::uuid", &[p(&id)]).await?.is_some() {
            apply_team_role(c, &id, role).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::testing::Macs;

    #[test]
    fn the_google_person_takes_over_the_local_person_and_roles_follow_the_service() {
        let Some(m) = Macs::start(1) else { return };
        tauri::async_runtime::block_on(async {
            let c = m.services[0].client().await.unwrap();
            // A Mac set up before Google sign-in: one local person, the Owner.
            let old = ensure_user(&c, "me@old.local", "Me").await.unwrap();
            assert_eq!(admit_to_team(&c, &old.id).await.unwrap(), "owner");
            let me = link_local_person(&c, Some(&old), "Me@Example.com", Some("Me Google"), "owner").await.unwrap();
            assert_eq!(me, LocalUser { id: old.id.clone(), email: "me@example.com".into(), name: "Me Google".into() });
            assert_eq!(setting(&c, "local_user_google").await.unwrap().as_deref(), Some("me@example.com"));

            // A teammate signing in on the same Mac gets their own row, with the service's role.
            let ann = link_local_person(&c, Some(&me), "ann@example.com", Some("Ann"), "admin").await.unwrap();
            assert_ne!(ann.id, me.id);
            let role = |id: String| {
                let c = &c;
                async move { store::query_one(c, "select role::text from public.team_members where user_id = $1::uuid", &[p(id)]).await.unwrap().and_then(|r| store::text(&r, "role")) }
            };
            assert_eq!(role(ann.id.clone()).await.as_deref(), Some("admin"));

            // The service's list: Ann becomes a Member; the Owner stays Owner.
            reconcile_team_roles(&c, &[json!({ "email": "ANN@example.com", "role": "member" }), json!({ "email": "me@example.com", "role": "admin" })]).await.unwrap();
            assert_eq!(role(ann.id.clone()).await.as_deref(), Some("member"));
            assert_eq!(role(me.id.clone()).await.as_deref(), Some("owner"));
            // The one Owner can't be made Admin here.
            assert!(!apply_team_role(&c, &me.id, "admin").await.unwrap());
            remove_from_local_team(&c, "ann@example.com").await.unwrap();
            assert_eq!(role(ann.id.clone()).await, None);
            revoke_sessions(&c, &me.id).await.unwrap();
        });
    }
}
