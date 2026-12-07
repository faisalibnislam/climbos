//! Connection tokens: one per person per Claude app they connect, kept only on this Mac
//! (`climbos_local.mcp_tokens`, never synced: the server they open runs here). Only the SHA-256 of a token is stored;
//! the token itself is shown once, inside the config snippet. Revoking one stops it at the next message.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::api::{ApiError, Ctx};

pub const PREFIX: &str = "cmcp_";

const TOKENS_SQL: &str = "
create table if not exists climbos_local.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  user_id uuid not null,
  name text not null,
  -- The token's first characters, to tell connections apart.
  prefix text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists mcp_tokens_owner_idx on climbos_local.mcp_tokens (workspace_id, user_id);";

#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub id: String,
    pub workspace_id: String,
    pub user_id: String,
}

/// A new token: the prefix and 32 random bytes, URL-safe.
pub fn new_token() -> String {
    format!("{PREFIX}{}", crate::gateway::auth::b64url(&crate::gateway::auth::random_bytes(32)))
}

pub fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// Looks like one of ours (cheap check before touching the database).
pub fn well_formed(token: &str) -> bool {
    token.len() == PREFIX.len() + 43 && token.starts_with(PREFIX) && token[PREFIX.len()..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub async fn ensure(ctx: &Ctx) -> Result<(), ApiError> {
    ctx.db()?.exec(TOKENS_SQL, None).await?;
    Ok(())
}

fn row_token(r: &Value) -> Option<Token> {
    let s = |k: &str| r.get(k).and_then(Value::as_str).map(str::to_string);
    Some(Token { id: s("id")?, workspace_id: s("workspace_id")?, user_id: s("user_id")? })
}

/// Makes a token for a person on a workspace: (its id, the token).
pub async fn create(ctx: &Ctx, workspace_id: &str, user_id: &str, name: &str) -> Result<(String, String), ApiError> {
    ensure(ctx).await?;
    let token = new_token();
    let rows = ctx
        .query(
            "insert into climbos_local.mcp_tokens (workspace_id, user_id, name, prefix, token_hash) values ($1::uuid, $2::uuid, $3, $4, $5) returning id::text as id",
            &[json!(workspace_id), json!(user_id), json!(name), json!(&token[..PREFIX.len() + 6]), json!(hash(&token))],
        )
        .await?;
    let id = rows.first().and_then(|r| r.get("id")).and_then(Value::as_str).unwrap_or_default().to_string();
    // The first connection on this Mac opens the local port (server.rs listens only when one exists).
    super::server::listen();
    Ok((id, token))
}

/// Whether this Mac has any live connection.
pub async fn any_live(ctx: &Ctx) -> Result<bool, ApiError> {
    ensure(ctx).await?;
    let rows = ctx.query("select exists (select 1 from climbos_local.mcp_tokens where revoked_at is null) as e", &[]).await?;
    Ok(rows.first().and_then(|r| r.get("e")).and_then(Value::as_bool).unwrap_or(false))
}

/// The live token with this text, if any.
pub async fn find(ctx: &Ctx, token: &str) -> Result<Option<Token>, ApiError> {
    if !well_formed(token) {
        return Ok(None);
    }
    ensure(ctx).await?;
    let rows = ctx
        .query("select id::text as id, workspace_id::text as workspace_id, user_id::text as user_id from climbos_local.mcp_tokens where token_hash = $1 and revoked_at is null", &[json!(hash(token))])
        .await?;
    Ok(rows.first().and_then(row_token))
}

/// The token by id while it is live (each message checks again), marking it used at most once a minute.
pub async fn live(ctx: &Ctx, id: &str) -> Result<Option<Token>, ApiError> {
    let rows = ctx
        .query(
            "update climbos_local.mcp_tokens set last_used_at = case when last_used_at is null or last_used_at < now() - interval '1 minute' then now() else last_used_at end
              where id = $1::uuid and revoked_at is null
              returning id::text as id, workspace_id::text as workspace_id, user_id::text as user_id",
            &[json!(id)],
        )
        .await?;
    Ok(rows.first().and_then(row_token))
}

/// A workspace's live connections on this Mac: one person's, or everyone's (with their emails).
pub async fn list(ctx: &Ctx, workspace_id: &str, user_id: Option<&str>) -> Result<Vec<Value>, ApiError> {
    ensure(ctx).await?;
    ctx.query(
        "select t.id, t.name, t.prefix, t.user_id, u.email as user_email, t.created_at, t.last_used_at
           from climbos_local.mcp_tokens t left join auth.users u on u.id = t.user_id
          where t.workspace_id = $1::uuid and t.revoked_at is null and ($2::uuid is null or t.user_id = $2::uuid)
          order by t.created_at desc",
        &[json!(workspace_id), user_id.map(|u| json!(u)).unwrap_or(Value::Null)],
    )
    .await
}

/// The token's owner and workspace (live or not).
pub async fn owner_of(ctx: &Ctx, id: &str) -> Result<Option<Token>, ApiError> {
    ensure(ctx).await?;
    let rows = ctx.query("select id::text as id, workspace_id::text as workspace_id, user_id::text as user_id from climbos_local.mcp_tokens where id = $1::uuid", &[json!(id)]).await?;
    Ok(rows.first().and_then(row_token))
}

pub async fn revoke(ctx: &Ctx, id: &str) -> Result<bool, ApiError> {
    ensure(ctx).await?;
    let rows = ctx.query("update climbos_local.mcp_tokens set revoked_at = now() where id = $1::uuid and revoked_at is null returning id", &[json!(id)]).await?;
    Ok(!rows.is_empty())
}
