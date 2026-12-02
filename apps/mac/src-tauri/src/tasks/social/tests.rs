//! Parity with @climbos/social (fixtures/social.json), and publish_due_posts on a temporary native cluster against
//! fake networks: a fake Bluesky (authorization server, PLC directory, PDS checking every DPoP proof), X, and Storage.
//! Nothing is posted anywhere.

use std::sync::{Arc, Mutex};

use base64::Engine;
use ring::signature::{EcdsaKeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpRequest, HttpResponse};
use super::super::testkit::{workspace, Kit};
use super::net::{scrub_tokens, Net};
use super::text::*;
use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/social.json")).unwrap()
}

fn spans(v: Vec<Span>) -> Value {
    Value::Array(v.iter().map(Span::to_json).collect())
}

#[test]
fn text_rules_match_the_typescript() {
    let f = fixture();
    let each = |name: &str, check: &dyn Fn(&Value) -> Value| {
        let cases = f[name].as_array().unwrap_or_else(|| panic!("{name}"));
        assert!(!cases.is_empty(), "{name}");
        for c in cases {
            assert_eq!(check(&c["in"]), c["out"], "{name}({})", c["in"]);
        }
    };
    let media = |v: &Value| -> Vec<Media> { v.as_array().unwrap().iter().map(Media::from_json).collect() };
    each("findLinks", &|i| spans(find_links(i.as_str().unwrap())));
    each("findHashtags", &|i| spans(find_hashtags(i.as_str().unwrap())));
    each("findMentions", &|i| spans(find_mentions(i.as_str().unwrap())));
    each("countLength", &|i| json!(count_length(i[0].as_str().unwrap(), i[1].as_str().unwrap())));
    each("validatePost", &|i| Value::Array(validate_post(i[0].as_str().unwrap(), i[1].as_str().unwrap(), &media(&i[2])).iter().map(Problem::to_json).collect()));
    each("adaptPost", &|i| {
        let (text, trimmed) = adapt_post(i[0].as_str().unwrap(), i[1].as_str().unwrap());
        json!({ "text": text, "trimmed": trimmed })
    });
    each("blueskyFacets", &|i| Value::Array(bluesky_facets(i.as_str().unwrap(), &[])));
    each("linkedinCommentary", &|i| json!(linkedin_commentary(i.as_str().unwrap())));
    each("scrubTokens", &|i| json!(scrub_tokens(i.as_str().unwrap())));
    each("mediaKind", &|i| json!(media_kind(&Media::from_json(i))));
    each("parseCredentials", &|i| match publishers::parse_credentials(i[0].as_str().unwrap(), i[1].as_str().unwrap()) {
        Ok(v) => v,
        Err(e) => json!({ "error": e.message() }),
    });
}

// ---------------------------------------------------------------- keys and proofs

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
const DID: &str = "did:plc:abc123";
const NOW: &str = "2026-12-01T12:00:00Z";

fn now_ms() -> f64 {
    chrono::DateTime::parse_from_rfc3339(NOW).unwrap().timestamp_millis() as f64
}

fn b64u(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

/// A new P-256 key: (PKCS#8 PEM with its line breaks written as `\n`, private JWK).
fn new_key() -> (String, Value) {
    let rng = ring::rand::SystemRandom::new();
    let doc = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
    let der = doc.as_ref();
    let at = der.windows(5).position(|w| w == [0x02, 0x01, 0x01, 0x04, 0x20]).unwrap() + 5;
    let d = &der[at..at + 32];
    let public = &der[der.len() - 65..];
    let pem = format!("-----BEGIN PRIVATE KEY-----\\n{}\\n-----END PRIVATE KEY-----", base64::engine::general_purpose::STANDARD.encode(der));
    (pem, json!({ "kty": "EC", "crv": "P-256", "d": b64u(d), "x": b64u(&public[1..33]), "y": b64u(&public[33..65]) }))
}

/// A JWT's header and claims, its ES256 signature checked against `jwk`.
fn verify_jwt(token: &str, jwk: &Value) -> (Value, Value) {
    let parts: Vec<&str> = token.split('.').collect();
    let dec = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).unwrap();
    let header: Value = serde_json::from_slice(&dec(parts[0])).unwrap();
    let claims: Value = serde_json::from_slice(&dec(parts[1])).unwrap();
    let mut public = vec![4u8];
    public.extend(dec(jwk["x"].as_str().unwrap()));
    public.extend(dec(jwk["y"].as_str().unwrap()));
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &public).verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &dec(parts[2])).expect("signature");
    (header, claims)
}

