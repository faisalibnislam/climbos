//! Admin and account work the window can't do itself (desktop-api/admin.ts): anything that needs the team's
//! encryption key, a platform key opened from the database, an outside service (an AI provider, Resend) or the
//! engine's own database privileges. Every admin endpoint checks first that the caller is an Owner or Admin
//! (`platform_admin_role()`); the `admin_*` database functions then run as the caller, so the database checks again
//! and writes the platform audit log under their name.
//!
//! `POST /__climbos/admin/{secret, secret/rotate, seal, credits, ai-key, ai-cap, domain, domain/check, domain/remove,
//! seed-mailbox, status}` and `POST /__climbos/account/delete`. Answers `{ ok }` or `{ error, message }`.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::api::secrets;
use crate::api::{ApiError, Caller, Ctx, Reply, Request, Router};

use super::{env_value, is_uuid, trim_field};

const ACTIONS: [&str; 11] = ["secret", "secret/rotate", "seal", "credits", "ai-key", "ai-cap", "domain", "domain/check", "domain/remove", "seed-mailbox", "status"];

pub fn register(r: &mut Router) {
    for action in ACTIONS {
        r.post(&format!("/__climbos/admin/{action}"), admin);
    }
    r.post("/__climbos/account/delete", delete_account);
}

/// Errors the database raises on purpose carry plain-language messages (the web app's READABLE set).
const READABLE: [&str; 6] = ["42501", "P0001", "P0002", "22023", "23505", "23514"];
const SECRET_PROVIDERS: [&str; 21] = [
    "anthropic", "openai", "google_ai", "openrouter", "dataforseo", "bettercontact", "reacher", "resend", "pagespeed", "serper", "brave_search", "companies_house", "spamhaus_dqs", "sam_gov", "hunter", "sec_user_agent", "abr_guid", "tomba", "snov", "pdl", "usajobs",
];
const AGAIN: &str = "That didn't work. Please try again.";
const NO_KEY: &str = "This Mac can't encrypt keys yet. Restart climbOS and try again.";
const NO_SECRET_KEY: &str = "This Mac can't encrypt secrets yet. Restart climbOS and try again.";

pub fn readable(e: &ApiError, fallback: &str) -> String {
    match e.code() {
        Some(c) if READABLE.contains(&c) => e.text().to_string(),
        _ => fallback.to_string(),
    }
}

fn ok(message: &str) -> Reply {
    Reply::ok(json!({ "ok": message }))
}

fn fail(message: &str) -> Reply {
    fail_with(400, message)
}

fn fail_with(status: u16, message: &str) -> Reply {
    Reply::json(status, json!({ "error": message, "message": message }))
}

fn is_name(s: &str) -> bool {
    let mut b = s.bytes();
    b.next().is_some_and(|c| c.is_ascii_lowercase() || c == b'_') && b.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// Calls a public database function as the caller with named arguments (admin.ts callAs): objects go in as JSON
/// text, lists of plain values as Postgres arrays.
pub async fn call_as(ctx: &Ctx, caller: &Caller, function: &str, args: &[(&str, Value)]) -> Result<Value, ApiError> {
    if !is_name(function) || !args.iter().all(|(n, _)| is_name(n)) {
        return Err(ApiError::message(500, "bad function or argument name"));
    }
    let list = args.iter().enumerate().map(|(i, (n, _))| format!("{n} => ${}", i + 1)).collect::<Vec<_>>().join(", ");
    let sql = format!("select public.{function}({list}) as v");
    let params: Vec<Value> = args
        .iter()
        .map(|(_, v)| match v {
            Value::Object(_) => json!(v.to_string()),
            Value::Array(a) if a.iter().any(|x| x.is_object() || x.is_array()) => json!(v.to_string()),
            other => other.clone(),
        })
        .collect();
    let rows = ctx.query_as(caller, &sql, &params).await?;
    Ok(rows.into_iter().next().and_then(|r| r.get("v").cloned()).unwrap_or(Value::Null))
}

/// Owner or Admin of the team (the web app's adminRole()); None otherwise.
pub async fn admin_role_of(ctx: &Ctx, caller: &Caller) -> Option<String> {
    let role = call_as(ctx, caller, "platform_admin_role", &[]).await.ok()?;
    role.as_str().filter(|r| *r == "owner" || *r == "admin").map(str::to_string)
}

/// Seals a value with the team's key; None when this Mac has none yet.
pub fn seal_for(ctx: &Ctx, value: &str) -> Option<String> {
    secrets::seal(value, &secrets::connections_key(&ctx.data_dir)?, None).ok()
}

async fn run(ctx: &Ctx, caller: &Caller, function: &str, args: &[(&str, Value)], message: &str) -> Reply {
    match call_as(ctx, caller, function, args).await {
        Ok(_) => ok(message),
        Err(e) => fail(&readable(&e, AGAIN)),
    }
}

/// Slots holding a phrase, not a token: the SEC contact is an app name and an email.
fn key_problem(raw: &str, provider: &str) -> Option<&'static str> {
    if provider == "sec_user_agent" {
        let re = regex::Regex::new(r"\S+@\S+\.\S+").expect("pattern");
        return (!re.is_match(raw)).then_some("Add your app name and a contact email, e.g. climbOS ops@example.com.");
    }
    if raw.chars().count() < 8 {
        Some("That key looks too short. Paste the whole key.")
    } else if raw.chars().any(char::is_whitespace) {
        Some("Keys don't contain spaces. Check what you pasted.")
    } else {
        None
    }
}

