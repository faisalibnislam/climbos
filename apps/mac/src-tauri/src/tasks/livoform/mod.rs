//! livoform_import (apps/worker/src/tasks/livoform-import.ts): "Import new responses" handed over by a page. Payload
//! (on the job request): {}; the workspace's Livoform connection is the one imported.
//!
//! A port of @climbos/insights/livoform `importLivoformResponses`: renew the tokens when due (saved at once, since
//! Livoform rotates the refresh token), read new responses, add contacts for new emails (with the consent given),
//! import the answers as feedback with their sentiment and key phrases (insights.rs), and record how far it got
//! (set_connection_settings). It runs as the person who asked, so the same RPCs, editor checks and row-level security
//! apply; each step is its own short transaction.
//!
//! Settings: CONNECTIONS_KEY, and LIVOFORM_CLIENT_ID or APP_URL (public https) as on the web app, plus LIVOFORM_URL
//! when it isn't livoform.com.

pub mod insights;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};

use regex::Regex;
use serde_json::{json, Map, Value};

use super::ads::rules::{jnum, js_round, redact_string};
use super::http::{Http, HttpRequest};
use super::request::{run_request, ReqError};
use super::{js, TaskCtx, TaskFuture, TaskResult};
use insights::{js_trim, JS_WS};

pub const LIVOFORM_NOT_SET_UP: &str = "Importing from Livoform isn't set up on the background worker yet.";
/// The most responses one import reads.
pub const MAX_LIVOFORM_RESPONSES: usize = 2_000;
const FEEDBACK_BATCH: usize = 1_000;
const TIMEOUT_MS: u64 = 15_000;

// ---------------------------------------------------------------- settings

/// livoform.ts `livoformBaseFrom`.
pub fn base_from(env: &dyn Fn(&str) -> Option<String>) -> String {
    env("LIVOFORM_URL").unwrap_or_else(|| "https://livoform.com".into()).trim_end_matches('/').to_string()
}

/// Livoform only fetches metadata documents over public https.
fn public_https(u: &str) -> bool {
    static LOCAL: OnceLock<Regex> = OnceLock::new();
    let Ok(url) = url::Url::parse(u) else { return false };
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https" && !LOCAL.get_or_init(|| Regex::new(r"(?i)^(localhost|127\.0\.0\.1|\[::1\])$|\.local$|\.internal$").unwrap()).is_match(host)
}

/// livoform.ts `livoformClientIdFrom`: LIVOFORM_CLIENT_ID, else the metadata document's address when APP_URL is public.
pub fn client_id_from(env: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if let Some(id) = env("LIVOFORM_CLIENT_ID") {
        return Some(id);
    }
    let app = env("APP_URL")?.trim_end_matches('/').to_string();
    public_https(&app).then(|| format!("{app}/api/connections/livoform/client"))
}

/// Where Livoform is and who climbOS is to it.
#[derive(Clone)]
pub struct Client {
    pub base: String,
    pub client_id: Option<String>,
    pub http: Arc<dyn Http>,
}

