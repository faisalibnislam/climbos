//! @climbos/social's publishers for LinkedIn, X and Meta (Facebook Pages, Instagram, Threads), stored credentials and
//! token renewal (packages/social/src/{credentials,oauth,linkedin,x,meta}.ts). Bluesky is in bluesky.rs.

use serde_json::{json, Value};

use super::net::{check, download, enc, form, header, json as json_of, multipart, open_media, query, Net, PErr};
use super::text::{find_links, linkedin_commentary, media_kind, rules, validate_post, Media};
use super::super::js;

/// types.ts `UNKNOWN_POST_ID`.
pub const UNKNOWN_POST_ID: &str = "unknown";

/// types.ts `PublishResult`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Published {
    pub id: String,
    pub url: Option<String>,
    pub id_unknown: bool,
}

fn unknown(url: Option<String>) -> Published {
    Published { id: UNKNOWN_POST_ID.into(), url, id_unknown: true }
}

fn str_of<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

fn s(v: &Value, k: &str) -> String {
    str_of(v, k).unwrap_or("").to_string()
}

// ---------------------------------------------------------------- credentials.ts

/// credentials.ts `providerFor`.
pub fn provider_for(network: &str) -> String {
    format!("social_{network}")
}

/// credentials.ts `parseCredentials`: the stored JSON when it belongs to `network`, else NotConnected.
pub fn parse_credentials(network: &str, raw: &str) -> Result<Value, PErr> {
    let v: Value = serde_json::from_str(raw).map_err(|_| PErr::not_connected(network))?;
    if v.get("network").and_then(Value::as_str) != Some(network) {
        return Err(PErr::not_connected(network));
    }
    let need = |keys: &[&str]| -> Result<(), PErr> {
        for k in keys {
            if !str_of(&v, k).is_some_and(|x| !x.trim_matches(super::text::is_js_ws).is_empty()) {
                return Err(PErr::not_connected(network));
            }
        }
        Ok(())
    };
    match network {
        "bluesky" => {
            need(&["did"])?;
            if !v.get("session").is_some_and(Value::is_object) {
                return Err(PErr::not_connected(network));
            }
        }
        "linkedin" => need(&["accessToken", "author"])?,
        "x" => need(&["accessToken", "userId"])?,
        "facebook" => need(&["pageId", "pageAccessToken"])?,
        "instagram" => need(&["igUserId", "accessToken"])?,
        "threads" => need(&["accessToken", "userId"])?,
        _ => {}
    }
    Ok(v)
}

// ---------------------------------------------------------------- oauth.ts refreshCredentials

/// Client ids and secrets for renewing X and LinkedIn tokens (X_CLIENT_ID/SECRET, LINKEDIN_CLIENT_ID/SECRET).
#[derive(Clone, Default)]
pub struct RefreshClients {
    pub x: Option<(String, String)>,
    pub linkedin: Option<(String, String)>,
}

fn expiry(now: f64, seconds: Option<&Value>) -> Option<String> {
    seconds.and_then(Value::as_f64).filter(|s| *s > 0.0).map(|s| js::iso(now + s * 1000.0))
}

fn with_tokens(creds: &Value, access: &str, refresh: Option<&str>, expires_at: Option<String>) -> Value {
    let mut next = creds.clone();
    next["accessToken"] = json!(access);
    if let Some(r) = refresh {
        next["refreshToken"] = json!(r);
    }
    // `expiresAt: undefined` drops the key when JSON.stringify writes it.
    match expires_at {
        Some(e) => next["expiresAt"] = json!(e),
        None => {
            if let Some(o) = next.as_object_mut() {
                o.remove("expiresAt");
            }
        }
    }
    next
}

fn basic(id: &str, secret: &str) -> String {
    use base64::Engine;
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{id}:{secret}")))
}

async fn post_form(net: &Net, url: &str, params: &[(&str, Option<String>)], extra: &[(&str, String)]) -> Result<super::super::http::HttpResponse, PErr> {
    let mut headers = vec![("content-type", "application/x-www-form-urlencoded".to_string()), ("accept", "application/json".to_string())];
    headers.extend(extra.iter().map(|(k, v)| (*k, v.clone())));
    net.fetch("POST", url, &headers, form(params).into_bytes()).await
}