fn last4(s: &str) -> String {
    let c: Vec<char> = s.trim().chars().collect();
    c[c.len().saturating_sub(4)..].iter().collect()
}

/// "1,234" as `toLocaleString("en-GB")` writes whole numbers.
pub fn grouped(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, ch) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    if n < 0 {
        format!("-{out}")
    } else {
        out
    }
}

async fn admin(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let action = req.path.trim_start_matches("/__climbos/admin/").to_string();
    let b = req.json()?;
    let b = if b.is_object() { b } else { json!({}) };
    let (ctx, caller) = (&req.ctx, &req.caller);
    if admin_role_of(ctx, caller).await.is_none() {
        return Ok(fail_with(403, "Only an Owner or Admin can do this."));
    }
    let f = |k: &str, max: usize| trim_field(&b, k, max);
    Ok(match action.as_str() {
        // Admin › API keys: a platform key, sealed here; the database stores ciphertext and the last four characters.
        "secret" => {
            let provider = f("provider", 40);
            if !SECRET_PROVIDERS.contains(&provider.as_str()) {
                return Ok(fail("Choose a provider."));
            }
            let label = f("label", 80);
            if label.is_empty() {
                return Ok(fail("Give the key a label, such as Production."));
            }
            let raw = f("key", 1000);
            if let Some(p) = key_problem(&raw, &provider) {
                return Ok(fail(p));
            }
            let Some(sealed) = seal_for(ctx, &raw) else { return Ok(fail(NO_KEY)) };
            run(ctx, caller, "admin_add_secret", &[("provider_in", json!(provider)), ("label_in", json!(label)), ("ciphertext_in", json!(sealed)), ("last4_in", json!(last4(&raw)))], "Key saved.").await
        }
        "secret/rotate" => {
            let id = f("id", 60);
            if !is_uuid(&id) {
                return Ok(fail("Key not found."));
            }
            let raw = f("key", 1000);
            if let Some(p) = key_problem(&raw, &f("provider", 40)) {
                return Ok(fail(p));
            }
            let Some(sealed) = seal_for(ctx, &raw) else { return Ok(fail(NO_KEY)) };
            run(ctx, caller, "admin_rotate_secret", &[("secret_id", json!(id)), ("ciphertext_in", json!(sealed)), ("last4_in", json!(last4(&raw)))], "Key replaced.").await
        }
        // A bridge token or a mailbox password, sealed here; the page saves the ciphertext with its own admin_* call.
        "seal" => {
            let value = super::text(b.get("value"));
            if value.is_empty() || value.chars().count() > 4000 {
                return Ok(fail("Nothing to save."));
            }
            match seal_for(ctx, &value) {
                Some(sealed) => Reply::ok(json!({ "sealed": sealed })),
                None => fail(NO_SECRET_KEY),
            }
        }
        "credits" => {
            let ws = f("ws", 60);
            if !is_uuid(&ws) {
                return Ok(fail("Workspace not found."));
            }
            let raw: String = f("amount", 12).chars().filter(|c| *c != ',' && !c.is_whitespace()).collect();
            let digits = raw.strip_prefix('-').unwrap_or(&raw);
            let Some(amount) = (!digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())).then(|| raw.parse::<i64>().ok()).flatten() else {
                return Ok(fail("Enter a whole number. Use a minus sign to remove credits."));
            };
            if amount == 0 || amount.abs() > 10_000_000 {
                return Ok(fail("Enter a number between 1 and 10,000,000 (or the negative)."));
            }
            let note = f("note", 300);
            let message = if amount > 0 { format!("Granted {} credits.", grouped(amount)) } else { format!("Removed {} credits.", grouped(amount.abs())) };
            run(ctx, caller, "admin_adjust_credits", &[("ws", json!(ws)), ("amount", json!(amount)), ("note", if note.is_empty() { Value::Null } else { json!(note) }), ("ref", Value::Null)], &message).await
        }
        // Admin › Workspaces › AI: the workspace's own AI key, checked with the provider, then sealed.
        "ai-key" => {
            let ws = f("ws", 60);
            if !is_uuid(&ws) {
                return Ok(fail("Workspace not found."));
            }
            let provider = f("provider", 40);
            let Some(label) = own_key_label(&provider) else { return Ok(fail("Choose a provider.")) };
            let key = super::text(b.get("key")).trim().to_string();
            if let Some(problem) = verify_ai_key(&provider, &key, &AiKeyUrls::default()).await {
                return Ok(fail(&problem));
            }
            let Some(sealed) = seal_for(ctx, &key) else { return Ok(fail(NO_KEY)) };
            run(
                ctx,
                caller,
                "admin_save_ai_key",
                &[("ws", json!(ws)), ("provider_in", json!(provider)), ("label", json!(label)), ("secret", json!(sealed)), ("last4", json!(last4(&key)))],
                "Key saved. This workspace's AI now runs on it and uses no credits.",
            )
            .await
        }
        "ai-cap" => {
            let ws = f("ws", 60);
            if !is_uuid(&ws) {
                return Ok(fail("Workspace not found."));
            }
            let raw: String = f("cap", 10).chars().filter(|c| *c != ',' && !c.is_whitespace()).collect();
            let cap: Option<i64> = if raw.is_empty() {
                None
            } else {
                match raw.parse::<f64>() {
                    Ok(v) if v.fract() == 0.0 && (0.0..=100_000.0).contains(&v) => Some(v as i64),
                    _ => return Ok(fail("Use a whole number from 0 to 100,000, or leave it empty for the default.")),
                }
            };
            let message = match cap {
                None => "Daily limit reset to the default.".to_string(),
                Some(c) => format!("Daily limit set to {} credits.", grouped(c)),
            };
            run(ctx, caller, "admin_set_ai_daily_cap", &[("ws", json!(ws)), ("cap", json!(cap))], &message).await
        }
        "domain" => add_domain(ctx, caller, &b).await,
        "domain/check" => check_domain(ctx, caller, &b).await,
        "domain/remove" => remove_domain(ctx, caller, &b).await,
        // Admin › Outreach engine: a Yahoo (or other IMAP) seed mailbox with an app password.
        "seed-mailbox" => {
            let address = f("address", 320).to_lowercase();
            let password = f("password", 200);
            let purposes: Vec<String> = b.get("purposes").and_then(Value::as_array).map(|a| a.iter().map(|p| super::text(Some(p))).filter(|p| ["warmup", "placement", "dmarc"].contains(&p.as_str())).collect()).unwrap_or_default();
            let re = regex::Regex::new(r"^[^@\s]+@[^@\s]+\.[^@\s]+$").expect("pattern");
            if !re.is_match(&address) {
                return Ok(fail("Enter the mailbox's address."));
            }
            if password.chars().count() < 8 {
                return Ok(fail("Enter the mailbox's app password."));
            }
            if purposes.is_empty() {
                return Ok(fail("Pick what the mailbox is for."));
            }
            let Some(sealed) = seal_for(ctx, &json!({ "password": password }).to_string()) else { return Ok(fail(NO_SECRET_KEY)) };
            run(
                ctx,
                caller,
                "admin_save_seed_mailbox",
                &[("provider_in", json!("yahoo")), ("address_in", json!(address)), ("purposes_in", json!(purposes)), ("auth_in", json!("imap")), ("secret_in", json!(sealed)), ("scopes_in", json!(Vec::<String>::new()))],
                &format!("Added {address}."),
            )
            .await
        }
        // Admin › Platform status: which settings this Mac has, by name only (never a value).
        "status" => {
            let re = regex::Regex::new(r"^[A-Z][A-Z0-9_]{1,63}$").expect("pattern");
            let names: Vec<String> = b.get("names").and_then(Value::as_array).map(|a| a.iter().map(|n| super::text(Some(n))).filter(|n| re.is_match(n)).take(200).collect()).unwrap_or_default();
            let mut set: Vec<String> = names.iter().filter(|n| env_value(ctx, n).is_some_and(|v| !v.trim().is_empty())).cloned().collect();
            // Always there in the Mac app: the background worker and the database (its local stand-in for Supabase).
            for n in ["WORKER_ENABLED", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] {
                if (names.iter().any(|x| x == n) || n == "WORKER_ENABLED") && !set.iter().any(|x| x == n) {
                    set.push(n.into());
                }
            }
            Reply::ok(json!({ "set": set }))
        }
        _ => Reply::message(404, "Not found."),
    })
}