#[derive(Clone)]
pub struct Deps {
    pub key: Option<[u8; 32]>,
    pub client: Client,
    pub now: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl Deps {
    pub fn from_ctx(ctx: &TaskCtx) -> Self {
        let e = |k: &str| ctx.env.get(k);
        Deps {
            key: e("CONNECTIONS_KEY").and_then(|k| crate::api::secrets::parse_key(&k)),
            client: Client { base: base_from(&e), client_id: client_id_from(&e), http: ctx.http.clone() },
            now: Arc::new(|| chrono::Utc::now().timestamp_millis() as f64),
        }
    }
}

// ---------------------------------------------------------------- the API client

/// Why a Livoform step failed.
#[derive(Debug, Clone)]
pub enum LErr {
    /// Livoform answered with an error status (LivoformApiError; the message never includes tokens).
    Api(String, u16),
    /// The database refused (its SQLSTATE).
    Db(String, Option<String>),
    /// Anything else: the network, an answer that isn't JSON, a missing secret.
    Other(String),
}

impl LErr {
    pub fn message(&self) -> String {
        match self {
            LErr::Api(m, _) | LErr::Db(m, _) | LErr::Other(m) => m.clone(),
        }
    }
    /// livoform.ts `isPermanentLivoformError`.
    fn permanent_api(&self) -> bool {
        matches!(self, LErr::Api(_, s) if (400..500).contains(s) && *s != 429)
    }
    /// leads-import.ts `isPermanentDbError`.
    fn permanent_db(&self) -> bool {
        matches!(self, LErr::Db(_, Some(c)) if c == "42501" || c == "22023" || c == "P0002" || c.starts_with("23"))
    }
}

impl From<crate::db::DbError> for LErr {
    fn from(e: crate::db::DbError) -> Self {
        LErr::Db(e.message.clone(), e.code.clone())
    }
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// The token response's fields climbOS uses.
#[derive(Debug, Clone)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: f64,
}

/// livoform.ts `refreshLivoformTokens`.
pub async fn refresh_tokens(c: &Client, refresh: &str) -> Result<Tokens, LErr> {
    let client_id = c.client_id.clone().ok_or_else(|| LErr::Other("Livoform isn't set up.".into()))?;
    let resource = format!("{}/api/v2", c.base);
    let body = form(&[("grant_type", "refresh_token"), ("refresh_token", refresh), ("client_id", &client_id), ("resource", &resource)]);
    let res = c
        .http
        .send(HttpRequest {
            method: "POST".into(),
            url: format!("{}/oauth/token", c.base),
            headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into()), ("accept".into(), "application/json".into())],
            body: body.into_bytes(),
            timeout_ms: TIMEOUT_MS,
            ..Default::default()
        })
        .await
        .map_err(|e| LErr::Other(e.message))?;
    if !res.ok() {
        // { error, error_description }: invalid_grant (spent, expired or revoked) means connect again.
        let code = match res.json().as_ref().and_then(|v| v.get("error")) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(v) => v.to_string(),
        };
        let code = js::slice(&code, 40);
        let extra = if code.is_empty() { String::new() } else { format!(" {code}") };
        return Err(LErr::Api(format!("Livoform token request failed ({}{extra}).", res.status), res.status));
    }
    let t = res.json().ok_or_else(|| LErr::Other("Livoform's answer wasn't JSON.".into()))?;
    let access = t.get("access_token").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or_else(|| LErr::Other("Livoform didn't return an access token.".into()))?;
    Ok(Tokens {
        access_token: access.to_string(),
        refresh_token: t.get("refresh_token").and_then(Value::as_str).map(String::from),
        expires_in: t.get("expires_in").and_then(Value::as_f64).unwrap_or(0.0),
    })
}

async fn api(c: &Client, token: &str, path: &str) -> Result<Value, LErr> {
    let res = c
        .http
        .send(HttpRequest {
            method: "GET".into(),
            url: format!("{}/api/v2{path}", c.base),
            headers: vec![("authorization".into(), format!("Bearer {token}")), ("accept".into(), "application/json".into())],
            timeout_ms: TIMEOUT_MS,
            ..Default::default()
        })
        .await
        .map_err(|e| LErr::Other(e.message))?;
    // Errors are { error: { status, message } }: 401 bad or expired token, 403 missing scope, 404, 429 over the limit.
    if !res.ok() {
        return Err(LErr::Api(format!("Livoform request failed ({}).", res.status), res.status));
    }
    res.json().ok_or_else(|| LErr::Other("Livoform's answer wasn't JSON.".into()))
}

/// A list field (`body.data ?? []`): missing or null is empty; a value that isn't a list is an error, as iterating it is
/// in the TypeScript (text iterates as characters, none of which is a row).
fn list_of(v: Option<&Value>) -> Result<Vec<Value>, LErr> {
    match v {
        None | Some(Value::Null) | Some(Value::String(_)) => Ok(vec![]),
        Some(Value::Array(a)) => Ok(a.clone()),
        Some(_) => Err(LErr::Other("Livoform's answer had an unexpected shape.".into())),
    }
}