/// oauth.ts `refreshCredentials`: fresh credentials when the token is about to run out, None when nothing needs doing.
pub async fn refresh_credentials(creds: &Value, clients: &RefreshClients, net: &Net) -> Result<Option<Value>, PErr> {
    let network = s(creds, "network");
    if matches!(network.as_str(), "bluesky" | "facebook" | "instagram") {
        return Ok(None);
    }
    let Some(expires_at) = str_of(creds, "expiresAt").filter(|e| !e.is_empty()) else { return Ok(None) };
    let now = (net.now)();
    let left = super::super::commerce::rules::parse_ms(expires_at).unwrap_or(f64::NAN) - now;
    let soon = if network == "x" { 5.0 * 60_000.0 } else { 7.0 * 86_400_000.0 };
    if left > soon {
        return Ok(None);
    }
    let expired = || -> Result<Option<Value>, PErr> {
        if left <= 0.0 {
            return Err(PErr::publish("The connection has expired. Reconnect the account.", Some(401)));
        }
        Ok(None)
    };
    let access = s(creds, "accessToken");
    if network == "threads" {
        let url = format!("https://graph.threads.net/refresh_access_token{}", query(&[("grant_type", Some("th_refresh_token".into())), ("access_token", Some(access))]));
        let t = json_of("threads", "Threads", net.get(&url, &[]).await?)?;
        return Ok(Some(with_tokens(creds, &s(&t, "access_token"), None, expiry(now, t.get("expires_in")))));
    }
    let client = if network == "x" { &clients.x } else { &clients.linkedin };
    let refresh = str_of(creds, "refreshToken").filter(|r| !r.is_empty());
    let (Some(refresh), Some((id, secret))) = (refresh, client) else { return expired() };
    let t = if network == "x" {
        let res = post_form(
            net,
            "https://api.x.com/2/oauth2/token",
            &[("grant_type", Some("refresh_token".into())), ("refresh_token", Some(refresh.into())), ("client_id", Some(id.clone()))],
            &[("authorization", basic(id, secret))],
        )
        .await?;
        json_of("x", "X", res)?
    } else {
        let res = post_form(
            net,
            "https://www.linkedin.com/oauth/v2/accessToken",
            &[("grant_type", Some("refresh_token".into())), ("refresh_token", Some(refresh.into())), ("client_id", Some(id.clone())), ("client_secret", Some(secret.clone()))],
            &[],
        )
        .await?;
        json_of("linkedin", "LinkedIn", res)?
    };
    let next_refresh = str_of(&t, "refresh_token").unwrap_or(refresh).to_string();
    Ok(Some(with_tokens(creds, &s(&t, "access_token"), Some(&next_refresh), expiry(now, t.get("expires_in")))))
}

fn check_post(network: &str, text: &str, media: &[Media]) -> Result<(), PErr> {
    let errors: Vec<String> = validate_post(text, network, media).into_iter().filter(|p| p.error).map(|p| p.message).collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(PErr::publish(errors.join(" "), None))
    }
}

// ---------------------------------------------------------------- linkedin.ts

const LI_API: &str = "https://api.linkedin.com";
pub const LINKEDIN_VERSION: &str = "202611";
const LI_MAX_IMAGE_BYTES: f64 = 36_000_000.0;