// ------------------------------------------------------------------------------------------------ AI keys

/// The workspace's own-key providers (ai-features.ts OWN_KEY_PROVIDERS): their labels.
pub fn own_key_label(provider: &str) -> Option<&'static str> {
    match provider {
        "ai_anthropic" => Some("Anthropic (Claude)"),
        "ai_openai" => Some("OpenAI"),
        "ai_google" => Some("Google Gemini"),
        _ => None,
    }
}

/// Where the key checks go (tests point them at a local server).
pub struct AiKeyUrls {
    pub anthropic: String,
    pub google: String,
    pub openai: String,
}

impl Default for AiKeyUrls {
    fn default() -> Self {
        AiKeyUrls {
            anthropic: "https://api.anthropic.com/v1/models?limit=1".into(),
            google: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1".into(),
            openai: "https://api.openai.com/v1/models".into(),
        }
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default()
}

/// Checks an own key with one free request (listing models; no tokens used): None when it works, else what to say
/// (ai-features.ts verifyAiKey). The key goes in a header, never in the address.
pub async fn verify_ai_key(provider: &str, key: &str, urls: &AiKeyUrls) -> Option<String> {
    let label = own_key_label(provider)?;
    let k = key.trim();
    if k.chars().count() < 20 || k.chars().any(char::is_whitespace) {
        return Some("That doesn't look like an API key. Copy the whole key and paste it again.".into());
    }
    let req = match provider {
        "ai_anthropic" => http().get(&urls.anthropic).header("x-api-key", k).header("anthropic-version", "2023-06-01"),
        "ai_google" => http().get(&urls.google).header("x-goog-api-key", k),
        _ => http().get(&urls.openai).header("authorization", format!("Bearer {k}")),
    };
    match req.timeout(Duration::from_secs(10)).send().await {
        Ok(res) if res.status().is_success() => None,
        Ok(res) => Some(match res.status().as_u16() {
            401 | 403 => format!("{label} didn't accept that key. Check it's active and copied in full."),
            429 => format!("{label} says this key is over its rate limit or out of credit."),
            s => format!("{label} returned an error ({s}). Please try again."),
        }),
        Err(_) => Some(format!("We couldn't reach {label}. Please try again.")),
    }
}

// ------------------------------------------------------------------------------------------------ sending domains

/// Lowercase bare domain from what was typed (an address, URL or domain), or None (sending-domains.ts).
pub fn normalise_domain(raw: &str) -> Option<String> {
    let mut d = raw.trim().to_lowercase();
    if d.contains('@') {
        d = d.rsplit('@').next().unwrap_or("").to_string();
    }
    let scheme = regex::Regex::new(r"^[a-z]+://").expect("pattern");
    d = scheme.replace(&d, "").to_string();
    let d = d.split(['/', '?', '#', ':']).next().unwrap_or("").trim_end_matches('.').to_string();
    if d.len() < 4 || d.len() > 253 {
        return None;
    }
    let label = regex::Regex::new(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$").expect("pattern");
    let labels: Vec<&str> = d.split('.').collect();
    if labels.len() < 2 || !labels.iter().all(|l| label.is_match(l)) {
        return None;
    }
    let tld = labels.last()?;
    (tld.len() >= 2 && tld.len() <= 63 && tld.bytes().all(|b| b.is_ascii_lowercase())).then_some(d)
}

/// The part before the @, lowercased, or None if it isn't a plain mailbox name.
pub fn normalise_local_part(raw: &str) -> Option<String> {
    let l = raw.trim().to_lowercase();
    regex::Regex::new(r"^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$").expect("pattern").is_match(&l).then_some(l)
}

/// A domain's status in climbOS words (sending-domains.ts toStatus).
fn to_status(s: &Value) -> &'static str {
    match s.as_str() {
        Some("partially_verified") => "pending",
        Some("partially_failed") => "failed",
        Some("not_started") => "not_started",
        Some("verified") => "verified",
        Some("failed") => "failed",
        Some("temporary_failure") => "temporary_failure",
        _ => "pending",
    }
}

fn dns_records(raw: &Value) -> Value {
    let Some(a) = raw.as_array() else { return json!([]) };
    Value::Array(
        a.iter()
            .take(20)
            .filter(|o| o.get("name").is_some_and(Value::is_string) && o.get("value").is_some_and(Value::is_string))
            .map(|o| {
                let mut r = Map::new();
                r.insert("record".into(), json!(super::text(o.get("record"))));
                r.insert("name".into(), o["name"].clone());
                r.insert("type".into(), json!(super::text(o.get("type"))));
                r.insert("value".into(), o["value"].clone());
                if o.get("priority").is_some_and(Value::is_number) {
                    r.insert("priority".into(), o["priority"].clone());
                }
                if o.get("status").is_some_and(Value::is_string) {
                    r.insert("status".into(), o["status"].clone());
                }
                Value::Object(r)
            })
            .collect(),
    )
}

/// One of Resend's domains, as climbOS keeps it.
#[derive(Debug, Clone, PartialEq)]
pub struct ResendDomain {
    pub id: String,
    pub status: &'static str,
    pub records: Value,
}

/// Resend's domains API (sending-domains.ts resendDomains): create, get, verify, remove.
pub struct Resend {
    pub key: String,
    pub base: String,
}

impl Resend {
    async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
        let mut r = http().request(method, format!("{}{path}", self.base)).header("authorization", format!("Bearer {}", self.key)).header("content-type", "application/json");
        if let Some(b) = body {
            r = r.body(b.to_string());
        }
        let res = r.send().await.map_err(|e| e.to_string())?;
        let status = res.status();
        let j: Value = res.text().await.ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
        if !status.is_success() {
            return Err(j.get("message").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| format!("Resend request failed ({}).", status.as_u16())));
        }
        Ok(j)
    }

    fn domain(j: &Value) -> ResendDomain {
        ResendDomain { id: super::text(j.get("id")), status: to_status(j.get("status").unwrap_or(&Value::Null)), records: dns_records(j.get("records").unwrap_or(&Value::Null)) }
    }

    pub async fn create(&self, name: &str) -> Result<ResendDomain, String> {
        Ok(Self::domain(&self.call(reqwest::Method::POST, "/domains", Some(json!({ "name": name }))).await?))
    }

    pub async fn get(&self, id: &str) -> Result<ResendDomain, String> {
        Ok(Self::domain(&self.call(reqwest::Method::GET, &format!("/domains/{}", urlencode(id)), None).await?))
    }

    pub async fn verify(&self, id: &str) -> Result<(), String> {
        self.call(reqwest::Method::POST, &format!("/domains/{}/verify", urlencode(id)), None).await.map(|_| ())
    }

    pub async fn remove(&self, id: &str) -> Result<(), String> {
        self.call(reqwest::Method::DELETE, &format!("/domains/{}", urlencode(id)), None).await.map(|_| ())
    }
}

fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20")
}

/// Where Resend is (tests set CLIMBOS_TEST_RESEND_URL on the context's env).
fn resend_base(ctx: &Ctx) -> String {
    env_value(ctx, "CLIMBOS_RESEND_BASE").unwrap_or_else(|| "https://api.resend.com".into())
}

/// The Resend API: RESEND_API_KEY on this Mac, else the active platform key (opened here, audited).
async fn resend(ctx: &Ctx, caller: &Caller) -> Option<Resend> {
    let base = resend_base(ctx);
    if let Some(k) = env_value(ctx, "RESEND_API_KEY").map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        return Some(Resend { key: k, base });
    }
    let sealed = call_as(ctx, caller, "admin_secret_ciphertext", &[("provider_in", json!("resend"))]).await.ok()?;
    let key = secrets::open(sealed.as_str()?, &secrets::connections_key(&ctx.data_dir)?, None).ok()?;
    Some(Resend { key, base })
}

async fn add_domain(ctx: &Ctx, caller: &Caller, b: &Value) -> Reply {
    let ws = trim_field(b, "ws", 60);
    if !is_uuid(&ws) {
        return fail("Workspace not found.");
    }
    let Some(domain) = normalise_domain(&trim_field(b, "domain", 260)) else { return fail("Enter a domain like yourbusiness.com.") };
    if domain == "climbos.app" || domain.ends_with(".climbos.app") {
        return fail("Use the business's own domain.");
    }
    let local = trim_field(b, "from_local", 64);
    let Some(local) = normalise_local_part(if local.is_empty() { "hello" } else { &local }) else {
        return fail("The address before the @ can use letters, numbers, dots, dashes and underscores.");
    };
    let id = match call_as(ctx, caller, "admin_add_sending_domain", &[("ws", json!(ws)), ("domain_in", json!(domain)), ("from_local_in", json!(local))]).await {
        Ok(v) => super::text(Some(&v)),
        Err(e) => return fail(&readable(&e, "We couldn't add that domain. Please try again.")),
    };
    let Some(api) = resend(ctx, caller).await else {
        return ok(&format!("Added {domain}. Resend isn't set up on this Mac (see Platform status), so the DNS records shown are the usual outline."));
    };
    let recorded = async {
        let d = api.create(&domain).await?;
        call_as(ctx, caller, "admin_record_sending_domain", &[("domain_id", json!(id)), ("provider_id_in", json!(d.id)), ("status_in", json!(d.status)), ("records_in", d.records)]).await.map_err(|e| e.text().to_string())?;
        Ok::<(), String>(())
    }
    .await;
    if let Err(e) = recorded {
        eprintln!("[admin] sending domain create failed: {e}");
        return fail("Added here, but Resend didn't accept it. Check the domain, remove it and try again.");
    }
    ok(&format!("Added {domain}. Send the DNS records below to the customer, then check again."))
}

