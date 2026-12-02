//! publish_due_posts (apps/worker/src/tasks/publish-posts.ts): runs every minute on the "publish" queue. Claims one
//! scheduled post at a time whose approved time has come (claim_due_post: a lease and a token), then per channel:
//!   begin_post_channel   checks this run still holds the post (and it is still approved), writes a 'publishing' row
//!                        and renews the lease, before any network call;
//!   publish              through the @climbos/social port (publishers.rs, bluesky.rs) with the workspace's account;
//!   record_post_channel  records the channel's result straight away.
//! A channel left 'publishing' by a run that stopped part-way may be live, so it is never posted again by itself.
//! finish_post settles the post once its channels are done. A network that took the post but returned no id counts
//! as published (id "unknown"), never failed. No connected account, or no CONNECTIONS_KEY, is a dry run: the channel
//! is skipped ("not connected") and nothing is sent; Bluesky also needs BLUESKY_OAUTH_PRIVATE_KEY and a public https
//! APP_URL.
//!
//! Uploaded files ("storage:ws/<workspace>/<file>") get a signed link from Storage (SUPABASE_URL and
//! SUPABASE_SECRET_KEY: on the Mac the gateway's local Storage answers /storage/v1/object/sign, gateway/storage.rs),
//! the same request the worker makes. Secrets are opened only in memory; nothing logs a token or the post text.

pub mod bluesky;
pub mod net;
pub mod publishers;
pub mod text;

use std::sync::Arc;

use serde_json::{json, Value};

use super::ads::rules::redact_string;
use super::{TaskCtx, TaskFuture, TaskResult};
use net::{enc, Net, PErr};
use publishers::{Published, RefreshClients, UNKNOWN_POST_ID};
use text::{is_network, Media};

const MEDIA_BUCKET: &str = "content-media";
const SIGNED_LINK_SECONDS: i64 = 6 * 60 * 60;
const LEASE: &str = "15 minutes";
pub const UNKNOWN_ID_NOTE: &str = "The network accepted the post but didn't say which one it created, so there's no link to it.";
const NOT_CONNECTED: &str = "not connected";
const MAX_ITEMS: usize = 10;

/// What the task reads from the worker's environment (config.ts readSocial).
#[derive(Clone)]
pub struct Deps {
    pub key: Option<[u8; 32]>,
    pub refresh: RefreshClients,
    /// (SUPABASE_URL, SUPABASE_SECRET_KEY)
    pub storage: Option<(String, String)>,
    pub bluesky: Option<Arc<bluesky::ClientKey>>,
    pub net: Net,
    pub max_items: usize,
}

impl Deps {
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        let e = |k: &str| ctx.env.get(k);
        let pair = |a: &str, b: &str| match (e(a), e(b)) {
            (Some(x), Some(y)) => Some((x, y)),
            _ => None,
        };
        let storage = match (e("SUPABASE_URL"), e("SUPABASE_SECRET_KEY")) {
            (Some(u), Some(k)) if regex::Regex::new(r"^https?://[^/]+").unwrap().is_match(&u) => Some((u, k)),
            _ => None,
        };
        Deps {
            key: e("CONNECTIONS_KEY").and_then(|k| crate::api::secrets::parse_key(&k)),
            refresh: RefreshClients { x: pair("X_CLIENT_ID", "X_CLIENT_SECRET"), linkedin: pair("LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET") },
            storage,
            bluesky: bluesky::ClientKey::from_env(e("APP_URL"), e("BLUESKY_OAUTH_PRIVATE_KEY")).map(Arc::new),
            net: Net {
                http: ctx.http.clone(),
                now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64),
                sleep: Arc::new(|ms| Box::pin(async move { tokio::time::sleep(std::time::Duration::from_millis(ms)).await })),
            },
            max_items: MAX_ITEMS,
        }
    }
}