pub async fn linkedin(creds: &Value, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    check_post("linkedin", text, media)?;
    let token = s(creds, "accessToken");
    let author = s(creds, "author");
    let headers = |extra: Option<(&'static str, &'static str)>| {
        let mut h = vec![("authorization", format!("Bearer {token}")), ("linkedin-version", LINKEDIN_VERSION.to_string()), ("x-restli-protocol-version", "2.0.0".to_string())];
        if let Some((k, v)) = extra {
            h.push((k, v.to_string()));
        }
        h
    };
    let json_h = || headers(Some(("content-type", "application/json")));
    let video = media.iter().find(|m| media_kind(m) == "video");

    let mut images: Vec<Value> = Vec::new();
    if video.is_none() {
        for m in media {
            let (bytes, kind) = download(net, "LinkedIn", &m.url, LI_MAX_IMAGE_BYTES, "image", "image/jpeg").await?;
            let init = json_of(
                "linkedin",
                "LinkedIn",
                net.fetch("POST", &format!("{LI_API}/rest/images?action=initializeUpload"), &json_h(), json!({ "initializeUploadRequest": { "owner": author } }).to_string().into_bytes()).await?,
            )?;
            let upload_url = init["value"]["uploadUrl"].as_str().ok_or_else(|| PErr::Other("LinkedIn didn't say where to upload the image.".into()))?;
            check("linkedin", "LinkedIn", net.fetch("PUT", upload_url, &[("authorization", format!("Bearer {token}")), ("content-type", kind)], bytes).await?)?;
            let mut img = json!({ "id": init["value"]["image"] });
            if let Some(alt) = m.alt_text.as_ref().filter(|a| !a.is_empty()) {
                img["altText"] = json!(js::slice(alt, 4086));
            }
            images.push(img);
        }
    }

    let mut body = json!({
        "author": author,
        "commentary": linkedin_commentary(text),
        "visibility": "PUBLIC",
        "distribution": { "feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": [] },
        "lifecycleState": "PUBLISHED",
        "isReshareDisabledByAuthor": false,
    });
    if let Some(v) = video {
        body["content"] = json!({ "media": { "id": linkedin_video(net, &author, &token, &v.url).await? } });
    } else if images.len() == 1 {
        body["content"] = json!({ "media": images[0] });
    } else if images.len() > 1 {
        body["content"] = json!({ "multiImage": { "images": images } });
    }
    let res = check("linkedin", "LinkedIn", net.fetch("POST", &format!("{LI_API}/rest/posts"), &json_h(), body.to_string().into_bytes()).await?)?;
    let id = header(&res, "x-restli-id").or_else(|| header(&res, "x-linkedin-id")).map(String::from);
    let Some(id) = id else { return Ok(unknown(None)) };
    Ok(Published { url: Some(format!("https://www.linkedin.com/feed/update/{id}/")), id, id_unknown: false })
}

async fn linkedin_video(net: &Net, author: &str, token: &str, url: &str) -> Result<String, PErr> {
    let headers = |json_body: bool| {
        let mut h = vec![("authorization", format!("Bearer {token}")), ("linkedin-version", LINKEDIN_VERSION.to_string()), ("x-restli-protocol-version", "2.0.0".to_string())];
        if json_body {
            h.push(("content-type", "application/json".to_string()));
        }
        h
    };
    let file = open_media(net, "LinkedIn", url, rules("linkedin").video.max_bytes.unwrap_or(0.0), "video", "application/octet-stream").await?;
    let init = json_of(
        "linkedin",
        "LinkedIn",
        net.fetch(
            "POST",
            &format!("{LI_API}/rest/videos?action=initializeUpload"),
            &headers(true),
            json!({ "initializeUploadRequest": { "owner": author, "fileSizeBytes": file.total, "uploadCaptions": false, "uploadThumbnail": false } }).to_string().into_bytes(),
        )
        .await?,
    )?;
    let video = s(&init["value"], "video");
    let mut etags: Vec<String> = Vec::new();
    for part in init["value"]["uploadInstructions"].as_array().cloned().unwrap_or_default() {
        let bytes = file.read(net, part["firstByte"].as_u64().unwrap_or(0), part["lastByte"].as_u64().unwrap_or(0)).await?;
        let res = check("linkedin", "LinkedIn", net.fetch("PUT", &s(&part, "uploadUrl"), &[("content-type", "application/octet-stream".into())], bytes).await?)?;
        let etag = header(&res, "etag").ok_or_else(|| PErr::publish("LinkedIn didn't confirm a part of the video upload.", None))?;
        etags.push(etag.to_string());
    }
    check(
        "linkedin",
        "LinkedIn",
        net.fetch(
            "POST",
            &format!("{LI_API}/rest/videos?action=finalizeUpload"),
            &headers(true),
            json!({ "finalizeUploadRequest": { "video": video, "uploadToken": str_of(&init["value"], "uploadToken").unwrap_or(""), "uploadedPartIds": etags } }).to_string().into_bytes(),
        )
        .await?,
    )?;
    for i in 0..60 {
        let res = net.get(&format!("{LI_API}/rest/videos/{}", enc(&video)), &headers(false)).await?;
        if res.status == 401 || res.status == 403 {
            break;
        }
        let status = if res.ok() { res.json().unwrap_or(json!({})) } else { json!({}) };
        match str_of(&status, "status") {
            Some("AVAILABLE") => break,
            Some("PROCESSING_FAILED") => {
                let why = str_of(&status, "processingFailureReason").filter(|r| !r.is_empty()).map(|r| format!(": {r}")).unwrap_or_else(|| ".".into());
                return Err(PErr::publish(format!("LinkedIn couldn't process the video{why}"), None));
            }
            _ => {}
        }
        if i == 59 {
            return Err(PErr::publish("LinkedIn is still processing the video. It will be tried again.", None));
        }
        (net.sleep)(5000).await;
    }
    Ok(video)
}