async fn check_domain(ctx: &Ctx, caller: &Caller, b: &Value) -> Reply {
    let id = trim_field(b, "id", 60);
    if !is_uuid(&id) {
        return fail("Domain not found.");
    }
    // The domain and its Resend id come from the database (the engine's own read), not the form.
    let row = match ctx.query("select domain, provider_id from public.sending_domains where id = $1", &[json!(id)]).await {
        Ok(rows) => rows.into_iter().next(),
        Err(e) => return fail(&readable(&e, AGAIN)),
    };
    let Some(row) = row else { return fail("Domain not found.") };
    let domain = super::text(row.get("domain"));
    let provider_id = row.get("provider_id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    let Some(api) = resend(ctx, caller).await else { return fail("Resend isn't set up on this Mac. See Platform status.") };
    enum E {
        Db(ApiError),
        Net(String),
    }
    let out = async {
        let pid = match &provider_id {
            Some(p) => p.clone(),
            None => api.create(&domain).await.map_err(E::Net)?.id,
        };
        if provider_id.is_some() {
            api.verify(&pid).await.map_err(E::Net)?;
        }
        let fresh = api.get(&pid).await.map_err(E::Net)?;
        call_as(ctx, caller, "admin_record_sending_domain", &[("domain_id", json!(id)), ("provider_id_in", json!(pid)), ("status_in", json!(fresh.status)), ("records_in", fresh.records.clone())]).await.map_err(E::Db)?;
        Ok::<&str, E>(fresh.status)
    }
    .await;
    match out {
        Ok("verified") => ok(&format!("{domain} is verified. The workspace's journeys now send from it.")),
        Ok(_) => ok("Not verified yet. DNS changes can take a few hours; check again later."),
        Err(E::Db(e)) => fail(&readable(&e, AGAIN)),
        Err(E::Net(e)) => {
            eprintln!("[admin] sending domain check failed: {e}");
            fail("We couldn't check with Resend. Try again in a minute.")
        }
    }
}

async fn remove_domain(ctx: &Ctx, caller: &Caller, b: &Value) -> Reply {
    let id = trim_field(b, "id", 60);
    if !is_uuid(&id) {
        return fail("Domain not found.");
    }
    // A set-returning function: read its rows as a table.
    let row = match ctx.query_as(caller, "select domain, provider_id from public.admin_remove_sending_domain(domain_id => $1)", &[json!(id)]).await {
        Ok(rows) => rows.into_iter().next(),
        Err(e) => return fail(&readable(&e, AGAIN)),
    };
    let provider_id = row.as_ref().and_then(|r| r.get("provider_id")).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    if let Some(pid) = provider_id {
        if let Some(api) = resend(ctx, caller).await {
            if let Err(e) = api.remove(&pid).await {
                eprintln!("[admin] sending domain remove failed: {e}");
            }
        }
    }
    let name = row.as_ref().and_then(|r| r.get("domain")).and_then(Value::as_str).unwrap_or("the domain").to_string();
    ok(&format!("Removed {name}. Journeys send from the shared climbOS domain again."))
}

// ------------------------------------------------------------------------------------------------ account deletion

/// The files of a storage folder (`<data>/storage/<bucket>/<prefix>`), names only.
fn list_files(data_dir: &Path, bucket: &str, prefix: &str) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(data_dir.join("storage").join(bucket).join(prefix)) else { return Vec::new() };
    rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| !n.ends_with(".__meta")).collect()
}