/// GET /api/v2/forms: (id, title), newest change first.
async fn list_forms(c: &Client, token: &str) -> Result<Vec<(String, String)>, LErr> {
    let body = api(c, token, "/forms").await?;
    Ok(list_of(body.get("data"))?
        .iter()
        .filter_map(|o| {
            let id = o.get("id")?.as_str()?.to_string();
            let title = o.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or("Untitled form").to_string();
            Some((id, title))
        })
        .collect())
}

/// A question as GET /api/v2/forms/{id} lists it.
#[derive(Debug, Clone, Default)]
pub struct Question {
    pub kind: Option<String>,
    pub title: Option<String>,
    pub key: Option<String>,
}

pub fn questions_of(form: &Value) -> Result<(Option<String>, HashMap<String, Question>), LErr> {
    let mut qs = HashMap::new();
    for q in list_of(form.get("questions"))? {
        let Some(id) = q.get("id").and_then(Value::as_str) else { continue };
        let s = |k: &str| q.get(k).and_then(Value::as_str).map(String::from);
        qs.insert(id.to_string(), Question { kind: s("type"), title: s("title"), key: s("key") });
    }
    Ok((form.get("title").and_then(Value::as_str).map(String::from), qs))
}

/// One form response, reduced to what climbOS keeps.
#[derive(Debug, Clone, PartialEq)]
pub struct LResponse {
    pub id: String,
    pub form_id: String,
    pub form_title: Option<String>,
    pub submitted_at: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub consent: bool,
    pub text: Option<String>,
    pub rating: Option<f64>,
}

impl LResponse {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "formId": self.form_id, "formTitle": self.form_title, "submittedAt": self.submitted_at, "email": self.email,
            "name": self.name, "consent": self.consent, "text": self.text, "rating": self.rating.map(jnum).unwrap_or(Value::Null),
        })
    }
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
        LResponse {
            id: s("id").unwrap_or_default(),
            form_id: s("formId").unwrap_or_default(),
            form_title: s("formTitle"),
            submitted_at: s("submittedAt").unwrap_or_default(),
            email: s("email"),
            name: s("name"),
            consent: v.get("consent") == Some(&Value::Bool(true)),
            text: s("text"),
            rating: v.get("rating").and_then(Value::as_f64),
        }
    }
}

fn email_ok(s: &str) -> bool {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    EMAIL.get_or_init(|| Regex::new(&format!("^[^{JS_WS}@]+@[^{JS_WS}@]+\\.[^{JS_WS}@]+$")).unwrap()).is_match(s)
}

/// Livoform has no consent question type: consent is a yes-no question about marketing consent, answered "Yes".
fn consent_label(s: &str) -> bool {
    static CONSENT: OnceLock<Regex> = OnceLock::new();
    CONSENT
        .get_or_init(|| {
            Regex::new(r"(?i)consent|marketing|newsletter|subscribe|opt[^\n\r\x{2028}\x{2029}]?in|e-?mail (you|me)|send (you|me)|keep (you|me) (posted|updated)|(?-u:\b)(news|offers|promotions)(?-u:\b)").unwrap()
        })
        .is_match(s)
}

/// livoform.ts `answerText`.
fn answer_text(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Array(a)) if a.iter().all(Value::is_string) => Some(a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")),
        _ => None,
    }
}

