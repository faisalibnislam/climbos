//! Bluesky: the AT Protocol OAuth session a connection stores (apps/worker/src/bluesky.ts, which restores it with
//! @atproto/oauth-client-node) and the publisher (packages/social/src/publishers.ts blueskyPublisher).
//!
//! The session is the official client's saved session as the web app sealed it: `{ dpopJwk, authMethod, tokenSet }`.
//! Restoring it here does what the client does for a confidential client:
//! - reads the authorization server's metadata (`<iss>/.well-known/oauth-authorization-server`, its issuer checked);
//! - refreshes a token set that is about to expire: the account's DID document gives its PDS, the PDS's protected-
//!   resource metadata must name the same issuer, then the token endpoint gets a refresh grant with climbOS's signed
//!   client assertion (private_key_jwt, ES256, kid `climbos-bluesky-1`) and a DPoP proof; the rotated session is saved
//!   at once (`persist`);
//! - sends PDS requests with `Authorization: DPoP <token>` and a DPoP proof (ES256 over the session's own key, with
//!   `ath`), retrying once with the server's nonce on `use_dpop_nonce`, and once with a refreshed token on
//!   `invalid_token`.
//!
//! A refused refresh (`invalid_grant`) or a missing refresh token is a 401: the connection needs a reconnect.
//! Not ported: the client's random 0–30 s early-refresh jitter (one Mac posts at a time; the 10 s margin is kept) and
//! its caches across runs (each run reads the metadata again).

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use base64::Engine;
use ring::rand::SecureRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};

use super::super::http::HttpResponse;
use super::net::{download, enc, header, Net, PErr};
use super::publishers::{Published, UNKNOWN_POST_ID};
use super::text::{bluesky_facets, find_mentions, media_kind, rules, validate_post, Media};
use super::super::js;

pub const SIGNED_OUT: &str = "Bluesky signed climbOS out of this account. Reconnect it.";
pub const BLUESKY_OAUTH_KID: &str = "climbos-bluesky-1";
pub const BLUESKY_VIDEO_SERVICE: &str = "https://video.bsky.app";
const METADATA_PATH: &str = "/api/connections/bluesky/client-metadata.json";