/// One claimed post (claim_due_post's row).
#[derive(Clone)]
struct Claimed {
    content_id: String,
    workspace_id: String,
    channels: Vec<String>,
    texts: Value,
    media_urls: Vec<String>,
    media_alt: Vec<Option<String>>,
    done_networks: Vec<String>,
    claim_token: String,
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

impl Claimed {
    fn from_row(r: &Value) -> Self {
        Claimed {
            content_id: r["content_id"].as_str().unwrap_or("").into(),
            workspace_id: r["workspace_id"].as_str().unwrap_or("").into(),
            channels: strs(&r["channels"]),
            texts: r["texts"].clone(),
            media_urls: strs(&r["media_urls"]),
            media_alt: r["media_alt"].as_array().map(|a| a.iter().map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            done_networks: strs(&r["done_networks"]),
            claim_token: r["claim_token"].as_str().unwrap_or("").into(),
        }
    }
}

/// A channel's outcome, as record_post_channel takes it.
#[derive(Debug, Clone, PartialEq)]
pub struct ChannelResult {
    pub network: String,
    pub status: &'static str,
    pub post_id: Option<String>,
    pub url: Option<String>,
    pub error: Option<String>,
    pub connection_id: Option<String>,
}

impl ChannelResult {
    fn new(network: &str, status: &'static str, error: Option<&str>, connection_id: Option<&str>) -> Self {
        ChannelResult { network: network.into(), status, post_id: None, url: None, error: error.map(String::from), connection_id: connection_id.map(String::from) }
    }
    pub fn to_json(&self) -> Value {
        let mut o = json!({ "network": self.network, "status": self.status });
        for (k, v) in [("post_id", &self.post_id), ("url", &self.url), ("error", &self.error), ("connection_id", &self.connection_id)] {
            if let Some(v) = v {
                o[k] = json!(v);
            }
        }
        o
    }
}

/// publish-posts.ts `errorText`: shown to people, never with a token in it.
fn error_text(e: &PErr) -> String {
    net::cut300(&redact_string(&e.message()))
}

async fn service_rows(ctx: &TaskCtx, sql: &str, params: &[Value]) -> Result<Vec<Value>, PErr> {
    let mut q = ctx.db.as_service().await?;
    let rows = q.query(sql, params).await?;
    q.commit().await?;
    Ok(rows)
}

async fn mark_connection(ctx: &TaskCtx, ws: &str, id: &str, why: &str) -> Result<(), PErr> {
    service_rows(ctx, "update public.connections set status = 'error', last_error = left($3, 300), updated_at = now() where id = $1 and workspace_id = $2", &[json!(id), json!(ws), json!(why)]).await.map(|_| ())
}

async fn save_secret(ctx: &TaskCtx, ws: &str, id: &str, sealed: &str) -> Result<(), PErr> {
    service_rows(ctx, "update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", &[json!(id), json!(ws), json!(sealed)]).await.map(|_| ())
}

/// A signed link to an uploaded file, through the Storage API (as storage-js does it).
async fn signed_url(deps: &Deps, path: &str) -> Result<String, PErr> {
    let Some((url, key)) = &deps.storage else {
        return Err(PErr::Other("Uploaded files can't be posted yet: the worker has no SUPABASE_URL and SUPABASE_SECRET_KEY.".into()));
    };
    let base = url.trim_end_matches('/');
    let object = path.split('/').map(enc).collect::<Vec<_>>().join("/");
    let res = deps
        .net
        .fetch(
            "POST",
            &format!("{base}/storage/v1/object/sign/{MEDIA_BUCKET}/{object}"),
            &[("apikey", key.clone()), ("authorization", format!("Bearer {key}")), ("content-type", "application/json".into())],
            json!({ "expiresIn": SIGNED_LINK_SECONDS }).to_string().into_bytes(),
        )
        .await?;
    let signed = if res.ok() { res.json().and_then(|b| b.get("signedURL").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from)) } else { None };
    let Some(signed) = signed else { return Err(PErr::Other(format!("An uploaded file couldn't be read from storage ({}). It may have been deleted.", res.status))) };
    Ok(format!("{base}/storage/v1{}{signed}", if signed.starts_with('/') { "" } else { "/" }))
}

/// The post's media for the publishers: signed links for uploads, plus alt text and file details.
async fn load_media(ctx: &TaskCtx, deps: &Deps, item: &Claimed) -> Result<Vec<Media>, PErr> {
    if item.media_urls.is_empty() {
        return Ok(vec![]);
    }
    let rows = service_rows(ctx, "select media_meta from public.content_items where id = $1", &[json!(item.content_id)]).await?;
    let metas = rows.first().and_then(|r| r.get("media_meta")).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut out = Vec::new();
    for (i, r) in item.media_urls.iter().enumerate() {
        let m = metas.get(i).cloned().unwrap_or(json!({}));
        let url = match r.strip_prefix("storage:") {
            Some(p) => signed_url(deps, p).await?,
            None => r.clone(),
        };
        let n = |k: &str| m.get(k).and_then(Value::as_f64);
        out.push(Media {
            url,
            alt_text: item.media_alt.get(i).cloned().flatten().filter(|a| !a.is_empty()),
            kind: m.get("kind").and_then(Value::as_str).filter(|k| *k == "image" || *k == "video").map(String::from),
            mime: m.get("mime").and_then(Value::as_str).map(String::from),
            bytes: n("bytes"),
            duration_seconds: n("duration_seconds"),
            width: n("width"),
            height: n("height"),
        });
    }
    Ok(out)
}

/// The publisher for the stored credentials (publishers.ts publisherFromCredentials).
async fn publish_with(ctx: &TaskCtx, deps: &Deps, (item, conn_id, key): (&Claimed, &str, [u8; 32]), creds: &Value, text: &str, media: &[Media]) -> Result<Published, PErr> {
    let network = creds["network"].as_str().unwrap_or("");
    match network {
        "bluesky" => {
            let Some(client) = deps.bluesky.clone() else { return Err(PErr::not_connected("bluesky")) };
            // The session's refresh token rotates on every refresh: save the new one at once.
            let (db, ws, id) = (ctx.db.clone(), item.workspace_id.clone(), conn_id.to_string());
            let persist: bluesky::Persist = Arc::new(move |next: Value| {
                let (db, ws, id) = (db.clone(), ws.clone(), id.clone());
                Box::pin(async move {
                    let sealed = crate::api::secrets::seal(&next.to_string(), &key, None).map_err(PErr::Other)?;
                    let mut q = db.as_service().await?;
                    q.query("update public.connections set secret_ciphertext = $3, updated_at = now() where id = $1 and workspace_id = $2", &[json!(id), json!(ws), json!(sealed)]).await?;
                    q.commit().await?;
                    Ok(())
                })
            });
            let session = bluesky::open(&deps.net, client, creds, persist).await?;
            bluesky::publish(&session, &deps.net, text, media).await
        }
        "linkedin" => publishers::linkedin(creds, &deps.net, text, media).await,
        "x" => publishers::x(creds, &deps.net, text, media).await,
        "facebook" => publishers::facebook(creds, &deps.net, text, media).await,
        "instagram" => publishers::instagram(creds, &deps.net, text, media).await,
        _ => publishers::threads(creds, &deps.net, text, media).await,
    }
}

async fn publish_channel(ctx: &TaskCtx, deps: &Deps, item: &Claimed, network: &str, media_cache: &mut Option<Result<Vec<Media>, PErr>>) -> Result<ChannelResult, PErr> {
    if !is_network(network) {
        return Ok(ChannelResult::new(network, "failed", Some("Unknown network."), None));
    }
    let Some(key) = deps.key else { return Ok(ChannelResult::new(network, "skipped", Some(NOT_CONNECTED), None)) };
    let rows = service_rows(
        ctx,
        "select id, secret_ciphertext from public.connections
         where workspace_id = $1 and provider = $2 and status = 'connected' and secret_ciphertext is not null
         order by coalesce((settings ->> 'primary')::boolean, false) desc, updated_at desc
         limit 1",
        &[json!(item.workspace_id), json!(publishers::provider_for(network))],
    )
    .await?;
    let Some(conn) = rows.first() else { return Ok(ChannelResult::new(network, "skipped", Some(NOT_CONNECTED), None)) };
    let conn_id = conn["id"].as_str().unwrap_or("").to_string();
    let cid = Some(conn_id.as_str());

    let creds = crate::api::secrets::open(conn["secret_ciphertext"].as_str().unwrap_or(""), &key, None).map_err(PErr::Other).and_then(|plain| publishers::parse_credentials(network, &plain));
    let mut creds = match creds {
        Ok(c) => c,
        Err(_) => {
            let why = "The stored connection couldn't be read. Reconnect the account.";
            mark_connection(ctx, &item.workspace_id, &conn_id, why).await?;
            return Ok(ChannelResult::new(network, "failed", Some(why), cid));
        }
    };

    let r: Result<Published, PErr> = async {
        if let Some(fresh) = publishers::refresh_credentials(&creds, &deps.refresh, &deps.net).await? {
            // Save straight away: X rotates refresh tokens, so the old one is now dead.
            let sealed = crate::api::secrets::seal(&fresh.to_string(), &key, None).map_err(PErr::Other)?;
            save_secret(ctx, &item.workspace_id, &conn_id, &sealed).await?;
            creds = fresh;
        }
        let text = text::adapt_post(item.texts.get(network).and_then(Value::as_str).unwrap_or(""), network).0;
        // Signed once per post, only when a channel actually posts.
        if media_cache.is_none() {
            *media_cache = Some(load_media(ctx, deps, item).await);
        }
        let media = media_cache.clone().unwrap()?;
        publish_with(ctx, deps, (item, &conn_id, key), &creds, &text, &media).await
    }
    .await;
    Ok(match r {
        Ok(out) if out.id_unknown || out.id.is_empty() => ChannelResult { network: network.into(), status: "published", post_id: Some(UNKNOWN_POST_ID.into()), url: out.url, error: Some(UNKNOWN_ID_NOTE.into()), connection_id: Some(conn_id) },
        Ok(out) => ChannelResult { network: network.into(), status: "published", post_id: Some(out.id), url: out.url, error: None, connection_id: Some(conn_id) },
        Err(PErr::NotConnected(_)) => ChannelResult::new(network, "skipped", Some(NOT_CONNECTED), cid),
        Err(e) => {
            if e.status() == Some(401) {
                if let PErr::Publish { message, .. } = &e {
                    mark_connection(ctx, &item.workspace_id, &conn_id, message).await?;
                }
            }
            ChannelResult::new(network, "failed", Some(&error_text(&e)), cid)
        }
    })
}

fn meta(item: &Claimed, extra: Value) -> Option<Value> {
    let mut m = json!({ "content_id": item.content_id, "workspace_id": item.workspace_id });
    if let (Some(o), Value::Object(e)) = (m.as_object_mut(), extra) {
        o.extend(e);
    }
    Some(m)
}

async fn publish_item(ctx: &TaskCtx, deps: &Deps, item: &Claimed) -> TaskResult {
    let mut media: Option<Result<Vec<Media>, PErr>> = None;
    for network in &item.channels {
        if item.done_networks.contains(network) {
            continue;
        }
        if ctx.stopping() {
            ctx.log.info("worker stopping; leaving the rest of this post for the next run", meta(item, json!({})));
            return Ok(());
        }
        let go = service_rows(ctx, "select public.begin_post_channel($1, $2, $3, $4::interval) as s", &[json!(item.content_id), json!(item.claim_token), json!(network), json!(LEASE)])
            .await
            .map_err(|e| super::TaskError(e.message()))?;
        let go = go.first().and_then(|r| r["s"].as_str()).unwrap_or("").to_string();
        if go == "lost" {
            ctx.log.warn("post changed or was taken over while posting; stopping", meta(item, json!({ "network": network })));
            return Ok(());
        }
        if go == "check" {
            ctx.log.warn("a run stopped while posting this channel; it needs a manual check", meta(item, json!({ "network": network })));
            continue;
        }
        if go != "go" {
            continue;
        }
        let r = publish_channel(ctx, deps, item, network, &mut media).await.map_err(|e| super::TaskError(e.message()))?;
        let mut line = json!({ "network": network, "status": r.status });
        if r.status == "failed" {
            line["error"] = json!(r.error);
        }
        if r.post_id.as_deref() == Some(UNKNOWN_POST_ID) {
            line["id_unknown"] = json!(true);
        }
        ctx.log.info("post channel", meta(item, line));
        if let Err(e) = service_rows(ctx, "select public.record_post_channel($1, $2::jsonb)", &[json!(item.content_id), json!(r.to_json().to_string())]).await {
            // The 'publishing' row stays, so this channel is never posted again by itself.
            ctx.log.error("could not record a channel's result", meta(item, json!({ "error": e.message(), "network": network, "status": r.status, "post_id": r.post_id })));
        }
    }
    match service_rows(ctx, "select public.finish_post($1, $2) as state", &[json!(item.content_id), json!(item.claim_token)]).await {
        Ok(rows) => ctx.log.info("post result", meta(item, json!({ "state": rows.first().and_then(|r| r.get("state")).cloned().unwrap_or(Value::Null) }))),
        Err(e) => ctx.log.warn("could not settle the post", meta(item, json!({ "error": e.message() }))),
    }
    Ok(())
}

pub fn publish_due_posts(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run(&ctx, &deps, &payload).await
    })
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, _payload: &Value) -> TaskResult {
    let mut n = 0;
    while n < deps.max_items && !ctx.stopping() {
        let rows = service_rows(ctx, "select * from public.claim_due_post($1::interval)", &[json!(LEASE)]).await.map_err(|e| super::TaskError(e.message()))?;
        let Some(row) = rows.first() else { break };
        publish_item(ctx, deps, &Claimed::from_row(row)).await?;
        n += 1;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
