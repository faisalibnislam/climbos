//! The runtime's endpoints on the app's API router (crate::api): Settings › Team, sign-out, the sync center, the sync
//! indicator and Admin › Devices answer here on `climbos://` once native PostgreSQL runs, the same as through the
//! background window's bridge.

use serde_json::Value;

use crate::api::{ApiError, Reply, Request, Router};
use crate::sync::center::Caller;

/// Every path the runtime answers (Admin › Devices' compute controls, `/__climbos/devices/compute`, are another slice's).
pub const PATHS: [&str; 22] = [
    "/__climbos/team",
    "/__climbos/team/invite",
    "/__climbos/team/role",
    "/__climbos/team/remove",
    "/__climbos/team/transfer",
    "/__climbos/team/demo-requests",
    "/__climbos/team/demo-requests/check",
    "/__climbos/team/demo-requests/decide",
    "/__climbos/session/signout",
    "/__climbos/sync",
    "/__climbos/sync/retry",
    "/__climbos/sync/status",
    "/__climbos/sync/items",
    "/__climbos/sync/now",
    "/__climbos/sync/retry-failed",
    "/__climbos/sync/pause",
    "/__climbos/sync/resume",
    "/__climbos/sync/diagnostics",
    "/__climbos/sync/shared-work/pause",
    "/__climbos/devices",
    "/__climbos/devices/sender",
    "/__climbos/devices/cloud-setup",
];

async fn answer(req: Request) -> Result<Reply, ApiError> {
    let Some(rt) = super::get() else { return Ok(Reply::message(503, "climbOS is still starting. Try again in a moment.")) };
    let body = if req.method == "GET" { Value::Null } else { req.json()? };
    let caller = Caller { role: req.caller.role.name().to_string(), claims: req.caller.claims.clone() };
    Ok(match rt.local_api(&req.method, &req.path, &body, &caller).await {
        Some((status, body)) => Reply::json(status, body),
        None => Reply::message(404, "Not found."),
    })
}

/// Registers the endpoints.
pub fn register(r: &mut Router) {
    for p in PATHS {
        r.any(p, answer);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::tests::{block, ctx_with, person, req, scratch};

    #[test]
    fn the_runtimes_paths_are_routed_here_and_others_are_not() {
        let mut r = Router::new();
        register(&mut r);
        for p in PATHS {
            assert!(r.find("POST", p).is_some(), "{p}");
        }
        // Admin › Devices' compute controls belong to another slice.
        assert!(r.find("GET", "/__climbos/devices/compute").is_none());
        // Before the runtime has started (here: never), a plain "still starting".
        let ctx = ctx_with(&scratch("rt-routes"), None);
        let reply = block(r.answer(req(&ctx, "GET", "/__climbos/sync/status", "", person())));
        assert_eq!(reply.status, 503);
    }
}
