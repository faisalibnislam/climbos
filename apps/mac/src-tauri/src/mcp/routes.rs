//! Settings › Connect Claude and Admin › Connect Claude talk to these (signed-in people only; each checks again):
//!
//!   POST /__climbos/mcp/view   { slug | workspaceId }        → { enabled, canManage, mine, others, running }
//!   POST /__climbos/mcp/enable { slug | workspaceId, on }    → the view (Owner or Admin: public.set_mcp_enabled)
//!   POST /__climbos/mcp/create { slug | workspaceId, name? } → { id, token, desktopConfig, codeCommand } (shown once)
//!   POST /__climbos/mcp/revoke { slug | workspaceId, id }    → the view (your own; an Owner or Admin: anyone's)

use std::path::Path;

use serde_json::{json, Value};

use super::{server, tokens};
use crate::api::endpoints::admin::call_as;
use crate::api::{ApiError, Caller, Ctx, Reply, Request, Router};

pub fn register(r: &mut Router) {
    r.post("/__climbos/mcp/view", |req| async move { answer(req, Action::View).await });
    r.post("/__climbos/mcp/enable", |req| async move { answer(req, Action::Enable).await });
    r.post("/__climbos/mcp/create", |req| async move { answer(req, Action::Create).await });
    r.post("/__climbos/mcp/revoke", |req| async move { answer(req, Action::Revoke).await });
}

enum Action {
    View,
    Enable,
    Create,
    Revoke,
}

fn bad(status: u16, message: &str) -> Reply {
    Reply::message(status, message)
}

/// Quotes for a POSIX shell (paths with spaces).
pub fn sh_quote(s: &str) -> String {
    if !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-=:".contains(&b)) {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// The two snippets: Claude Desktop's `mcpServers` entry and Claude Code's `claude mcp add` command.
pub fn snippets(command: &str, data: &Path, token: &str) -> (String, String) {
    let data = data.to_string_lossy().to_string();
    let desktop = json!({
        "mcpServers": { "climbos": { "command": command, "args": ["mcp"], "env": { "CLIMBOS_MCP_TOKEN": token, "CLIMBOS_MCP_DATA": data } } }
    });
    let code = format!(
        "claude mcp add climbos --scope user -e CLIMBOS_MCP_TOKEN={} -e CLIMBOS_MCP_DATA={} -- {} mcp",
        sh_quote(token),
        sh_quote(&data),
        sh_quote(command)
    );
    (serde_json::to_string_pretty(&desktop).unwrap_or_default(), code)
}

struct Who {
    ws: String,
    me: String,
    admin: bool,
    enabled: bool,
}

async fn who(ctx: &Ctx, caller: &Caller, body: &Value) -> Result<Who, Reply> {
    let me = caller.signed_in().map_err(|e| e.reply())?.to_string();
    let ws_arg = body.get("workspaceId").and_then(Value::as_str).filter(|w| super::tools::is_uuid(w));
    let slug = body.get("slug").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 100);
    let rows = ctx
        .query_as(
            caller,
            "select w.id::text as id, public.is_workspace_member(w.id) as member, public.is_team_admin() and public.can_edit_workspace(w.id) as admin,
                    coalesce((select s.enabled from public.mcp_settings s where s.workspace_id = w.id), false) as enabled
               from public.workspaces w where ($1::uuid is not null and w.id = $1::uuid) or ($1::uuid is null and w.slug = $2) limit 1",
            &[ws_arg.map(|w| json!(w)).unwrap_or(Value::Null), slug.map(|s| json!(s)).unwrap_or(Value::Null)],
        )
        .await
        .map_err(|e| e.reply())?;
    let row = rows.into_iter().next().filter(|r| r.get("member").and_then(Value::as_bool) == Some(true)).ok_or_else(|| bad(404, "Workspace not found."))?;
    let flag = |k: &str| row.get(k).and_then(Value::as_bool).unwrap_or(false);
    Ok(Who { ws: row.get("id").and_then(Value::as_str).unwrap_or_default().to_string(), me, admin: flag("admin"), enabled: flag("enabled") })
}

async fn view(ctx: &Ctx, w: &Who) -> Result<Value, ApiError> {
    let mine = tokens::list(ctx, &w.ws, Some(&w.me)).await?;
    let others: Vec<Value> = if w.admin { tokens::list(ctx, &w.ws, None).await?.into_iter().filter(|t| t.get("user_id").and_then(Value::as_str) != Some(w.me.as_str())).collect() } else { Vec::new() };
    let running = server::port_file(&ctx.data_dir).exists();
    Ok(json!({ "enabled": w.enabled, "canManage": w.admin, "mine": mine, "others": others, "running": running }))
}

async fn answer(req: Request, action: Action) -> Result<Reply, ApiError> {
    let ctx = req.ctx.clone();
    let body = req.json()?;
    let mut w = match who(&ctx, &req.caller, &body).await {
        Ok(w) => w,
        Err(reply) => return Ok(reply),
    };
    match action {
        Action::View => {}
        Action::Enable => {
            let on = body.get("on").and_then(Value::as_bool).unwrap_or(false);
            if !w.admin {
                return Ok(bad(403, "Only an Owner or Admin can turn Claude on or off."));
            }
            call_as(&ctx, &req.caller, "set_mcp_enabled", &[("ws", json!(w.ws)), ("on_in", json!(on))]).await?;
            w.enabled = on;
        }
        Action::Create => {
            if !w.enabled {
                return Ok(bad(409, super::OFF_MESSAGE));
            }
            let name = body.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).unwrap_or("Claude").chars().take(60).collect::<String>();
            let (id, token) = tokens::create(&ctx, &w.ws, &w.me, &name).await?;
            let command = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| "/Applications/climbOS.app/Contents/MacOS/climbOS".into());
            let (desktop, code) = snippets(&command, &ctx.data_dir, &token);
            return Ok(Reply::ok(json!({ "id": id, "token": token, "desktopConfig": desktop, "codeCommand": code, "view": view(&ctx, &w).await? })));
        }
        Action::Revoke => {
            let id = body.get("id").and_then(Value::as_str).filter(|i| super::tools::is_uuid(i)).ok_or_else(|| ApiError::message(400, "Connection not found."))?;
            let t = tokens::owner_of(&ctx, id).await?;
            let allowed = t.as_ref().is_some_and(|t| t.workspace_id == w.ws && (t.user_id == w.me || w.admin));
            if !allowed {
                return Ok(bad(404, "Connection not found."));
            }
            tokens::revoke(&ctx, id).await?;
        }
    }
    Ok(Reply::ok(view(&ctx, &w).await?))
}