fn remove_file(data_dir: &Path, bucket: &str, key: &str) {
    let path = data_dir.join("storage").join(bucket).join(key);
    let _ = std::fs::remove_file(&path);
    let mut meta = path.into_os_string();
    meta.push(".__meta");
    let _ = std::fs::remove_file(meta);
}

/// Settings › Sign-in & security › Delete my account. The team's Owner can't leave while others are on the team;
/// otherwise the person's photos and their local sign-in record go (their profile, memberships and settings with it),
/// then this Mac signs out.
async fn delete_account(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    let b = req.json()?;
    let id = req.caller.sub().unwrap_or("").to_string();
    if !is_uuid(&id) {
        return Ok(fail_with(401, "Sign in first."));
    }
    if trim_field(&b, "confirm", 40).to_lowercase() != "delete my account" {
        return Ok(fail("Type \"delete my account\" to confirm."));
    }
    let blockers = match req.ctx.query_as(&req.caller, "select * from public.account_deletion_blockers()", &[]).await {
        Ok(rows) => rows,
        Err(_) => return Ok(fail("We couldn't check your workspaces. Try again.")),
    };
    if !blockers.is_empty() {
        return Ok(fail("You're the team's Owner. Hand ownership to someone else in Settings › Team first."));
    }
    for name in list_files(&req.ctx.data_dir, "avatars", &id) {
        remove_file(&req.ctx.data_dir, "avatars", &format!("{id}/{name}"));
    }
    if let Err(e) = req.ctx.query("delete from auth.users where id = $1", &[json!(id)]).await {
        eprintln!("[account] delete failed: {}", e.text());
        return Ok(fail("We couldn't delete your account. Try again."));
    }
    super::sign_out(&req.ctx, &req.caller);
    Ok(ok("Your account was deleted."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domains_and_numbers_read_as_the_web_app() {
        assert_eq!(normalise_domain("Hello@Shop.Example.COM"), Some("shop.example.com".into()));
        assert_eq!(normalise_domain("https://example.co.uk/path?x"), Some("example.co.uk".into()));
        assert_eq!(normalise_domain("example.com."), Some("example.com".into()));
        assert_eq!(normalise_domain("localhost"), None);
        assert_eq!(normalise_domain("bad_label.com"), None);
        assert_eq!(normalise_domain("example.c0m"), None);
        assert_eq!(normalise_local_part(" Hello.Team "), Some("hello.team".into()));
        assert_eq!(normalise_local_part("-x"), None);
        assert_eq!(grouped(1234567), "1,234,567");
        assert_eq!(grouped(-1000), "-1,000");
        assert_eq!(grouped(999), "999");
        assert_eq!(last4(" sk-abcdef1234 "), "1234");
        assert_eq!(key_problem("short", "openai"), Some("That key looks too short. Paste the whole key."));
        assert_eq!(key_problem("has a space", "openai"), Some("Keys don't contain spaces. Check what you pasted."));
        assert_eq!(key_problem("climbOS ops@example.com", "sec_user_agent"), None);
        assert!(key_problem("climbOS", "sec_user_agent").is_some());
        assert_eq!(to_status(&json!("partially_verified")), "pending");
        assert_eq!(to_status(&json!("weird")), "pending");
        let recs = dns_records(&json!([{ "record": "SPF", "name": "send.x.com", "type": "MX", "value": "v", "priority": 10 }, { "name": 1 }]));
        assert_eq!(recs, json!([{ "record": "SPF", "name": "send.x.com", "type": "MX", "value": "v", "priority": 10 }]));
    }
}