fn hdr<'a>(r: &'a HttpRequest, name: &str) -> Option<&'a str> {
    r.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

fn reply(status: u16, headers: &[(&str, &str)], v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status, headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), body: v.to_string().into_bytes() })
}

fn ok(v: Value) -> Result<HttpResponse, HttpError> {
    reply(200, &[], v)
}

fn form_of(r: &HttpRequest) -> std::collections::HashMap<String, String> {
    url::form_urlencoded::parse(&r.body).into_owned().collect()
}

// ---------------------------------------------------------------- the fake world

struct World {
    dpop_jwk: Value,
    client_jwk: Value,
    refresh_ok: bool,
    tweet_status: u16,
    nonce_retries: Mutex<Vec<String>>,
}

fn fake(w: Arc<World>) -> Arc<FakeHttp> {
    FakeHttp::new(move |r| {
        let url = r.url.as_str();
        // Storage signs the upload, then serves it.
        if url.starts_with("https://storage.test/storage/v1/object/sign/content-media/") && r.method == "POST" {
            assert_eq!(hdr(r, "apikey"), Some("sb-secret"));
            let path = url.trim_start_matches("https://storage.test/storage/v1/object/sign/");
            return ok(json!({ "signedURL": format!("/object/sign/{path}?token=t1") }));
        }
        if url.starts_with("https://storage.test/storage/v1/object/sign/") {
            return Ok(HttpResponse { status: 200, headers: vec![("content-type".into(), "image/jpeg".into())], body: vec![0xff, 0xd8, 0xff, 1, 2, 3] });
        }
        // Bluesky's authorization server, the PLC directory and the PDS.
        if url == "https://auth.test/.well-known/oauth-authorization-server" {
            return ok(json!({ "issuer": "https://auth.test", "token_endpoint": "https://auth.test/oauth/token", "token_endpoint_auth_methods_supported": ["none", "private_key_jwt"], "dpop_signing_alg_values_supported": ["ES256"] }));
        }
        if url == "https://plc.directory/did%3Aplc%3Aabc123" {
            return ok(json!({ "id": DID, "service": [{ "id": "#atproto_pds", "type": "AtprotoPersonalDataServer", "serviceEndpoint": "https://pds.test" }] }));
        }
        if url == "https://pds.test/.well-known/oauth-protected-resource" {
            return ok(json!({ "resource": "https://pds.test", "authorization_servers": ["https://auth.test"] }));
        }
        if url == "https://auth.test/oauth/token" {
            let (h, c) = verify_jwt(hdr(r, "dpop").unwrap(), &w.dpop_jwk);
            assert_eq!(h["typ"], "dpop+jwt");
            assert_eq!((c["htm"].as_str(), c["htu"].as_str()), (Some("POST"), Some("https://auth.test/oauth/token")));
            if c.get("nonce").is_none() {
                w.nonce_retries.lock().unwrap().push("auth".into());
                return reply(400, &[("DPoP-Nonce", "as-n1")], json!({ "error": "use_dpop_nonce" }));
            }
            assert_eq!(c["nonce"], "as-n1");
            let f = form_of(r);
            assert_eq!(f["grant_type"], "refresh_token");
            assert_eq!(f["client_id"], "https://climbos.test/api/connections/bluesky/client-metadata.json");
            let (ah, ac) = verify_jwt(&f["client_assertion"], &w.client_jwk);
            assert_eq!(ah["kid"], "climbos-bluesky-1");
            assert_eq!(ac["aud"], "https://auth.test");
            if !w.refresh_ok {
                return reply(400, &[], json!({ "error": "invalid_grant", "error_description": "refresh token revoked" }));
            }
            assert_eq!(f["refresh_token"], "rt1");
            return ok(json!({ "access_token": "at2", "refresh_token": "rt2", "token_type": "DPoP", "sub": DID, "scope": "atproto transition:generic", "expires_in": 3600 }));
        }
        if let Some(path) = url.strip_prefix("https://pds.test/xrpc/") {
            assert_eq!(hdr(r, "authorization"), Some("DPoP at2"));
            let (_, c) = verify_jwt(hdr(r, "dpop").unwrap(), &w.dpop_jwk);
            assert_eq!(c["ath"], b64u(ring::digest::digest(&ring::digest::SHA256, b"at2").as_ref()));
            if c.get("nonce").is_none() {
                w.nonce_retries.lock().unwrap().push("pds".into());
                return reply(401, &[("DPoP-Nonce", "pds-n1"), ("WWW-Authenticate", "DPoP error=\"use_dpop_nonce\"")], json!({ "error": "use_dpop_nonce" }));
            }
            if path == "com.atproto.repo.uploadBlob" {
                assert_eq!(r.body, vec![0xff, 0xd8, 0xff, 1, 2, 3]);
                return ok(json!({ "blob": { "$type": "blob", "ref": { "$link": "bafy" }, "mimeType": "image/jpeg", "size": 6 } }));
            }
            if path == "com.atproto.repo.createRecord" {
                let b: Value = serde_json::from_slice(&r.body).unwrap();
                assert_eq!(b["record"]["embed"]["images"][0]["alt"], "A pic");
                assert_eq!(b["record"]["embed"]["images"][0]["aspectRatio"], json!({ "width": 800, "height": 600 }));
                assert_eq!(b["record"]["facets"][0]["features"][0]["tag"], "launch");
                return ok(json!({ "uri": format!("at://{DID}/app.bsky.feed.post/3kpost"), "cid": "bafyrec" }));
            }
        }
        // X.
        if url == "https://api.x.com/2/oauth2/token" {
            let f = form_of(r);
            assert_eq!((f["grant_type"].as_str(), f["refresh_token"].as_str()), ("refresh_token", "xr1"));
            assert!(hdr(r, "authorization").unwrap().starts_with("Basic "));
            return ok(json!({ "access_token": "xa2", "refresh_token": "xr2", "expires_in": 7200 }));
        }
        if url == "https://api.x.com/2/media/upload" {
            assert_eq!(hdr(r, "authorization"), Some("Bearer xa2"));
            assert!(hdr(r, "content-type").unwrap().starts_with("multipart/form-data; boundary="));
            return ok(json!({ "data": { "id": "m1" } }));
        }
        if url == "https://api.x.com/2/media/metadata" {
            return ok(json!({}));
        }
        if url == "https://api.x.com/2/tweets" {
            let b: Value = serde_json::from_slice(&r.body).unwrap();
            assert_eq!(b["media"]["media_ids"], json!(["m1"]));
            return reply(w.tweet_status, &[], if w.tweet_status == 201 { json!({ "data": { "id": "t1" } }) } else { json!({ "title": "Unauthorized" }) });
        }
        panic!("unexpected request {} {}", r.method, r.url);
    })
}