// ---------------------------------------------------------------- x.ts

const X_API: &str = "https://api.x.com";
pub const X_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

pub async fn x(creds: &Value, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    check_post("x", text, media)?;
    let auth = ("authorization", format!("Bearer {}", s(creds, "accessToken")));
    let mut media_ids: Vec<String> = Vec::new();
    for (i, m) in media.iter().enumerate() {
        let video = media_kind(m) == "video";
        let id = if video { x_video(net, &auth, m).await? } else { x_image(net, &auth, m, i).await? };
        if let Some(alt) = m.alt_text.as_ref().filter(|a| !a.is_empty() && !video) {
            check(
                "x",
                "X",
                net.fetch(
                    "POST",
                    &format!("{X_API}/2/media/metadata"),
                    &[auth.clone(), ("content-type", "application/json".into())],
                    json!({ "id": id, "metadata": { "alt_text": { "text": js::slice(alt, rules("x").max_alt_text.unwrap_or(1000)) } } }).to_string().into_bytes(),
                )
                .await?,
            )?;
        }
        media_ids.push(id);
    }
    let mut body = json!({ "text": text });
    if !media_ids.is_empty() {
        body["media"] = json!({ "media_ids": media_ids });
    }
    let res = check("x", "X", net.fetch("POST", &format!("{X_API}/2/tweets"), &[auth.clone(), ("content-type", "application/json".into())], body.to_string().into_bytes()).await?)?;
    let created = res.json().unwrap_or(Value::Null);
    let username = str_of(creds, "username").filter(|u| !u.is_empty());
    let Some(id) = created["data"]["id"].as_str().filter(|i| !i.is_empty()) else { return Ok(unknown(username.map(|u| format!("https://x.com/{u}")))) };
    let url = match username {
        Some(u) => format!("https://x.com/{u}/status/{id}"),
        None => format!("https://x.com/i/web/status/{id}"),
    };
    Ok(Published { id: id.into(), url: Some(url), id_unknown: false })
}

async fn x_image(net: &Net, auth: &(&str, String), m: &Media, i: usize) -> Result<String, PErr> {
    let lim = rules("x").image;
    let (bytes, kind) = download(net, "X", &m.url, lim.max_bytes.unwrap_or(0.0).max(lim.max_gif_bytes.unwrap_or(0.0)), "image", "image/jpeg").await?;
    let gif = kind == "image/gif";
    let (body, ct) = multipart(&[("media_category", if gif { "tweet_gif" } else { "tweet_image" }.into())], "media", &format!("image-{}", i + 1), &kind, &bytes);
    let up = json_of("x", "X", net.fetch("POST", &format!("{X_API}/2/media/upload"), &[auth.clone(), ("content-type", ct)], body).await?)?;
    let id = up["data"]["id"].as_str().filter(|i| !i.is_empty()).ok_or_else(|| PErr::publish("X didn't return an id for the uploaded image.", None))?.to_string();
    if up["data"].get("processing_info").is_some_and(|p| !p.is_null()) {
        x_wait(net, auth, &id, up["data"]["processing_info"].clone()).await?;
    }
    Ok(id)
}