/// livoform.ts `normaliseResponse`: one response from GET /api/v2/forms/{id}/responses, or None when it can't be read
/// or isn't finished.
pub fn normalise_response(raw: &Value, questions: &HashMap<String, Question>, form_title: Option<&str>) -> Option<LResponse> {
    let r = raw.as_object()?;
    let id = r.get("id").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    let form_id = r.get("formId").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    let submitted = super::commerce::rules::parse_ms(r.get("submittedAt").and_then(Value::as_str)?)?;
    // Partial responses (someone stopped part way) never gave consent or feedback.
    if r.get("complete") == Some(&Value::Bool(false)) {
        return None;
    }
    let empty = Map::new();
    let who = r.get("respondent").and_then(Value::as_object).unwrap_or(&empty);
    let answers: Vec<Value> = r.get("answers").and_then(Value::as_array).cloned().unwrap_or_default();

    let mut email = who.get("email").and_then(Value::as_str).map(js_trim).filter(|e| email_ok(e)).map(str::to_lowercase);
    let mut name = who.get("name").and_then(Value::as_str).map(js_trim).filter(|n| !n.is_empty()).map(|n| js::slice(n, 200));
    let mut consent = false;
    let mut rating: Option<f64> = None;
    let mut texts: Vec<String> = Vec::new();
    for a in &answers {
        let Some(a) = a.as_object() else { continue };
        let q = a.get("questionId").and_then(Value::as_str).and_then(|id| questions.get(id));
        let kind = q.and_then(|q| q.kind.clone()).unwrap_or_default();
        let v = answer_text(a.get("value")).map(|t| js_trim(&t).to_string()).unwrap_or_default();
        if v.is_empty() {
            continue;
        }
        match kind.as_str() {
            "email" => {
                if email.is_none() && email_ok(&v) {
                    email = Some(v.to_lowercase());
                }
            }
            "name" => {
                if name.is_none() {
                    name = Some(js::slice(&v, 200));
                }
            }
            "yes-no" => {
                let key = a.get("key").and_then(Value::as_str).map(String::from).or_else(|| q.and_then(|q| q.key.clone())).unwrap_or_default();
                let question = a.get("question").and_then(Value::as_str).map(String::from).or_else(|| q.and_then(|q| q.title.clone())).unwrap_or_default();
                if consent_label(&format!("{key} {question}")) && v == "Yes" {
                    consent = true;
                }
            }
            "short-text" | "long-text" => texts.push(v),
            "rating" | "scale" if rating.is_none() => {
                // Ratings are 1–5 by default (up to 10), scales 1–5 and 0–10 for NPS: anything above 5 is out of 10.
                let n = js::number(Some(&Value::String(v)));
                if n.is_finite() && n >= 0.0 {
                    rating = Some(js_round((n / if n > 5.0 { 10.0 } else { 5.0 }).min(1.0) * 5.0 * 10.0) / 10.0);
                }
            }
            _ => {}
        }
    }
    let text = js::slice(&texts.join("\n\n"), 10_000);
    Some(LResponse {
        id: id.into(),
        form_id: form_id.into(),
        form_title: form_title.map(String::from),
        submitted_at: js::iso(submitted),
        email,
        name,
        consent,
        text: (!text.is_empty()).then_some(text),
        rating,
    })
}

/// livoform.ts `listLivoformResponses`: finished responses after `since`, oldest first, up to `max`.
async fn list_responses(c: &Client, token: &str, form_id: &str, since: Option<&str>, max: usize) -> Result<Vec<LResponse>, LErr> {
    let form_body = api(c, token, &format!("/forms/{}", encode_uri_component(form_id))).await?;
    let (title, questions) = questions_of(&form_body)?;
    let after = since.and_then(super::commerce::rules::parse_ms);
    let mut out: Vec<LResponse> = Vec::new();
    let mut cursor: Option<String> = None;
    let mut page = 0;
    while page < 20 && out.len() < max {
        let mut pairs = vec![("limit", "100")];
        if let Some(s) = since {
            pairs.push(("since", s));
        }
        if let Some(cur) = &cursor {
            pairs.push(("cursor", cur));
        }
        let body = api(c, token, &format!("/forms/{}/responses?{}", encode_uri_component(form_id), form(&pairs))).await?;
        if !body.is_object() {
            return Err(LErr::Other("Livoform's answer had an unexpected shape.".into()));
        }
        for raw in list_of(body.get("data"))? {
            if let Some(r) = normalise_response(&raw, &questions, title.as_deref()) {
                let at = super::commerce::rules::parse_ms(&r.submitted_at);
                if !matches!((at, after), (Some(a), Some(b)) if a <= b) {
                    out.push(r);
                }
            }
        }
        cursor = body.get("next").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        if cursor.is_none() {
            break;
        }
        page += 1;
    }
    out.truncate(max);
    out.sort_by(|a, b| js::locale_compare(&a.submitted_at, &b.submitted_at));
    Ok(out)
}