fn deps(http: Arc<FakeHttp>, client_pem: &str, with_key: bool) -> Deps {
    Deps {
        key: if with_key { crate::api::secrets::parse_key(KEY) } else { None },
        refresh: RefreshClients { x: Some(("x-client".into(), "x-secret".into())), linkedin: None },
        storage: Some(("https://storage.test".into(), "sb-secret".into())),
        bluesky: bluesky::ClientKey::from_env(Some("https://climbos.test/".into()), Some(client_pem.into())).map(Arc::new),
        net: Net { http, now: Arc::new(now_ms), sleep: Arc::new(|_| Box::pin(async {})) },
        max_items: 10,
    }
}

async fn connection(kit: &Kit, ws: &str, network: &str, secret: Value) -> String {
    let key = crate::api::secrets::parse_key(KEY).unwrap();
    let sealed = crate::api::secrets::seal(&secret.to_string(), &key, None).unwrap();
    kit.owner(
        "insert into public.connections (workspace_id, provider, external_id, settings, secret_ciphertext, status) values ($1::uuid, $2, 'acct', '{}'::jsonb, $3, 'connected') returning id::text",
        &[json!(ws), json!(format!("social_{network}")), json!(sealed)],
    )
    .await[0]["id"]
    .as_str()
    .unwrap()
    .to_string()
}

async fn secret_of(kit: &Kit, conn: &str) -> Value {
    let row = kit.owner("select secret_ciphertext as s from public.connections where id = $1::uuid", &[json!(conn)]).await;
    serde_json::from_str(&crate::api::secrets::open(row[0]["s"].as_str().unwrap(), &crate::api::secrets::parse_key(KEY).unwrap(), None).unwrap()).unwrap()
}