async fn x_video(net: &Net, auth: &(&str, String), m: &Media) -> Result<String, PErr> {
    let file = open_media(net, "X", &m.url, rules("x").video.max_bytes.unwrap_or(0.0), "video", "application/octet-stream").await?;
    let kind = if file.kind.starts_with("video/") { file.kind.clone() } else { m.mime.clone().unwrap_or_else(|| "video/mp4".into()) };
    let init = json_of(
        "x",
        "X",
        net.fetch(
            "POST",
            &format!("{X_API}/2/media/upload/initialize"),
            &[auth.clone(), ("content-type", "application/json".into())],
            json!({ "media_type": kind, "total_bytes": file.total, "media_category": "tweet_video" }).to_string().into_bytes(),
        )
        .await?,
    )?;
    let id = init["data"]["id"].as_str().filter(|i| !i.is_empty()).ok_or_else(|| PErr::publish("X didn't return an id for the video upload.", None))?.to_string();
    let (mut at, mut segment) = (0u64, 0u64);
    while at < file.total {
        let bytes = file.read(net, at, (at + X_CHUNK_BYTES).min(file.total) - 1).await?;
        let (body, ct) = multipart(&[("segment_index", segment.to_string())], "media", &format!("video-part-{segment}"), "application/octet-stream", &bytes);
        check("x", "X", net.fetch("POST", &format!("{X_API}/2/media/upload/{}/append", enc(&id)), &[auth.clone(), ("content-type", ct)], body).await?)?;
        at += X_CHUNK_BYTES;
        segment += 1;
    }
    let fin = json_of("x", "X", net.fetch("POST", &format!("{X_API}/2/media/upload/{}/finalize", enc(&id)), std::slice::from_ref(auth), vec![]).await?)?;
    if fin["data"].get("processing_info").is_some_and(|p| !p.is_null()) {
        x_wait(net, auth, &id, fin["data"]["processing_info"].clone()).await?;
    }
    Ok(id)
}

async fn x_wait(net: &Net, auth: &(&str, String), id: &str, first: Value) -> Result<(), PErr> {
    let mut info = Some(first);
    let mut i = 0;
    while let Some(p) = info.clone() {
        if i >= 120 {
            break;
        }
        match str_of(&p, "state") {
            Some("succeeded") => return Ok(()),
            Some("failed") => {
                let why = p["error"]["message"].as_str().filter(|m| !m.is_empty()).map(|m| format!(": {m}")).unwrap_or_else(|| ".".into());
                return Err(PErr::publish(format!("X couldn't process the media{why}"), None));
            }
            _ => {}
        }
        let secs = p.get("check_after_secs").and_then(Value::as_f64).unwrap_or(5.0).clamp(1.0, 60.0);
        (net.sleep)((secs * 1000.0) as u64).await;
        let status = json_of("x", "X", net.get(&format!("{X_API}/2/media/upload?command=STATUS&media_id={}", enc(id)), std::slice::from_ref(auth)).await?)?;
        info = status["data"].get("processing_info").filter(|p| !p.is_null()).cloned();
        i += 1;
    }
    if info.is_some() {
        return Err(PErr::publish("X is still processing the media. It will be tried again.", None));
    }
    Ok(())
}

// ---------------------------------------------------------------- meta.ts

pub const GRAPH_VERSION: &str = "v27.0";
pub fn graph() -> String {
    format!("https://graph.facebook.com/{GRAPH_VERSION}")
}
pub const THREADS_GRAPH: &str = "https://graph.threads.net/v1.0";

fn meta_label(network: &str) -> &'static str {
    match network {
        "facebook" => "Facebook",
        "instagram" => "Instagram",
        _ => "Threads",
    }
}