/// livoform.ts `contactsToCreate`: one per email not already known, keeping consent only when given.
pub fn contacts_to_create(responses: &[LResponse], known: &HashSet<String>) -> Vec<Value> {
    let mut seen = known.clone();
    let mut rows = Vec::new();
    for r in responses {
        let Some(email) = &r.email else { continue };
        if !seen.insert(email.clone()) {
            continue;
        }
        rows.push(json!({
            "email": email,
            "full_name": r.name,
            "kind": "consumer",
            "consent": if r.consent { "opted_in" } else { "none" },
            "consent_source": if r.consent { json!(format!("Livoform form {}", r.form_title.clone().unwrap_or_else(|| r.form_id.clone()))) } else { Value::Null },
            "consent_at": if r.consent { json!(r.submitted_at) } else { Value::Null },
            "source": { "kind": "livoform", "form": r.form_id, "response": r.id },
        }));
    }
    rows
}

/// livoform.ts `feedbackRows`: responses with free text, linked to their contact.
pub fn feedback_rows(responses: &[LResponse], contact_by_email: &HashMap<String, String>) -> Vec<Value> {
    responses
        .iter()
        .filter_map(|r| {
            let text = r.text.as_ref()?;
            Some(json!({
                "source": "livoform",
                "external_id": js::slice(&format!("{}:{}", r.form_id, r.id), 200),
                "contact_id": r.email.as_ref().and_then(|e| contact_by_email.get(e)),
                "author": r.name,
                "rating": r.rating.map(jnum).unwrap_or(Value::Null),
                "text": text,
                "created_at": r.submitted_at,
            }))
        })
        .collect()
}

// ---------------------------------------------------------------- the import (importLivoformResponses)

/// livoform.ts `LivoformImportResult`.
#[derive(Debug)]
pub enum ImportResult {
    Unreachable(LErr),
    None,
    FeedbackFailed { responses: usize, added: usize, error: LErr },
    Done { responses: usize, added: usize, feedback: usize },
}

/// livoform.ts `livoformImportMessage`: Ok(text) or Err(text).
pub fn import_message(r: &ImportResult) -> Result<String, String> {
    match r {
        ImportResult::Unreachable(_) => Err("We couldn't reach Livoform. Try again, or reconnect it.".into()),
        ImportResult::None => Ok("No new responses since the last import.".into()),
        ImportResult::FeedbackFailed { .. } => Err("Contacts were added, but the answers couldn't be saved. Try again.".into()),
        ImportResult::Done { responses, added, feedback } => Ok(format!("Imported {responses} responses: {added} new contacts, {feedback} pieces of feedback.")),
    }
}

const STOPPED: &str = "Stopped before importing; it will run again.";

/// Storage for one import: SQL as the person who asked (the worker's LivoformImportPort).
struct Port<'a> {
    ctx: &'a TaskCtx,
    key: [u8; 32],
    user: String,
    ws: String,
    conn_id: String,
    external_id: Value,
    account_label: Value,
    scopes: Value,
    settings: Value,
}