/// An approved post due now, with one uploaded image.
async fn due_post(kit: &Kit, ws: &str, channels: &[&str]) -> String {
    let id = kit
        .owner(
            "insert into public.content_items (workspace_id, title, body, kind, channels, status, scheduled_at, media_urls, media_alt, media_meta)
             values ($1::uuid, 'Launch', 'We launched today #launch see acme.com', 'social', $2::text[], 'scheduled', now() - interval '1 minute',
                     array['storage:ws/' || $1 || '/pic.jpg'], array['A pic'], '[{\"kind\":\"image\",\"mime\":\"image/jpeg\",\"bytes\":6,\"width\":800,\"height\":600}]'::jsonb)
             returning id::text",
            &[json!(ws), json!(channels)],
        )
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let a = kit
        .owner(
            "insert into public.approvals (workspace_id, kind, title, payload_hash, status, decided_at)
             select ci.workspace_id, 'content.publish', 'Publish', public.content_publish_hash(ci), 'approved', now() from public.content_items ci where ci.id = $1::uuid
             returning id::text",
            &[json!(id)],
        )
        .await;
    kit.owner("update public.content_items set approval_id = $2::uuid where id = $1::uuid", &[json!(id), a[0]["id"].clone()]).await;
    id
}

async fn attempts(kit: &Kit, id: &str) -> Vec<Value> {
    kit.owner("select network, status::text as status, platform_post_id, platform_url, error from public.post_attempts where content_id = $1::uuid order by network", &[json!(id)]).await
}

fn bluesky_secret(jwk: &Value, expires_at: &str) -> Value {
    json!({
        "network": "bluesky", "did": DID, "handle": "acme.test",
        "session": {
            "dpopJwk": jwk,
            "authMethod": { "method": "private_key_jwt", "kid": "climbos-bluesky-1" },
            "tokenSet": { "iss": "https://auth.test", "sub": DID, "aud": "https://pds.test/", "scope": "atproto transition:generic", "refresh_token": "rt1", "access_token": "at1", "token_type": "DPoP", "expires_at": expires_at }
        }
    })
}

#[test]
fn publishes_to_bluesky_with_dpop_and_x_with_a_renewed_token() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _user) = workspace(&kit, "social-publish").await;
        let (client_pem, client_jwk) = new_key();
        let (_, dpop_jwk) = new_key();
        let world = Arc::new(World { dpop_jwk: dpop_jwk.clone(), client_jwk, refresh_ok: true, tweet_status: 201, nonce_retries: Mutex::new(vec![]) });
        let http = fake(world.clone());
        // The Bluesky token expires in 5 s, so it is renewed first; X's in 2 minutes (under X's 5-minute margin).
        let bsky = connection(&kit, &ws, "bluesky", bluesky_secret(&dpop_jwk, "2026-12-01T12:00:05.000Z")).await;
        let x = connection(&kit, &ws, "x", json!({ "network": "x", "userId": "42", "username": "acme", "accessToken": "xa1", "refreshToken": "xr1", "expiresAt": "2026-12-01T12:02:00.000Z" })).await;
        let post = due_post(&kit, &ws, &["bluesky", "x", "linkedin"]).await;

        let (ctx, log) = kit.ctx("publish_due_posts", http.clone(), &[]);
        run(&ctx, &deps(http.clone(), &client_pem, true), &json!({})).await.unwrap();
        let rows = attempts(&kit, &post).await;
        let lines = log.lock().unwrap().clone();
        assert_eq!(rows.len(), 3, "{rows:?} {lines:?}");
        assert_eq!(rows[0]["network"], "bluesky");
        assert_eq!(rows[0]["status"], "published", "{rows:?} {lines:?}");
        assert_eq!(rows[0]["platform_post_id"], json!(format!("at://{DID}/app.bsky.feed.post/3kpost")));
        assert_eq!(rows[0]["platform_url"], "https://bsky.app/profile/acme.test/post/3kpost");
        assert_eq!((rows[1]["network"].as_str(), rows[1]["status"].as_str(), rows[1]["error"].as_str()), (Some("linkedin"), Some("skipped"), Some("not connected")));
        assert_eq!((rows[2]["status"].as_str(), rows[2]["platform_post_id"].as_str()), (Some("published"), Some("t1")));
        assert_eq!(rows[2]["platform_url"], "https://x.com/acme/status/t1");
        // Both DPoP nonce retries happened, and the rotated tokens were sealed back.
        assert_eq!(*world.nonce_retries.lock().unwrap(), vec!["auth".to_string(), "pds".to_string()]);
        let s = secret_of(&kit, &bsky).await;
        assert_eq!(s["session"]["tokenSet"]["refresh_token"], "rt2");
        assert_eq!(s["session"]["tokenSet"]["access_token"], "at2");
        assert_eq!(s["session"]["tokenSet"]["aud"], "https://pds.test/");
        assert_eq!(s["session"]["tokenSet"]["expires_at"], "2026-12-01T13:00:00.000Z");
        assert_eq!(s["session"]["dpopJwk"], dpop_jwk);
        let xs = secret_of(&kit, &x).await;
        assert_eq!((xs["accessToken"].as_str(), xs["refreshToken"].as_str(), xs["expiresAt"].as_str()), (Some("xa2"), Some("xr2"), Some("2026-12-01T14:00:00.000Z")));
        assert!(lines.iter().any(|l| l.contains("post result")), "{lines:?}");
        assert!(!lines.iter().any(|l| l.contains("xa2") || l.contains("at2") || l.contains("We launched")), "{lines:?}");
        // Nothing is due any more.
        let before = http.requests().len();
        run(&ctx, &deps(http.clone(), &client_pem, true), &json!({})).await.unwrap();
        assert_eq!(http.requests().len(), before);
    });
}