type Params = Vec<(&'static str, Option<String>)>;

async fn meta_post(net: &Net, network: &str, url: &str, params: &[(&str, Option<String>)]) -> Result<Value, PErr> {
    json_of(network, meta_label(network), net.fetch("POST", url, &[("content-type", "application/x-www-form-urlencoded".into())], form(params).into_bytes()).await?)
}

/// meta.ts `finalPoster`: a 2xx is published even without an id.
async fn meta_final(net: &Net, network: &str, url: &str, params: &[(&str, Option<String>)]) -> Result<Value, PErr> {
    let res = check(network, meta_label(network), net.fetch("POST", url, &[("content-type", "application/x-www-form-urlencoded".into())], form(params).into_bytes()).await?)?;
    Ok(res.json().filter(Value::is_object).unwrap_or(json!({})))
}

fn id_of(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}

async fn permalink(net: &Net, url: &str) -> Option<String> {
    let res = net.get(url, &[]).await.ok()?;
    if !res.ok() {
        return None;
    }
    let body = res.json()?;
    str_of(&body, "permalink").or_else(|| str_of(&body, "permalink_url")).map(String::from)
}

fn opt(v: &Option<String>) -> Option<String> {
    v.clone().filter(|s| !s.is_empty())
}

fn yes(b: bool) -> Option<String> {
    b.then(|| "true".to_string())
}

pub async fn facebook(creds: &Value, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    check_post("facebook", text, media)?;
    let token = s(creds, "pageAccessToken");
    let page = format!("{}/{}", graph(), enc(&s(creds, "pageId")));
    let videos: Vec<&Media> = media.iter().filter(|m| media_kind(m) == "video").collect();
    let id = if let Some(v) = videos.first() {
        let r = meta_final(net, "facebook", &format!("{page}/videos"), &[("file_url", Some(v.url.clone())), ("description", Some(text.into())), ("access_token", Some(token.clone()))]).await?;
        id_of(&r["id"])
    } else if media.len() == 1 {
        let r = meta_final(
            net,
            "facebook",
            &format!("{page}/photos"),
            &[("url", Some(media[0].url.clone())), ("caption", Some(text.into())), ("alt_text_custom", opt(&media[0].alt_text)), ("access_token", Some(token.clone()))],
        )
        .await?;
        id_of(&r["post_id"]).or_else(|| id_of(&r["id"]))
    } else {
        let mut params: Vec<(String, Option<String>)> = vec![("message".into(), Some(text.into())), ("access_token".into(), Some(token.clone()))];
        for (i, m) in media.iter().enumerate() {
            let p = meta_post(net, "facebook", &format!("{page}/photos"), &[("url", Some(m.url.clone())), ("published", Some("false".into())), ("alt_text_custom", opt(&m.alt_text)), ("access_token", Some(token.clone()))]).await?;
            let fbid = match &p["id"] {
                Value::String(s) => json!(s),
                other => other.clone(),
            };
            params.push((format!("attached_media[{i}]"), Some(json!({ "media_fbid": fbid }).to_string())));
        }
        if media.is_empty() {
            if let Some(link) = find_links(text).first().map(|l| l.value.clone()) {
                let lower = link.to_ascii_lowercase();
                params.push(("link".into(), Some(if lower.starts_with("http://") || lower.starts_with("https://") { link } else { format!("https://{link}") })));
            }
        }
        let refs: Vec<(&str, Option<String>)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
        let r = meta_final(net, "facebook", &format!("{page}/feed"), &refs).await?;
        id_of(&r["id"])
    };
    let Some(id) = id else { return Ok(unknown(None)) };
    let url = permalink(net, &format!("{}/{}{}", graph(), enc(&id), query(&[("fields", Some("permalink_url".into())), ("access_token", Some(token))]))).await.unwrap_or_else(|| format!("https://www.facebook.com/{id}"));
    Ok(Published { id, url: Some(url), id_unknown: false })
}

async fn wait_ready(net: &Net, network: &str, status_url: &str, field: &str, video: bool) -> Result<(), PErr> {
    let tries = if video { 60 } else { 30 };
    for _ in 0..tries {
        let res = net.get(status_url, &[]).await?;
        let body = if res.ok() { res.json().unwrap_or(json!({})) } else { json!({}) };
        match str_of(&body, field) {
            Some("FINISHED") | Some("PUBLISHED") => return Ok(()),
            Some("ERROR") | Some("EXPIRED") => {
                let why = str_of(&body, "error_message").filter(|m| !m.is_empty()).map(|m| format!(": {m}")).unwrap_or_else(|| ".".into());
                return Err(PErr::publish(format!("{} couldn't process the media{why}", meta_label(network)), None));
            }
            _ => {}
        }
        (net.sleep)(if video { 5000 } else { 2000 }).await;
    }
    Err(PErr::publish(format!("{} is still processing the media. It will be tried again.", meta_label(network)), None))
}

fn container_id(v: &Value) -> String {
    match &v["id"] {
        Value::String(s) => s.clone(),
        Value::Null => "undefined".into(),
        other => other.to_string(),
    }
}

pub async fn instagram(creds: &Value, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    check_post("instagram", text, media)?;
    let token = s(creds, "accessToken");
    let user = format!("{}/{}", graph(), enc(&s(creds, "igUserId")));
    let status_url = |id: &str| format!("{}/{}{}", graph(), enc(id), query(&[("fields", Some("status_code".into())), ("access_token", Some(token.clone()))]));
    let item = |m: &Media, carousel: bool, caption: Option<String>| -> Params {
        if media_kind(m) == "video" {
            vec![("media_type", Some(if carousel { "VIDEO" } else { "REELS" }.into())), ("video_url", Some(m.url.clone())), ("is_carousel_item", yes(carousel)), ("caption", caption), ("access_token", Some(token.clone()))]
        } else {
            vec![("image_url", Some(m.url.clone())), ("alt_text", opt(&m.alt_text)), ("is_carousel_item", yes(carousel)), ("caption", caption), ("access_token", Some(token.clone()))]
        }
    };
    let has_video = media.iter().any(|m| media_kind(m) == "video");
    let container = if media.len() == 1 {
        container_id(&meta_post(net, "instagram", &format!("{user}/media"), &item(&media[0], false, Some(text.into()))).await?)
    } else {
        let mut children = Vec::new();
        for m in media {
            let c = container_id(&meta_post(net, "instagram", &format!("{user}/media"), &item(m, true, None)).await?);
            wait_ready(net, "instagram", &status_url(&c), "status_code", media_kind(m) == "video").await?;
            children.push(c);
        }
        container_id(&meta_post(net, "instagram", &format!("{user}/media"), &[("media_type", Some("CAROUSEL".into())), ("children", Some(children.join(","))), ("caption", Some(text.into())), ("access_token", Some(token.clone()))]).await?)
    };
    wait_ready(net, "instagram", &status_url(&container), "status_code", has_video).await?;
    let published = id_of(&meta_final(net, "instagram", &format!("{user}/media_publish"), &[("creation_id", Some(container)), ("access_token", Some(token.clone()))]).await?["id"]);
    let Some(id) = published else { return Ok(unknown(None)) };
    let url = permalink(net, &format!("{}/{}{}", graph(), enc(&id), query(&[("fields", Some("permalink".into())), ("access_token", Some(token))]))).await;
    Ok(Published { id, url, id_unknown: false })
}

pub async fn threads(creds: &Value, net: &Net, text: &str, media: &[Media]) -> Result<Published, PErr> {
    check_post("threads", text, media)?;
    let token = s(creds, "accessToken");
    let user = format!("{THREADS_GRAPH}/{}", enc(&s(creds, "userId")));
    let status_url = |id: &str| format!("{THREADS_GRAPH}/{}{}", enc(id), query(&[("fields", Some("status,error_message".into())), ("access_token", Some(token.clone()))]));
    let item = |m: &Media, carousel: bool, t: Option<String>| -> Params {
        if media_kind(m) == "video" {
            vec![("media_type", Some("VIDEO".into())), ("video_url", Some(m.url.clone())), ("alt_text", opt(&m.alt_text)), ("is_carousel_item", yes(carousel)), ("text", t), ("access_token", Some(token.clone()))]
        } else {
            vec![("media_type", Some("IMAGE".into())), ("image_url", Some(m.url.clone())), ("alt_text", opt(&m.alt_text)), ("is_carousel_item", yes(carousel)), ("text", t), ("access_token", Some(token.clone()))]
        }
    };
    let has_video = media.iter().any(|m| media_kind(m) == "video");
    let container = if media.is_empty() {
        container_id(&meta_post(net, "threads", &format!("{user}/threads"), &[("media_type", Some("TEXT".into())), ("text", Some(text.into())), ("access_token", Some(token.clone()))]).await?)
    } else if media.len() == 1 {
        container_id(&meta_post(net, "threads", &format!("{user}/threads"), &item(&media[0], false, Some(text.into()))).await?)
    } else {
        let mut children = Vec::new();
        for m in media {
            let c = container_id(&meta_post(net, "threads", &format!("{user}/threads"), &item(m, true, None)).await?);
            wait_ready(net, "threads", &status_url(&c), "status", media_kind(m) == "video").await?;
            children.push(c);
        }
        container_id(&meta_post(net, "threads", &format!("{user}/threads"), &[("media_type", Some("CAROUSEL".into())), ("children", Some(children.join(","))), ("text", Some(text.into())), ("access_token", Some(token.clone()))]).await?)
    };
    wait_ready(net, "threads", &status_url(&container), "status", has_video).await?;
    let published = id_of(&meta_final(net, "threads", &format!("{user}/threads_publish"), &[("creation_id", Some(container)), ("access_token", Some(token.clone()))]).await?["id"]);
    let Some(id) = published else { return Ok(unknown(None)) };
    let url = permalink(net, &format!("{THREADS_GRAPH}/{}{}", enc(&id), query(&[("fields", Some("permalink".into())), ("access_token", Some(token))]))).await;
    Ok(Published { id, url, id_unknown: false })
}