fn b64url(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

fn unb64url(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

fn signed_out() -> PErr {
    PErr::publish(SIGNED_OUT, Some(401))
}

/// An ES256 key from a JWK with `d`, `x` and `y`.
pub fn key_from_jwk(jwk: &Value) -> Option<EcdsaKeyPair> {
    let part = |k: &str| jwk.get(k).and_then(Value::as_str).and_then(unb64url);
    let (d, x, y) = (part("d")?, part("x")?, part("y")?);
    let mut public = vec![4u8];
    public.extend_from_slice(&x);
    public.extend_from_slice(&y);
    EcdsaKeyPair::from_private_key_and_public_key(&ECDSA_P256_SHA256_FIXED_SIGNING, &d, &public, &ring::rand::SystemRandom::new()).ok()
}

/// `JoseKey.fromImportable`: a PKCS#8 PEM or a private JWK (as BLUESKY_OAUTH_PRIVATE_KEY holds it, `\n` written out).
pub fn import_key(raw: &str) -> Option<EcdsaKeyPair> {
    let raw = raw.replace("\\n", "\n");
    let t = raw.trim();
    if t.starts_with('{') {
        return key_from_jwk(&serde_json::from_str(t).ok()?);
    }
    let body: String = t.lines().filter(|l| !l.starts_with("-----")).collect::<Vec<_>>().join("");
    let der = base64::engine::general_purpose::STANDARD.decode(body.trim()).ok()?;
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &ring::rand::SystemRandom::new()).ok()
}

/// The public half as a bare JWK (what a DPoP proof carries).
pub fn public_jwk(key: &EcdsaKeyPair) -> Value {
    let p = key.public_key().as_ref();
    json!({ "kty": "EC", "crv": "P-256", "x": b64url(&p[1..33]), "y": b64url(&p[33..65]) })
}

fn random_id(n: usize) -> String {
    let mut b = vec![0u8; n];
    let _ = ring::rand::SystemRandom::new().fill(&mut b);
    b64url(&b)
}

/// A compact ES256 JWT.
pub fn jwt(key: &EcdsaKeyPair, header: &Value, payload: &Value) -> Result<String, PErr> {
    let input = format!("{}.{}", b64url(header.to_string().as_bytes()), b64url(payload.to_string().as_bytes()));
    let sig = key.sign(&ring::rand::SystemRandom::new(), input.as_bytes()).map_err(|_| PErr::Other("Couldn't sign a Bluesky request.".into()))?;
    Ok(format!("{input}.{}", b64url(sig.as_ref())))
}

/// climbOS's confidential client: APP_URL's metadata document and BLUESKY_OAUTH_PRIVATE_KEY.
pub struct ClientKey {
    pub client_id: String,
    pub key: EcdsaKeyPair,
}

impl ClientKey {
    /// worker config.ts: the key needs APP_URL set to a public https address with no path or port.
    pub fn from_env(app_url: Option<String>, private_key: Option<String>) -> Option<ClientKey> {
        let app = app_url?.trim_end_matches('/').to_string();
        let ok = regex::Regex::new(r"^https://[^/:]+$").unwrap().is_match(&app);
        if !ok {
            return None;
        }
        // bluesky-oauth.ts blueskyClientMetadata: a dotted host name, lower-cased.
        let host = regex::Regex::new(r"(?i)^https://([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)/?$").unwrap().captures(&app)?[1].to_lowercase();
        Some(ClientKey { client_id: format!("https://{host}{METADATA_PATH}"), key: import_key(&private_key?)? })
    }
}

pub type Persist = Arc<dyn Fn(Value) -> Pin<Box<dyn Future<Output = Result<(), PErr>> + Send>> + Send + Sync>;

/// A restored session: DPoP-bound requests to the account's PDS.
pub struct Session {
    pub did: String,
    pub handle: Option<String>,
    creds: Value,
    token_set: Mutex<Value>,
    dpop: EcdsaKeyPair,
    as_meta: Value,
    client: Arc<ClientKey>,
    nonces: Mutex<HashMap<String, String>>,
    persist: Persist,
    net: Net,
}

fn origin_of(u: &str) -> String {
    url::Url::parse(u).map(|u| u.origin().ascii_serialization()).unwrap_or_default()
}

/// RFC 9449's htu: the URL without its query and fragment.
fn htu(u: &str) -> &str {
    let end = [u.find('?'), u.find('#')].into_iter().flatten().min().unwrap_or(u.len());
    &u[..end]
}

impl Session {
    pub fn pds(&self) -> String {
        self.token_set.lock().unwrap()["aud"].as_str().unwrap_or("").to_string()
    }

    fn proof(&self, method: &str, url: &str, nonce: Option<&str>, access: Option<&str>) -> Result<String, PErr> {
        let mut payload = json!({ "iat": ((self.net.now)() / 1000.0).floor() as i64, "jti": random_id(12), "htm": method, "htu": htu(url) });
        if let Some(n) = nonce {
            payload["nonce"] = json!(n);
        }
        if let Some(a) = access {
            payload["ath"] = json!(b64url(ring::digest::digest(&ring::digest::SHA256, a.as_bytes()).as_ref()));
        }
        jwt(&self.dpop, &json!({ "alg": "ES256", "typ": "dpop+jwt", "jwk": public_jwk(&self.dpop) }), &payload)
    }

    /// fetch-dpop.ts `dpopFetchWrapper`: one request with a proof, and once more with the server's new nonce.
    async fn dpop_fetch(&self, method: &str, url: &str, headers: &[(&str, String)], body: &[u8], access: Option<&str>, auth_server: bool) -> Result<HttpResponse, PErr> {
        let origin = origin_of(url);
        let init_nonce = self.nonces.lock().unwrap().get(&origin).cloned();
        let send = |nonce: Option<String>| {
            let proof = self.proof(method, url, nonce.as_deref(), access);
            async move {
                let mut h: Vec<(&str, String)> = headers.to_vec();
                h.push(("dpop", proof?));
                self.net.fetch(method, url, &h, body.to_vec()).await
            }
        };
        let res = send(init_nonce.clone()).await?;
        let Some(next) = header(&res, "dpop-nonce").map(String::from).filter(|n| Some(n) != init_nonce.as_ref()) else { return Ok(res) };
        self.nonces.lock().unwrap().insert(origin.clone(), next.clone());
        let retry = if auth_server {
            res.status == 400 && res.json().and_then(|j| j.get("error").and_then(Value::as_str).map(String::from)).as_deref() == Some("use_dpop_nonce")
        } else {
            res.status == 401 && header(&res, "www-authenticate").is_some_and(|w| w.starts_with("DPoP") && w.contains("error=\"use_dpop_nonce\""))
        };
        if !retry {
            return Ok(res);
        }
        let again = send(Some(next)).await?;
        if let Some(n) = header(&again, "dpop-nonce").filter(|n| Some(&n.to_string()) != init_nonce.as_ref()) {
            self.nonces.lock().unwrap().insert(origin, n.to_string());
        }
        Ok(again)
    }

    /// session-getter.ts isStale: expiring within 10 seconds.
    fn stale(&self) -> bool {
        let ts = self.token_set.lock().unwrap();
        ts.get("expires_at").and_then(Value::as_str).and_then(super::super::commerce::rules::parse_ms).is_some_and(|e| e < (self.net.now)() + 10_000.0)
    }

    /// oauth-server-agent.ts `refresh`, then the session saved (it rotates the refresh token).
    async fn refresh(&self) -> Result<(), PErr> {
        let ts = self.token_set.lock().unwrap().clone();
        let Some(refresh_token) = ts.get("refresh_token").and_then(Value::as_str).filter(|t| !t.is_empty()).map(String::from) else { return Err(signed_out()) };
        let iss = ts["iss"].as_str().unwrap_or("").to_string();
        let aud = verify_issuer(&self.net, &self.did, &iss).await?;
        let endpoint = self.as_meta["token_endpoint"].as_str().ok_or_else(|| PErr::Other("No token endpoint available".into()))?.to_string();
        let now = (self.net.now)();
        let mut params: Vec<(&str, Option<String>)> = vec![("grant_type", Some("refresh_token".into())), ("refresh_token", Some(refresh_token))];
        params.extend(client_auth(&self.client, &self.creds, &self.as_meta, now)?);
        let body = url_search_params(&params);
        let res = self.dpop_fetch("POST", &endpoint, &[("content-type", "application/x-www-form-urlencoded".into())], body.as_bytes(), None, true).await?;
        let j = res.json();
        if !res.ok() {
            let error = j.as_ref().and_then(|j| j.get("error")).and_then(Value::as_str).unwrap_or("").to_string();
            if res.status == 400 && error == "invalid_grant" {
                return Err(signed_out());
            }
            return Err(PErr::Other(format!("Bluesky's sign-in server said no ({}{}).", res.status, if error.is_empty() { String::new() } else { format!(" {error}") })));
        }
        let t = j.ok_or_else(|| PErr::Other("Bluesky's sign-in server answered without JSON.".into()))?;
        if t.get("sub").and_then(Value::as_str) != Some(self.did.as_str()) || t.get("access_token").and_then(Value::as_str).is_none() {
            return Err(PErr::Other("Token set sub mismatch".into()));
        }
        let mut next = json!({
            "aud": aud, "sub": self.did, "iss": iss, "scope": t["scope"], "access_token": t["access_token"], "token_type": t["token_type"],
        });
        if let Some(r) = t.get("refresh_token").filter(|r| !r.is_null()) {
            next["refresh_token"] = r.clone();
        }
        if let Some(e) = t.get("expires_in").and_then(Value::as_f64) {
            next["expires_at"] = json!(js::iso(now + e * 1000.0));
        }
        let mut saved = self.creds.clone();
        saved["session"]["tokenSet"] = next.clone();
        (self.persist)(saved).await?;
        *self.token_set.lock().unwrap() = next;
        Ok(())
    }

    /// oauth-session.ts `fetchHandler`: `path` is "/xrpc/<method>[?query]".
    pub async fn xrpc(&self, method: &str, path: &str, headers: &[(&str, String)], body: &[u8]) -> Result<HttpResponse, PErr> {
        if self.stale() {
            self.refresh().await?;
        }
        let call = |ts: Value| async move {
            let base = url::Url::parse(ts["aud"].as_str().unwrap_or("")).map_err(|_| PErr::Other("The Bluesky session has no PDS.".into()))?;
            let url = base.join(path).map_err(|e| PErr::Other(e.to_string()))?.to_string();
            let access = ts["access_token"].as_str().unwrap_or("").to_string();
            let mut h: Vec<(&str, String)> = headers.to_vec();
            h.push(("authorization", format!("{} {access}", ts["token_type"].as_str().unwrap_or("DPoP"))));
            self.dpop_fetch(method, &url, &h, body, Some(&access), false).await
        };
        let ts = self.token_set.lock().unwrap().clone();
        let first = call(ts).await?;
        if !invalid_token(&first) {
            return Ok(first);
        }
        if self.refresh().await.is_err() {
            return Ok(first);
        }
        let ts = self.token_set.lock().unwrap().clone();
        call(ts).await
    }
}

fn invalid_token(res: &HttpResponse) -> bool {
    res.status == 401 && header(res, "www-authenticate").is_some_and(|w| (w.starts_with("Bearer ") || w.starts_with("DPoP ")) && w.contains("error=\"invalid_token\""))
}

/// `new URLSearchParams(entries).toString()`.
fn url_search_params(params: &[(&str, Option<String>)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in params {
        if let Some(v) = v {
            s.append_pair(k, v);
        }
    }
    s.finish()
}

/// oauth-client-auth.ts `createClientCredentialsFactory`.
fn client_auth(client: &ClientKey, creds: &Value, meta: &Value, now: f64) -> Result<Vec<(&'static str, Option<String>)>, PErr> {
    let method = creds["session"]["authMethod"]["method"].as_str().unwrap_or("private_key_jwt");
    let supported = meta["token_endpoint_auth_methods_supported"].as_array().cloned().unwrap_or_default();
    if !supported.iter().any(|m| m.as_str() == Some(method)) {
        return Err(PErr::Other(format!("Client authentication method \"{method}\" no longer supported")));
    }
    if method == "none" {
        return Ok(vec![("client_id", Some(client.client_id.clone()))]);
    }
    let kid = creds["session"]["authMethod"]["kid"].as_str().unwrap_or(BLUESKY_OAUTH_KID);
    if kid != BLUESKY_OAUTH_KID {
        return Err(PErr::Other("Failed to load private key".into()));
    }
    let iat = (now / 1000.0).floor() as i64;
    let assertion = jwt(
        &client.key,
        &json!({ "alg": "ES256", "kid": kid }),
        &json!({ "iss": client.client_id, "sub": client.client_id, "aud": meta["issuer"], "jti": random_id(16), "iat": iat, "exp": iat + 60 }),
    )?;
    Ok(vec![
        ("client_id", Some(client.client_id.clone())),
        ("client_assertion_type", Some("urn:ietf:params:oauth:client-assertion-type:jwt-bearer".into())),
        ("client_assertion", Some(assertion)),
    ])
}

async fn get_json(net: &Net, url: &str) -> Result<Value, PErr> {
    let res = net.get(url, &[("accept", "application/json".into())]).await?;
    if !res.ok() {
        return Err(PErr::Other(format!("Couldn't read {} ({}).", url, res.status)));
    }
    res.json().ok_or_else(|| PErr::Other(format!("{url} didn't answer with JSON.")))
}

/// The authorization server's metadata, its issuer checked.
async fn server_metadata(net: &Net, iss: &str) -> Result<Value, PErr> {
    let meta = get_json(net, &format!("{}/.well-known/oauth-authorization-server", iss.trim_end_matches('/'))).await?;
    if meta.get("issuer").and_then(Value::as_str) != Some(iss) {
        return Err(PErr::Other("Bluesky's sign-in server isn't the one this account signed in with.".into()));
    }
    Ok(meta)
}

/// oauth-server-agent.ts `verifyIssuer`: the DID's PDS must name `iss` as its authorization server. Returns the PDS.
async fn verify_issuer(net: &Net, did: &str, iss: &str) -> Result<String, PErr> {
    let doc_url = if let Some(host) = did.strip_prefix("did:web:") {
        format!("https://{}/.well-known/did.json", host.replace("%3A", ":"))
    } else if did.starts_with("did:plc:") {
        format!("https://plc.directory/{}", enc(did))
    } else {
        return Err(PErr::Other("Bluesky accounts are did:plc or did:web.".into()));
    };
    let doc = get_json(net, &doc_url).await?;
    let pds = doc["service"]
        .as_array()
        .and_then(|a| a.iter().find(|s| s["id"].as_str().is_some_and(|i| i.ends_with("#atproto_pds")) && s["type"] == "AtprotoPersonalDataServer"))
        .and_then(|s| s["serviceEndpoint"].as_str())
        .ok_or_else(|| PErr::Other("The account has no PDS.".into()))?
        .to_string();
    let rs = get_json(net, &format!("{}/.well-known/oauth-protected-resource", pds.trim_end_matches('/'))).await?;
    let issuer = rs["authorization_servers"].as_array().and_then(|a| a.first()).and_then(Value::as_str).unwrap_or("");
    if issuer != iss {
        return Err(PErr::Other("Issuer mismatch".into()));
    }
    Ok(url::Url::parse(&pds).map(|u| u.to_string()).unwrap_or(pds))
}

/// bluesky.ts `makeBlueskyOpener`'s opener: restores the stored session (refreshing it when due).
pub async fn open(net: &Net, client: Arc<ClientKey>, creds: &Value, persist: Persist) -> Result<Session, PErr> {
    let did = creds["did"].as_str().unwrap_or("").to_string();
    let session = &creds["session"];
    let ts = session["tokenSet"].clone();
    if ts["sub"].as_str() != Some(did.as_str()) {
        return Err(signed_out());
    }
    let dpop = key_from_jwk(&session["dpopJwk"]).ok_or_else(signed_out)?;
    let as_meta = server_metadata(net, ts["iss"].as_str().unwrap_or("")).await?;
    let s = Session {
        handle: creds["handle"].as_str().filter(|h| !h.is_empty()).map(String::from),
        did,
        creds: creds.clone(),
        token_set: Mutex::new(ts),
        dpop,
        as_meta,
        client,
        nonces: Mutex::new(HashMap::new()),
        persist,
        net: net.clone(),
    };
    if s.stale() {
        s.refresh().await?;
    }
    Ok(s)
}

// ---------------------------------------------------------------- the publisher

/// publishers.ts blueskyPublisher's `send`: one PDS request; a PublishError for a non-2xx answer.
async fn send(s: &Session, method: &str, path: &str, headers: &[(&str, String)], body: &[u8]) -> Result<HttpResponse, PErr> {
    let res = s.xrpc(method, &format!("/xrpc/{path}"), headers, body).await?;
    if !res.ok() {
        let detail = res.json().and_then(|b| b.get("message").and_then(Value::as_str).or_else(|| b.get("error").and_then(Value::as_str)).map(String::from)).unwrap_or_default();
        let why = if res.status == 401 {
            SIGNED_OUT.to_string()
        } else {
            format!("Bluesky said no ({}){}", res.status, if detail.is_empty() { ".".to_string() } else { format!(": {detail}") })
        };
        return Err(PErr::publish(why, Some(res.status)));
    }
    Ok(res)
}

async fn call(s: &Session, method: &str, path: &str, headers: &[(&str, String)], body: &[u8]) -> Result<Value, PErr> {
    send(s, method, path, headers, body).await?.json().ok_or_else(|| PErr::Other("Bluesky's answer wasn't JSON.".into()))
}

fn pds_host(pds: &str) -> String {
    let re = regex::Regex::new(r"(?i)^https?://").unwrap();
    let h = re.replace(pds, "").into_owned();
    h.split('/').next().unwrap_or("").to_string()
}

fn aspect(m: &Media) -> Option<Value> {
    let (w, h) = (m.width.filter(|w| *w != 0.0)?, m.height.filter(|h| *h != 0.0)?);
    Some(json!({ "width": super::super::ads::rules::js_round(w) as i64, "height": super::super::ads::rules::js_round(h) as i64 }))
}

pub async fn publish(s: &Session, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    let errors: Vec<String> = validate_post(text, "bluesky", media).into_iter().filter(|p| p.error).map(|p| p.message).collect();
    if !errors.is_empty() {
        return Err(PErr::publish(errors.join(" "), None));
    }
    let profile = s.handle.clone().unwrap_or_else(|| s.did.clone());
    let r = rules("bluesky");
    let mut embed: Option<Value> = None;
    if let Some(video) = media.iter().find(|m| media_kind(m) == "video") {
        let (bytes, _) = download(net, "Bluesky", &video.url, r.video.max_bytes.unwrap_or(0.0), "video", "image/jpeg").await?;
        let host = pds_host(&s.pds());
        let exp = ((net.now)() / 1000.0).floor() as i64 + 30 * 60;
        let token = call(s, "GET", &format!("com.atproto.server.getServiceAuth?aud={}&lxm=com.atproto.repo.uploadBlob&exp={exp}", enc(&format!("did:web:{host}"))), &[], &[]).await?;
        let up = net
            .fetch(
                "POST",
                &format!("{BLUESKY_VIDEO_SERVICE}/xrpc/app.bsky.video.uploadVideo?did={}&name={}", enc(&s.did), enc(&format!("video-{exp}.mp4"))),
                &[("authorization", format!("Bearer {}", token["token"].as_str().unwrap_or("undefined"))), ("content-type", "video/mp4".into())],
                bytes,
            )
            .await?;
        let up_body = up.json().unwrap_or(json!({}));
        let mut job = up_body.get("jobStatus").cloned().unwrap_or(json!({}));
        let has = |j: &Value, k: &str| j.get(k).is_some_and(|v| !v.is_null() && v != &json!(""));
        if !up.ok() && !has(&job, "jobId") && !has(&job, "blob") {
            return Err(PErr::publish(format!("Bluesky didn't take the video ({}).", up.status), Some(up.status)));
        }
        let mut i = 0;
        while !has(&job, "blob") && i < 180 {
            if job["state"] == "JOB_STATE_FAILED" {
                let why = job["error"].as_str().filter(|e| !e.is_empty()).map(|e| format!(": {e}")).unwrap_or_else(|| ".".into());
                return Err(PErr::publish(format!("Bluesky couldn't process the video{why}"), None));
            }
            let Some(job_id) = job["jobId"].as_str().filter(|j| !j.is_empty()).map(String::from) else {
                return Err(PErr::publish("Bluesky didn't say how the video upload went.", None));
            };
            (net.sleep)(2000).await;
            let res = net.get(&format!("{BLUESKY_VIDEO_SERVICE}/xrpc/app.bsky.video.getJobStatus?jobId={}", enc(&job_id)), &[]).await?;
            if let Some(body) = res.json().and_then(|b| b.get("jobStatus").cloned()).filter(Value::is_object) {
                let mut next = body;
                if !has(&next, "jobId") {
                    next["jobId"] = json!(job_id);
                }
                job = next;
            }
            i += 1;
        }
        if !has(&job, "blob") {
            return Err(PErr::publish("Bluesky is still processing the video. It will be tried again.", None));
        }
        let mut e = json!({ "$type": "app.bsky.embed.video", "video": job["blob"] });
        if let Some(alt) = video.alt_text.as_ref().filter(|a| !a.is_empty()) {
            e["alt"] = json!(alt);
        }
        if let Some(a) = aspect(video) {
            e["aspectRatio"] = a;
        }
        embed = Some(e);
    } else if !media.is_empty() {
        let mut images = Vec::new();
        for m in media {
            let (bytes, kind) = download(net, "Bluesky", &m.url, r.image.max_bytes.unwrap_or(0.0), "image", m.mime.as_deref().unwrap_or("image/jpeg")).await?;
            let uploaded = call(s, "POST", "com.atproto.repo.uploadBlob", &[("content-type", kind)], &bytes).await?;
            let mut img = json!({ "alt": m.alt_text.clone().unwrap_or_default(), "image": uploaded.get("blob").cloned().unwrap_or(Value::Null) });
            if let Some(a) = aspect(m) {
                img["aspectRatio"] = a;
            }
            images.push(img);
        }
        embed = Some(json!({ "$type": "app.bsky.embed.images", "images": images }));
    }

    // Mentions become facets only for handles (domains) the PDS resolves to a DID.
    let mut mentions = Vec::new();
    for m in find_mentions(text) {
        let handle = m.value[1..].to_string();
        if !handle.contains('.') {
            continue;
        }
        let did = call(s, "GET", &format!("com.atproto.identity.resolveHandle?handle={}", enc(&handle)), &[], &[]).await.ok().and_then(|r| r["did"].as_str().filter(|d| !d.is_empty()).map(String::from));
        if let Some(did) = did {
            mentions.push((m, did));
        }
    }
    let facets = bluesky_facets(text, &mentions);
    let mut record = json!({ "$type": "app.bsky.feed.post", "text": text, "createdAt": js::iso((net.now)()) });
    if !facets.is_empty() {
        record["facets"] = json!(facets);
    }
    if let Some(e) = embed {
        record["embed"] = e;
    }
    let res = send(s, "POST", "com.atproto.repo.createRecord", &[("content-type", "application/json".into())], json!({ "repo": s.did, "collection": "app.bsky.feed.post", "record": record }).to_string().as_bytes()).await?;
    let uri = res.json().and_then(|c| c.get("uri").and_then(Value::as_str).filter(|u| !u.is_empty()).map(String::from));
    let Some(uri) = uri else { return Ok(Published { id: UNKNOWN_POST_ID.into(), url: Some(format!("https://bsky.app/profile/{profile}")), id_unknown: true }) };
    let rkey = uri.rsplit('/').next().filter(|k| !k.is_empty()).map(String::from);
    Ok(Published { url: rkey.map(|k| format!("https://bsky.app/profile/{profile}/post/{k}")), id: uri, id_unknown: false })
}