#[test]
fn a_revoked_session_and_a_refused_token_fail_and_mark_the_connections() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _user) = workspace(&kit, "social-fail").await;
        let (client_pem, client_jwk) = new_key();
        let (_, dpop_jwk) = new_key();
        let world = Arc::new(World { dpop_jwk: dpop_jwk.clone(), client_jwk, refresh_ok: false, tweet_status: 401, nonce_retries: Mutex::new(vec![]) });
        let http = fake(world);
        let bsky = connection(&kit, &ws, "bluesky", bluesky_secret(&dpop_jwk, "2026-12-01T11:00:00.000Z")).await;
        let x = connection(&kit, &ws, "x", json!({ "network": "x", "userId": "42", "accessToken": "xa2" })).await;
        let post = due_post(&kit, &ws, &["bluesky", "x"]).await;
        let (ctx, log) = kit.ctx("publish_due_posts", http.clone(), &[]);
        run(&ctx, &deps(http.clone(), &client_pem, true), &json!({})).await.unwrap();
        let rows = attempts(&kit, &post).await;
        assert_eq!(rows[0]["status"], "failed", "{rows:?} {:?}", log.lock().unwrap());
        assert_eq!(rows[0]["error"], bluesky::SIGNED_OUT);
        assert_eq!(rows[1]["status"], "failed");
        assert_eq!(rows[1]["error"], "X didn't accept the connection. Reconnect the account.");
        for c in [&bsky, &x] {
            let st = kit.owner("select status::text as status, last_error from public.connections where id = $1::uuid", &[json!(c)]).await;
            assert_eq!(st[0]["status"], "error", "{st:?}");
        }
        // No PDS request went out after the refused refresh.
        assert!(!http.requests().iter().any(|r| r.url.starts_with("https://pds.test/xrpc/")));
    });
}

#[test]
fn without_connections_key_every_channel_is_a_dry_run() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _user) = workspace(&kit, "social-dry").await;
        let (client_pem, _) = new_key();
        let http = FakeHttp::new(|r| panic!("nothing may be sent: {}", r.url));
        let post = due_post(&kit, &ws, &["bluesky", "x"]).await;
        let (ctx, _) = kit.ctx("publish_due_posts", http.clone(), &[]);
        run(&ctx, &deps(http.clone(), &client_pem, false), &json!({})).await.unwrap();
        let rows = attempts(&kit, &post).await;
        assert_eq!(rows.len(), 2, "{rows:?}");
        assert!(rows.iter().all(|r| r["status"] == "skipped" && r["error"] == "not connected"), "{rows:?}");
        assert!(http.requests().is_empty());
    });
}