impl Port<'_> {
    async fn tokens(&self) -> Result<Value, LErr> {
        let mut q = self.ctx.db.as_user(&self.user).await?;
        let sealed = q.row("select public.connection_secret($1) as s", &[json!(self.conn_id)]).await?.and_then(|r| r.get("s").and_then(Value::as_str).map(String::from));
        q.commit().await?;
        let sealed = sealed.ok_or_else(|| LErr::Other("secret".into()))?;
        let plain = crate::api::secrets::open(&sealed, &self.key, None).map_err(LErr::Other)?;
        serde_json::from_str(&plain).map_err(|e| LErr::Other(e.to_string()))
    }

    async fn save_tokens(&self, next: &Value) -> Result<(), LErr> {
        let sealed = crate::api::secrets::seal(&next.to_string(), &self.key, None).map_err(LErr::Other)?;
        let mut q = self.ctx.db.as_user(&self.user).await?;
        q.query("select public.save_connection($1, 'livoform', $2, $3, $4, $5, '{}'::jsonb)", &[json!(self.ws), self.external_id.clone(), self.account_label.clone(), self.scopes.clone(), json!(sealed)]).await?;
        q.commit().await?;
        Ok(())
    }

    async fn contacts_by_email(&self, emails: &[String]) -> Result<Map<String, Value>, LErr> {
        // Matches lower(email), so it uses the index and finds mixed-case addresses too.
        let mut q = self.ctx.db.as_user(&self.user).await?;
        let m = q.row("select public.contacts_by_email($1, $2::text[]) as m", &[json!(self.ws), json!(emails)]).await?;
        q.commit().await?;
        Ok(m.and_then(|r| r.get("m").and_then(Value::as_object).cloned()).unwrap_or_default())
    }

    /// One insert; when it fails the answers still go in, unlinked.
    async fn insert_contacts(&self, rows: &[Value]) -> Vec<(String, Option<String>)> {
        let r: Result<Vec<Value>, LErr> = async {
            let mut q = self.ctx.db.as_user(&self.user).await?;
            let rows = q
                .query(
                    "insert into public.contacts (workspace_id, email, full_name, kind, consent, consent_source, consent_at, source)
                   select $1, x.email, x.full_name, x.kind, x.consent::public.consent_basis, x.consent_source, x.consent_at, x.source
                   from jsonb_to_recordset($2::jsonb) as x(email text, full_name text, kind text, consent text, consent_source text, consent_at timestamptz, source jsonb)
                   returning id, email",
                    &[json!(self.ws), json!(Value::Array(rows.to_vec()).to_string())],
                )
                .await?;
            q.commit().await?;
            Ok(rows)
        }
        .await;
        match r {
            Ok(rows) => rows.iter().map(|r| (r.get("id").and_then(Value::as_str).unwrap_or("").to_string(), r.get("email").and_then(Value::as_str).map(String::from))).collect(),
            Err(e) => {
                self.ctx.log.warn("livoform contacts insert failed", Some(json!({ "connection_id": self.conn_id, "error": redact_string(&e.message()) })));
                vec![]
            }
        }
    }

    async fn import_feedback(&self, rows: &[Value]) -> Result<usize, LErr> {
        let mut q = self.ctx.db.as_user(&self.user).await?;
        let n = q.row("select public.import_feedback($1, $2::jsonb) as n", &[json!(self.ws), json!(Value::Array(rows.to_vec()).to_string())]).await?;
        q.commit().await?;
        Ok(n.map(|r| super::db::num(&r, "n")).unwrap_or(0.0) as usize)
    }

    async fn mark_imported(&self, last_import_at: &str, last_run_at: &str) -> Result<(), LErr> {
        let mut next = self.settings.as_object().cloned().unwrap_or_default();
        next.insert("lastImportAt".into(), json!(last_import_at));
        next.insert("lastImportRunAt".into(), json!(last_run_at));
        let mut q = self.ctx.db.as_user(&self.user).await?;
        q.query("select public.set_connection_settings($1, $2::jsonb)", &[json!(self.conn_id), json!(Value::Object(next).to_string())]).await?;
        q.commit().await?;
        Ok(())
    }
}

/// Renews the tokens when due and reads every form's new responses.
async fn read_responses(client: &Client, port: &Port<'_>, since: Option<&str>, now: &(dyn Fn() -> f64 + Send + Sync)) -> Result<Vec<LResponse>, LErr> {
    let tokens = port.tokens().await?;
    let mut access = tokens.get("access").and_then(Value::as_str).unwrap_or("").to_string();
    let refresh = tokens.get("refresh").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    let expires = tokens.get("expiresAt").and_then(Value::as_f64).filter(|e| *e != 0.0);
    if let Some(refresh) = refresh {
        if expires.is_none_or(|e| e < now() + 60_000.0) {
            let t = refresh_tokens(client, &refresh).await?;
            access = t.access_token.clone();
            // Keep the newest refresh token if Livoform rotates it.
            let expires_at = if t.expires_in != 0.0 && !t.expires_in.is_nan() { jnum(now() + t.expires_in * 1000.0) } else { Value::Null };
            port.save_tokens(&json!({ "refresh": t.refresh_token.unwrap_or(refresh), "access": access, "expiresAt": expires_at })).await?;
        }
    }
    let mut responses: Vec<LResponse> = Vec::new();
    for (id, _) in list_forms(client, &access).await? {
        if responses.len() >= MAX_LIVOFORM_RESPONSES {
            break;
        }
        let more = list_responses(client, &access, &id, since, MAX_LIVOFORM_RESPONSES - responses.len()).await?;
        responses.extend(more);
    }
    Ok(responses)
}

/// livoform.ts `importLivoformResponses`. Err is an error outside the Livoform steps (the database), or STOPPED.
async fn import(ctx: &TaskCtx, client: &Client, port: &Port<'_>, since: Option<&str>, now: &(dyn Fn() -> f64 + Send + Sync)) -> Result<ImportResult, LErr> {
    let responses = match read_responses(client, port, since, now).await {
        Ok(r) => r,
        Err(e) => return Ok(ImportResult::Unreachable(e)),
    };
    if ctx.stopping() {
        return Err(LErr::Other(STOPPED.into()));
    }
    if responses.is_empty() {
        let at = js::iso(now());
        port.mark_imported(&at, &at).await?;
        return Ok(ImportResult::None);
    }

    // Contacts: find the ones already there by email, add the rest.
    let mut emails: Vec<String> = Vec::new();
    for r in &responses {
        if let Some(e) = &r.email {
            if !emails.contains(e) {
                emails.push(e.clone());
            }
        }
    }
    let mut known: HashMap<String, String> = HashMap::new();
    if !emails.is_empty() {
        for (email, id) in port.contacts_by_email(&emails).await? {
            known.insert(email, id.as_str().map(String::from).unwrap_or_else(|| id.to_string()));
        }
    }
    let fresh = contacts_to_create(&responses, &known.keys().cloned().collect());
    let mut added = 0;
    if !fresh.is_empty() {
        let saved = port.insert_contacts(&fresh).await;
        for (id, email) in &saved {
            if let Some(e) = email.as_ref().filter(|e| !e.is_empty()) {
                known.insert(e.to_lowercase(), id.clone());
            }
        }
        added = saved.len();
    }

    let rows: Vec<Value> = feedback_rows(&responses, &known)
        .into_iter()
        .map(|mut r| {
            let (sentiment, _, themes) = insights::analyse_one(r["text"].as_str().unwrap_or(""), r["rating"].as_f64(), 5);
            r["sentiment"] = jnum(sentiment);
            r["themes"] = json!(themes);
            r
        })
        .collect();
    let mut feedback = 0;
    for batch in rows.chunks(FEEDBACK_BATCH) {
        match port.import_feedback(batch).await {
            Ok(n) => feedback += n,
            Err(error) => return Ok(ImportResult::FeedbackFailed { responses: responses.len(), added, error }),
        }
    }
    let newest = responses.iter().map(|r| r.submitted_at.as_str()).fold(since.unwrap_or(""), |m, s| if s > m { s } else { m }).to_string();
    let run_at = js::iso(now());
    port.mark_imported(if newest.is_empty() { &run_at } else { &newest }, &run_at).await?;
    Ok(ImportResult::Done { responses: responses.len(), added, feedback })
}

// ---------------------------------------------------------------- the task

pub fn livoform_import(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let deps = Deps::from_ctx(&ctx);
        run(&ctx, &deps, &payload).await
    })
}

pub async fn run(ctx: &TaskCtx, deps: &Deps, payload: &Value) -> TaskResult {
    run_request(ctx, "livoform_import", payload, |request, progress| async move {
        let ws = request.workspace_id.clone();
        let Some(user) = request.requested_by.clone() else { return Err(ReqError::permanent("This import has no owner.")) };
        let (Some(key), Some(_)) = (deps.key, deps.client.client_id.as_ref()) else { return Err(ReqError::permanent(LIVOFORM_NOT_SET_UP)) };

        let conn = {
            let mut q = ctx.db.as_user(&user).await?;
            let r = q.row("select id, external_id, account_label, scopes, settings from public.connections where workspace_id = $1 and provider = 'livoform'", &[json!(ws)]).await?;
            q.commit().await?;
            r
        };
        let Some(conn) = conn else { return Err(ReqError::permanent("Connect Livoform first.")) };
        let settings = conn.get("settings").filter(|s| s.is_object()).cloned().unwrap_or(json!({}));
        let conn_id = conn.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let port = Port {
            ctx,
            key,
            user: user.clone(),
            ws: ws.clone(),
            conn_id: conn_id.clone(),
            external_id: conn.get("external_id").cloned().unwrap_or(Value::Null),
            account_label: conn.get("account_label").cloned().unwrap_or(Value::Null),
            scopes: conn.get("scopes").cloned().unwrap_or(Value::Null),
            settings: settings.clone(),
        };
        let meta = |extra: Value| {
            let mut m = json!({ "connection_id": conn_id });
            if let (Some(o), Value::Object(e)) = (m.as_object_mut(), extra) {
                o.extend(e);
            }
            Some(m)
        };

        let since = settings.get("lastImportAt").and_then(Value::as_str).map(String::from);
        progress.report("Importing Livoform responses", Some(if since.is_some() { "new answers since the last import" } else { "all answers" }), None);
        let now = deps.now.clone();
        let result = match import(ctx, &deps.client, &port, since.as_deref(), &*now).await {
            Ok(r) => r,
            Err(LErr::Other(m)) if m == STOPPED => return Err(ReqError::retry(STOPPED)),
            Err(e) => {
                ctx.log.warn("livoform import failed", meta(json!({ "error": redact_string(&e.message()) })));
                if e.permanent_db() {
                    return Err(ReqError::permanent("The import couldn't be saved. Check you can still edit this workspace."));
                }
                return Err(ReqError::retry("The import couldn't be saved. Try again."));
            }
        };
        match import_message(&result) {
            Err(message) => {
                let cause = match &result {
                    ImportResult::Unreachable(e) | ImportResult::FeedbackFailed { error: e, .. } => Some(e),
                    _ => None,
                };
                let what = if matches!(result, ImportResult::Unreachable(_)) { "livoform unreachable" } else { "livoform feedback import failed" };
                ctx.log.warn(what, meta(json!({ "error": cause.map(|e| redact_string(&e.message())) })));
                // A refused grant or token won't work next time either; a network blip or a rate limit might.
                if cause.is_some_and(|e| e.permanent_api() || e.permanent_db()) {
                    Err(ReqError::permanent(message))
                } else {
                    Err(ReqError::retry(message))
                }
            }
            Ok(message) => {
                let (responses, contacts, feedback) = match result {
                    ImportResult::Done { responses, added, feedback } => (responses, added, feedback),
                    _ => (0, 0, 0),
                };
                let counts = json!({ "responses": responses, "contacts": contacts, "feedback": feedback });
                ctx.log.info("livoform import done", meta(counts.clone()));
                let mut out = counts;
                out["message"] = json!(message);
                Ok(out)
            }
        }
    })
    .await
}

#[cfg(test)]
mod tests;
