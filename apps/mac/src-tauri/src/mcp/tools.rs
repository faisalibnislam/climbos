//! The tools Claude gets. Each one runs as the signed-in climbOS person (row-level security and the same database
//! functions the app's own buttons call), on the one workspace the connection belongs to.
//!
//! Nothing here sends, spends, deletes or changes settings by itself:
//! - `send_reply` saves the draft and asks for approval (`request_reply_approval`, kind `outreach.reply`);
//! - `request_campaign_approval` is the campaign's own Send for approval (`request_outreach_approval`);
//! - `enrich` with `include_paid` asks for approval (`request_paid_lookup_approval`, kind `leads.paid_lookup`);
//!   without it, only the free sources run, as when a person leaves "Include paid lookups" off.
//!
//! An Owner or Admin approves in climbOS › Approvals; the approval then runs through the same functions their click
//! would (migration 20261228600000_connect_claude.sql). Contact details follow the app's rules: shown in full,
//! erased people are gone, unsubscribed people say so.

use std::future::Future;
use std::pin::Pin;

use serde_json::{json, Map, Value};

use crate::api::ApiError;

pub type Fut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// What a tool needs from its connection (server.rs `Conn`; tests give their own).
pub trait ToolHost: Send + Sync {
    /// Whether this connection may act right now (its token live, Claude on for the workspace, its person signed
    /// in on this Mac, under the rate limit); the reason in plain words when not.
    fn allowed(&self) -> Fut<'_, Result<(), String>>;
    /// The workspace the connection acts on.
    fn workspace(&self) -> &str;
    /// One statement as the person (row-level security applies). Rows as JSON objects.
    fn query(&self, sql: &str, params: Vec<Value>) -> Fut<'_, Result<Vec<Value>, ApiError>>;
    /// A database function as the person, the way the interface calls it (`/rest/v1/rpc/<name>`): the Rust override
    /// when climbOS answers that name itself, else the function. Scalars come back as the value, sets as an array.
    fn rpc(&self, name: &str, args: Map<String, Value>) -> Fut<'_, Result<Value, ApiError>>;
}

struct Tool {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    schema: fn() -> Value,
    read_only: bool,
    open_world: bool,
}

const MAX_LIMIT: i64 = 50;

fn s(desc: &str) -> Value {
    json!({ "type": "string", "description": desc })
}
fn uuid_p(desc: &str) -> Value {
    json!({ "type": "string", "format": "uuid", "description": desc })
}
fn strings(desc: &str, max: usize) -> Value {
    json!({ "type": "array", "items": { "type": "string" }, "maxItems": max, "description": desc })
}
fn limit_p() -> Value {
    json!({ "type": "integer", "minimum": 1, "maximum": MAX_LIMIT, "default": 20, "description": "How many to return (1-50)." })
}
fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "search_people",
        title: "Search people",
        description: "Find people in the workspace's leads and contacts by name, email or company name (`query`), or everyone at one company (`company_id`). Newest first. Shows full email, phone and LinkedIn, the email's check status and whether they unsubscribed.",
        schema: || obj(json!({ "query": s("Words in the name, email or company name."), "company_id": uuid_p("Only people at this company."), "limit": limit_p() }), &[]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "search_companies",
        title: "Search companies",
        description: "Find companies in the workspace's leads by name, domain, city or category (`query`). Newest first, with fit score and lead status.",
        schema: || obj(json!({ "query": s("Words in the name, domain, city or category."), "limit": limit_p() }), &[]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "search_directory",
        title: "Search the Directory",
        description: "Search climbOS's Directory of people (and their companies) to find NEW leads not yet in the workspace. Combine `keywords` with filters. Returns Directory people with numeric ids: pass them to add_to_leads to bring them into the workspace.",
        schema: || {
            obj(
                json!({
                    "keywords": s("Free words (names, titles, companies)."),
                    "titles": strings("Job titles to include, e.g. [\"head of marketing\"].", 10),
                    "seniority": strings("e.g. [\"director\", \"vp\", \"c_suite\"].", 8),
                    "countries": strings("Country names or ISO codes.", 10),
                    "cities": strings("Cities.", 10),
                    "industries": strings("Company industries.", 10),
                    "companies": strings("Company names.", 10),
                    "has_email": { "type": "boolean", "description": "Only people with an email." },
                    "limit": limit_p(),
                }),
                &[],
            )
        },
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "get_person",
        title: "Get a person",
        description: "One person in the workspace by id: contact details, company, recent history (notes, emails, calls), open tasks and deals.",
        schema: || obj(json!({ "id": uuid_p("The person's id (from search_people).") }), &["id"]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "get_company",
        title: "Get a company",
        description: "One company in the workspace by id: details, its people, recent history and deals.",
        schema: || obj(json!({ "id": uuid_p("The company's id (from search_companies).") }), &["id"]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "list_deals",
        title: "List deals",
        description: "Deals in the pipeline, newest first. Filter by `stage` (lead, qualified, booked, won, lost). Values are in minor units (cents, pence).",
        schema: || obj(json!({ "stage": s("lead, qualified, booked, won or lost."), "limit": limit_p() }), &[]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "get_deal",
        title: "Get a deal",
        description: "One deal by id with its person, company, stage, value, next step and open tasks.",
        schema: || obj(json!({ "id": uuid_p("The deal's id (from list_deals).") }), &["id"]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "add_to_leads",
        title: "Add Directory people to leads",
        description: "Adds people found with search_directory to the workspace's leads (at most 100 at a time). Within the workspace's monthly Directory limit. Does not email anyone.",
        schema: || obj(json!({ "directory_ids": { "type": "array", "items": { "type": "integer", "minimum": 1 }, "minItems": 1, "maxItems": 100, "description": "Directory person ids." } }), &["directory_ids"]),
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "add_to_list",
        title: "Add to a list",
        description: "Adds companies (`company_ids`) or people (`contact_ids`) to a list by name; the list is made if it doesn't exist. One kind at a time, at most 500.",
        schema: || {
            obj(
                json!({
                    "list_name": s("The list's name."),
                    "company_ids": { "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 500 },
                    "contact_ids": { "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 500 },
                }),
                &["list_name"],
            )
        },
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "create_task",
        title: "Create a task",
        description: "Creates a task, optionally on a person, company or deal, with a due time (ISO 8601). Assigned to you unless the app assigns otherwise.",
        schema: || {
            obj(
                json!({
                    "title": s("What to do (up to 200 characters)."),
                    "notes": s("More detail (up to 4,000 characters)."),
                    "due_at": { "type": "string", "format": "date-time", "description": "When it's due, e.g. 2026-12-09T09:00:00Z." },
                    "contact_id": uuid_p("A person it's about."),
                    "company_id": uuid_p("A company it's about."),
                    "deal_id": uuid_p("A deal it's about."),
                }),
                &["title"],
            )
        },
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "add_note",
        title: "Add a note",
        description: "Adds a note to a person's or a company's history (a person's note also shows on their company). Up to 2,000 characters.",
        schema: || obj(json!({ "text": s("The note."), "contact_id": uuid_p("The person."), "company_id": uuid_p("The company (when not on a person).") }), &["text"]),
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "list_campaigns",
        title: "List campaigns",
        description: "Outreach campaigns, newest first, with status (draft, pending approval, running, paused, finished…), people and sent counts.",
        schema: || obj(json!({ "status": s("Only this status."), "limit": limit_p() }), &[]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "list_replies",
        title: "List replies",
        description: "Conversations with replies in the Unibox, newest reply first: who, subject, the latest text, label (interested, question, not_now…), unread, and any draft waiting.",
        schema: || obj(json!({ "unread_only": { "type": "boolean" }, "label": s("Only this label, e.g. interested."), "limit": limit_p() }), &[]),
        read_only: true,
        open_world: false,
    },
    Tool {
        name: "draft_reply",
        title: "Draft a reply",
        description: "Saves a reply as the conversation's draft in the Unibox. Nothing is sent; a person sends it from climbOS (or use send_reply to ask for approval).",
        schema: || obj(json!({ "thread_id": uuid_p("The conversation (from list_replies)."), "body": s("The reply, plain text, under 10,000 characters.") }), &["thread_id", "body"]),
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "send_reply",
        title: "Ask to send a reply",
        description: "Saves the reply as the draft and asks an Owner or Admin to approve sending it, in climbOS › Approvals. Nothing is sent until they approve. Tell the person it is waiting for approval.",
        schema: || obj(json!({ "thread_id": uuid_p("The conversation (from list_replies)."), "body": s("The reply, plain text, under 10,000 characters.") }), &["thread_id", "body"]),
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "request_campaign_approval",
        title: "Ask to send a campaign",
        description: "Sends a campaign draft (or its changes) for approval, as its Send for approval button does. Nothing is emailed until an Owner or Admin approves it in climbOS › Approvals.",
        schema: || obj(json!({ "campaign_id": uuid_p("The campaign (from list_campaigns).") }), &["campaign_id"]),
        read_only: false,
        open_world: false,
    },
    Tool {
        name: "enrich",
        title: "Enrich or check intent",
        description: "Finds missing details (`kind` enrich) or buying intent (`kind` intent) for companies or people in the workspace, in the background, from free sources. With `include_paid`, it only asks an Owner or Admin to approve paid lookups (climbOS › Approvals); nothing paid runs until they do.",
        schema: || {
            obj(
                json!({
                    "kind": { "type": "string", "enum": ["enrich", "intent"], "default": "enrich" },
                    "company_ids": { "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 150 },
                    "contact_ids": { "type": "array", "items": { "type": "string", "format": "uuid" }, "maxItems": 150 },
                    "include_paid": { "type": "boolean", "default": false, "description": "Ask for approval to use paid finders." },
                }),
                &[],
            )
        },
        read_only: false,
        open_world: true,
    },
];

pub fn exists(name: &str) -> bool {
    TOOLS.iter().any(|t| t.name == name)
}

pub fn names() -> Vec<&'static str> {
    TOOLS.iter().map(|t| t.name).collect()
}

/// The `tools` array of `tools/list`, in a fixed order.
pub fn list() -> Vec<Value> {
    TOOLS
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "title": t.title,
                "description": t.description,
                "inputSchema": (t.schema)(),
                "annotations": { "title": t.title, "readOnlyHint": t.read_only, "destructiveHint": false, "idempotentHint": t.read_only, "openWorldHint": t.open_world },
            })
        })
        .collect()
}

// ------------------------------------------------------------------------------------------------ arguments

type Args = Map<String, Value>;

fn text(a: &Args, k: &str, max: usize) -> Result<Option<String>, String> {
    match a.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(v)) => {
            let v = v.trim();
            if v.chars().count() > max {
                return Err(format!("`{k}` is too long (at most {max} characters)."));
            }
            Ok((!v.is_empty()).then(|| v.to_string()))
        }
        Some(_) => Err(format!("`{k}` must be text.")),
    }
}

fn need_text(a: &Args, k: &str, max: usize) -> Result<String, String> {
    text(a, k, max)?.ok_or_else(|| format!("`{k}` is needed."))
}

pub fn is_uuid(v: &str) -> bool {
    crate::api::endpoints::is_uuid(v)
}

fn uuid(a: &Args, k: &str) -> Result<Option<String>, String> {
    match text(a, k, 36)? {
        None => Ok(None),
        Some(v) if is_uuid(&v) => Ok(Some(v.to_ascii_lowercase())),
        Some(_) => Err(format!("`{k}` must be an id (a UUID).")),
    }
}

fn need_uuid(a: &Args, k: &str) -> Result<String, String> {
    uuid(a, k)?.ok_or_else(|| format!("`{k}` is needed."))
}

fn uuids(a: &Args, k: &str, max: usize) -> Result<Vec<String>, String> {
    match a.get(k) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(xs)) => {
            if xs.len() > max {
                return Err(format!("At most {max} in `{k}`."));
            }
            let mut out: Vec<String> = Vec::new();
            for x in xs {
                match x.as_str() {
                    Some(v) if is_uuid(v) => {
                        let v = v.to_ascii_lowercase();
                        if !out.contains(&v) {
                            out.push(v);
                        }
                    }
                    _ => return Err(format!("`{k}` must be a list of ids (UUIDs).")),
                }
            }
            Ok(out)
        }
        Some(_) => Err(format!("`{k}` must be a list.")),
    }
}

fn strs(a: &Args, k: &str, max: usize) -> Result<Vec<String>, String> {
    match a.get(k) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(xs)) if xs.len() <= max => {
            xs.iter().map(|x| x.as_str().map(|v| v.trim().chars().take(120).collect::<String>()).ok_or_else(|| format!("`{k}` must be a list of text."))).filter(|r| r.as_ref().map_or(true, |v| !v.is_empty())).collect()
        }
        Some(Value::Array(_)) => Err(format!("At most {max} in `{k}`.")),
        Some(_) => Err(format!("`{k}` must be a list.")),
    }
}

fn boolean(a: &Args, k: &str) -> Result<bool, String> {
    match a.get(k) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(format!("`{k}` must be true or false.")),
    }
}

fn limit(a: &Args) -> Result<i64, String> {
    match a.get("limit") {
        None | Some(Value::Null) => Ok(20),
        Some(v) => v.as_i64().filter(|n| (1..=MAX_LIMIT).contains(n)).ok_or_else(|| format!("`limit` must be a whole number from 1 to {MAX_LIMIT}.")),
    }
}

/// `%words%` for ilike, with the pattern characters taken literally.
fn like(q: &str) -> String {
    let mut out = String::from("%");
    for c in q.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

fn opt(v: Option<String>) -> Value {
    v.map(Value::String).unwrap_or(Value::Null)
}

/// Database errors in words a person (and Claude) can act on; anything unexpected stays generic.
pub fn readable(e: &ApiError) -> String {
    match e.code() {
        Some("P0001" | "P0002" | "42501" | "22023" | "23505" | "23514" | "PGRST116") => e.text().to_string(),
        Some("42883" | "42P01") => "This climbOS doesn't have that yet. Update climbOS and try again.".into(),
        _ if e.status == 503 => e.text().to_string(),
        _ => "climbOS couldn't do that just now. Try again.".into(),
    }
}

fn db(e: ApiError) -> String {
    readable(&e)
}

// ------------------------------------------------------------------------------------------------ calling

/// Runs one tool: its result as an MCP CallToolResult (text and structured content, `isError` for failures the
/// model can act on).
pub async fn call(host: &dyn ToolHost, name: &str, args: Value) -> Value {
    let a = match args {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    match run(host, name, &a).await {
        Ok(v) => {
            let text = serde_json::to_string_pretty(&v).unwrap_or_default();
            json!({ "content": [{ "type": "text", "text": text }], "structuredContent": v, "isError": false })
        }
        Err(msg) => json!({ "content": [{ "type": "text", "text": msg }], "isError": true }),
    }
}

async fn run(h: &dyn ToolHost, name: &str, a: &Args) -> Result<Value, String> {
    let ws = h.workspace().to_string();
    match name {
        "search_people" => {
            let q = text(a, "query", 200)?;
            let company = uuid(a, "company_id")?;
            let rows = h
                .query(
                    "select c.id, c.full_name as name, c.email, c.other_emails, c.phone, c.other_phones, c.linkedin_url, c.role as title,
                            c.email_status, c.lead_status, c.lead_score, c.unsubscribed_at is not null as unsubscribed,
                            c.company_id, co.name as company_name, co.domain as company_domain, c.updated_at
                       from public.contacts c left join public.companies co on co.id = c.company_id
                      where c.workspace_id = $1::uuid
                        and ($2::text is null or c.full_name ilike $2 or c.email ilike $2 or co.name ilike $2)
                        and ($3::uuid is null or c.company_id = $3::uuid)
                      order by c.updated_at desc limit $4::int",
                    vec![json!(ws), opt(q.as_deref().map(like)), opt(company), json!(limit(a)?)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "count": rows.len(), "people": rows }))
        }
        "search_companies" => {
            let q = text(a, "query", 200)?;
            let rows = h
                .query(
                    "select id, name, domain, website, phone, email, city, country, category, fit_score, lead_status, updated_at
                       from public.companies
                      where workspace_id = $1::uuid and removed_at is null
                        and ($2::text is null or name ilike $2 or domain ilike $2 or city ilike $2 or category ilike $2)
                      order by updated_at desc limit $3::int",
                    vec![json!(ws), opt(q.as_deref().map(like)), json!(limit(a)?)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "count": rows.len(), "companies": rows }))
        }
        "search_directory" => search_directory(h, &ws, a).await,
        "get_person" => {
            let id = need_uuid(a, "id")?;
            let p = h
                .query(
                    "select c.id, c.full_name as name, c.email, c.other_emails, c.phone, c.other_phones, c.linkedin_url, c.role as title,
                            c.seniority, c.department, c.location, c.kind, c.consent::text as consent, c.consent_source, c.email_status,
                            c.lead_status, c.lead_score, c.unsubscribed_at, c.last_contacted_at, c.notes, c.created_at, c.updated_at,
                            co.id as company_id, co.name as company_name, co.domain as company_domain
                       from public.contacts c left join public.companies co on co.id = c.company_id
                      where c.workspace_id = $1::uuid and c.id = $2::uuid",
                    vec![json!(ws), json!(id)],
                )
                .await
                .map_err(db)?;
            let Some(person) = p.into_iter().next() else { return Err("No person with that id in this workspace.".into()) };
            let (history, tasks, deals) = futures_util::future::join3(
                h.query("select kind, title, created_at from public.activities where workspace_id = $1::uuid and contact_id = $2::uuid order by created_at desc limit 15", vec![json!(ws), json!(id)]),
                h.query("select id, title, due_at, status from public.tasks where workspace_id = $1::uuid and contact_id = $2::uuid and status = 'open' order by due_at nulls last limit 20", vec![json!(ws), json!(id)]),
                h.query("select id, title, stage::text as stage, value_cents, currency from public.deals where workspace_id = $1::uuid and contact_id = $2::uuid order by created_at desc limit 20", vec![json!(ws), json!(id)]),
            )
            .await;
            Ok(json!({ "person": person, "history": history.map_err(db)?, "open_tasks": tasks.map_err(db)?, "deals": deals.map_err(db)? }))
        }
        "get_company" => {
            let id = need_uuid(a, "id")?;
            let c = h
                .query(
                    "select id, name, domain, website, phone, email, address, city, postcode, country, category, socials, fit_score,
                            lead_status, notes, enriched_at, created_at, updated_at
                       from public.companies where workspace_id = $1::uuid and id = $2::uuid and removed_at is null",
                    vec![json!(ws), json!(id)],
                )
                .await
                .map_err(db)?;
            let Some(company) = c.into_iter().next() else { return Err("No company with that id in this workspace.".into()) };
            let (people, history, deals) = futures_util::future::join3(
                h.query("select id, full_name as name, role as title, email, phone, linkedin_url, unsubscribed_at is not null as unsubscribed from public.contacts where workspace_id = $1::uuid and company_id = $2::uuid order by updated_at desc limit 25", vec![json!(ws), json!(id)]),
                h.query("select kind, title, created_at from public.activities where workspace_id = $1::uuid and company_id = $2::uuid order by created_at desc limit 15", vec![json!(ws), json!(id)]),
                h.query("select id, title, stage::text as stage, value_cents, currency from public.deals where workspace_id = $1::uuid and company_id = $2::uuid order by created_at desc limit 20", vec![json!(ws), json!(id)]),
            )
            .await;
            Ok(json!({ "company": company, "people": people.map_err(db)?, "history": history.map_err(db)?, "deals": deals.map_err(db)? }))
        }
        "list_deals" => {
            let stage = text(a, "stage", 20)?;
            if let Some(st) = &stage {
                if !["lead", "qualified", "booked", "won", "lost"].contains(&st.as_str()) {
                    return Err("`stage` must be lead, qualified, booked, won or lost.".into());
                }
            }
            let rows = h
                .query(
                    "select d.id, d.title, d.stage::text as stage, d.value_cents, d.currency, d.expected_close_on, d.next_step,
                            d.contact_id, c.full_name as contact_name, d.company_id, co.name as company_name, d.created_at, d.closed_at
                       from public.deals d left join public.contacts c on c.id = d.contact_id left join public.companies co on co.id = d.company_id
                      where d.workspace_id = $1::uuid and ($2::text is null or d.stage::text = $2)
                      order by d.created_at desc limit $3::int",
                    vec![json!(ws), opt(stage), json!(limit(a)?)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "count": rows.len(), "deals": rows }))
        }
        "get_deal" => {
            let id = need_uuid(a, "id")?;
            let d = h
                .query(
                    "select d.id, d.title, d.stage::text as stage, d.value_cents, d.currency, d.probability, d.expected_close_on, d.next_step,
                            d.lost_reason, d.lost_note, d.source, d.contact_id, c.full_name as contact_name, c.email as contact_email,
                            d.company_id, co.name as company_name, co.domain as company_domain, d.created_at, d.closed_at
                       from public.deals d left join public.contacts c on c.id = d.contact_id left join public.companies co on co.id = d.company_id
                      where d.workspace_id = $1::uuid and d.id = $2::uuid",
                    vec![json!(ws), json!(id)],
                )
                .await
                .map_err(db)?;
            let Some(deal) = d.into_iter().next() else { return Err("No deal with that id in this workspace.".into()) };
            let tasks = h.query("select id, title, due_at from public.tasks where workspace_id = $1::uuid and deal_id = $2::uuid and status = 'open' order by due_at nulls last limit 20", vec![json!(ws), json!(id)]).await.map_err(db)?;
            Ok(json!({ "deal": deal, "open_tasks": tasks }))
        }
        "add_to_leads" => {
            let ids: Vec<i64> = match a.get("directory_ids") {
                Some(Value::Array(xs)) if !xs.is_empty() && xs.len() <= 100 => xs.iter().map(|x| x.as_i64().filter(|n| *n > 0).ok_or_else(|| "`directory_ids` must be Directory ids (whole numbers).".to_string())).collect::<Result<_, _>>()?,
                Some(Value::Array(xs)) if xs.len() > 100 => return Err("Add at most 100 people at a time.".into()),
                _ => return Err("`directory_ids` is needed: ids from search_directory.".into()),
            };
            let mut args = Map::new();
            args.insert("ws".into(), json!(ws));
            args.insert("people".into(), json!(ids));
            let r = h.rpc("directory_add_to_leads", args).await.map_err(db)?;
            let r = single(r);
            let n = |k: &str| r.get(k).and_then(Value::as_i64).unwrap_or(0);
            let people: Vec<Value> = r.get("people").and_then(Value::as_array).map(|p| p.iter().map(|x| json!({ "directory_id": x.get("person_id"), "contact_id": x.get("contact_id"), "added": x.get("added") })).collect()).unwrap_or_default();
            Ok(json!({ "added": n("added"), "already_in_leads": n("already"), "not_added_monthly_limit": n("limited"), "cannot_be_added": n("skipped"), "people": people }))
        }
        "add_to_list" => {
            let name = need_text(a, "list_name", 80)?;
            let companies = uuids(a, "company_ids", 500)?;
            let people = uuids(a, "contact_ids", 500)?;
            if companies.is_empty() == people.is_empty() {
                return Err("Give either `company_ids` or `contact_ids` (one kind at a time).".into());
            }
            let mut args = Map::new();
            args.insert("ws".into(), json!(ws));
            args.insert("list_name".into(), json!(name));
            if !people.is_empty() {
                args.insert("ids".into(), json!(people));
                let r = h.rpc("add_people_to_list", args).await.map_err(|e| if e.code() == Some("23505") { "That name belongs to a list of companies. Pick another name.".into() } else { db(e) })?;
                Ok(json!({ "list": name, "result": r }))
            } else {
                args.insert("ids".into(), json!(companies));
                args.insert("f".into(), Value::Null);
                let r = h.rpc("add_companies_to_list", args).await.map_err(|e| if e.code() == Some("23505") { "That name belongs to a list of people or a saved filter. Pick another name.".into() } else { db(e) })?;
                let row = single(r);
                Ok(json!({ "list": name, "added": row.get("added"), "in_list": row.get("total") }))
            }
        }
        "create_task" => {
            let title = need_text(a, "title", 200)?;
            let notes = text(a, "notes", 4000)?;
            let due = text(a, "due_at", 40)?;
            if let Some(d) = &due {
                if chrono::DateTime::parse_from_rfc3339(d).is_err() {
                    return Err("`due_at` must be an ISO 8601 date and time, e.g. 2026-12-09T09:00:00Z.".into());
                }
            }
            let mut args = Map::new();
            args.insert("ws".into(), json!(ws));
            args.insert("title_in".into(), json!(title));
            args.insert("due_in".into(), opt(due));
            args.insert("notes_in".into(), opt(notes));
            args.insert("contact_in".into(), opt(uuid(a, "contact_id")?));
            args.insert("company_in".into(), opt(uuid(a, "company_id")?));
            args.insert("deal_in".into(), opt(uuid(a, "deal_id")?));
            let id = single(h.rpc("create_task", args).await.map_err(db)?);
            Ok(json!({ "task_id": id, "title": title }))
        }
        "add_note" => {
            let note = need_text(a, "text", 2000)?;
            let contact = uuid(a, "contact_id")?;
            let company = uuid(a, "company_id")?;
            let (contact, company) = match (contact, company) {
                (Some(c), _) => {
                    let rows = h.query("select id, company_id from public.contacts where workspace_id = $1::uuid and id = $2::uuid", vec![json!(ws), json!(c)]).await.map_err(db)?;
                    let Some(r) = rows.into_iter().next() else { return Err("No person with that id in this workspace.".into()) };
                    (Some(c), r.get("company_id").and_then(Value::as_str).map(str::to_string))
                }
                (None, Some(co)) => {
                    let rows = h.query("select id from public.companies where workspace_id = $1::uuid and id = $2::uuid", vec![json!(ws), json!(co)]).await.map_err(db)?;
                    if rows.is_empty() {
                        return Err("No company with that id in this workspace.".into());
                    }
                    (None, Some(co))
                }
                (None, None) => return Err("Give `contact_id` or `company_id`.".into()),
            };
            let rows = h
                .query(
                    "insert into public.activities (workspace_id, contact_id, company_id, kind, title, actor_id)
                     values ($1::uuid, $2::uuid, $3::uuid, 'note', $4, auth.uid()) returning id",
                    vec![json!(ws), opt(contact), opt(company), json!(note)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "note_id": rows.first().and_then(|r| r.get("id")).cloned(), "saved": true }))
        }
        "list_campaigns" => {
            let status = text(a, "status", 40)?;
            let rows = h
                .query(
                    "select b.id, b.name, b.status::text as status, b.created_at, b.started_at, b.finished_at, b.last_error,
                            (select count(*)::int from public.outreach_items i where i.batch_id = b.id) as people,
                            (select count(*)::int from public.outreach_messages m where m.batch_id = b.id and m.direction = 'out' and m.status = 'sent') as sent,
                            (select count(*)::int from public.outreach_threads t where t.batch_id = b.id and t.last_inbound_at is not null) as replied
                       from public.outreach_batches b
                      where b.workspace_id = $1::uuid and ($2::text is null or b.status::text = $2)
                      order by b.created_at desc limit $3::int",
                    vec![json!(ws), opt(status), json!(limit(a)?)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "count": rows.len(), "campaigns": rows }))
        }
        "list_replies" => {
            let unread = boolean(a, "unread_only")?;
            let label = text(a, "label", 40)?;
            let rows = h
                .query(
                    "select t.id as thread_id, t.counterpart as from_email, t.counterpart_name as from_name, t.subject, t.snippet, t.label,
                            t.unread, t.last_inbound_at, t.message_count, t.contact_id, t.batch_id as campaign_id, b.name as campaign_name,
                            t.draft_body is not null as has_draft
                       from public.outreach_threads t left join public.outreach_batches b on b.id = t.batch_id
                      where t.workspace_id = $1::uuid and t.last_inbound_at is not null and t.archived_at is null
                        and (not $2::boolean or t.unread) and ($3::text is null or t.label = $3)
                      order by t.last_inbound_at desc limit $4::int",
                    vec![json!(ws), json!(unread), opt(label), json!(limit(a)?)],
                )
                .await
                .map_err(db)?;
            Ok(json!({ "count": rows.len(), "replies": rows }))
        }
        "draft_reply" => {
            let thread = need_uuid(a, "thread_id")?;
            let body = need_text(a, "body", 10_000)?;
            let mut args = Map::new();
            args.insert("thread".into(), json!(thread));
            args.insert("body_in".into(), json!(body));
            h.rpc("save_outreach_draft", args).await.map_err(db)?;
            Ok(json!({ "saved": true, "sent": false, "message": "Saved as the draft in the Unibox. Nothing was sent." }))
        }
        "send_reply" => {
            let thread = need_uuid(a, "thread_id")?;
            let body = need_text(a, "body", 10_000)?;
            let mut args = Map::new();
            args.insert("thread".into(), json!(thread));
            args.insert("body_in".into(), json!(body));
            args.insert("via".into(), json!("Claude"));
            let id = single(h.rpc("request_reply_approval", args).await.map_err(db)?);
            Ok(json!({ "approval_id": id, "status": "pending", "sent": false, "message": "Waiting for approval. An Owner or Admin approves it in climbOS › Approvals; then it sends from the conversation's mailbox." }))
        }
        "request_campaign_approval" => {
            let b = need_uuid(a, "campaign_id")?;
            let mut args = Map::new();
            args.insert("b".into(), json!(b));
            let id = single(h.rpc("request_outreach_approval", args).await.map_err(db)?);
            Ok(json!({ "approval_id": id, "status": "pending", "sent": false, "message": "Sent to Approvals. Nothing is emailed until an Owner or Admin approves it." }))
        }
        "enrich" => {
            let kind = match text(a, "kind", 10)?.as_deref() {
                None | Some("enrich") => "enrich_now",
                Some("intent") => "intent_check_now",
                Some(_) => return Err("`kind` must be enrich or intent.".into()),
            };
            let companies = uuids(a, "company_ids", 150)?;
            let people = uuids(a, "contact_ids", 150)?;
            if companies.is_empty() && people.is_empty() {
                return Err("Give `company_ids` or `contact_ids`.".into());
            }
            if companies.len() + people.len() > 150 {
                return Err("At most 150 at a time.".into());
            }
            let mut targets = Map::new();
            if !companies.is_empty() {
                targets.insert("company_ids".into(), json!(companies));
            }
            if !people.is_empty() {
                targets.insert("contact_ids".into(), json!(people));
            }
            let mut args = Map::new();
            args.insert("ws".into(), json!(ws));
            args.insert("kind".into(), json!(kind));
            if boolean(a, "include_paid")? {
                args.insert("payload".into(), Value::Object(targets));
                args.insert("via".into(), json!("Claude"));
                let id = single(h.rpc("request_paid_lookup_approval", args).await.map_err(db)?);
                Ok(json!({ "approval_id": id, "status": "pending", "paid": true, "message": "Asked for approval. Paid lookups run only after an Owner or Admin approves them in climbOS › Approvals, inside the team's monthly cap." }))
            } else {
                targets.insert("include_paid".into(), json!(false));
                targets.insert("force".into(), json!(false));
                targets.insert("dry_run".into(), json!(false));
                args.insert("payload".into(), Value::Object(targets));
                let id = single(h.rpc("start_manual_run", args).await.map_err(db)?);
                Ok(json!({ "request_id": id, "status": "started", "paid": false, "message": "Started in the background with free sources. Results show on the records in climbOS when it's done." }))
            }
        }
        other => Err(format!("Unknown tool: {other}")),
    }
}

/// A function's one value: the first row of a set, the value itself otherwise.
fn single(v: Value) -> Value {
    match v {
        Value::Array(mut rows) if rows.len() == 1 => rows.remove(0),
        Value::Array(rows) if rows.is_empty() => Value::Null,
        other => other,
    }
}

const DIRECTORY_FIELDS: &[&str] = &[
    "id", "full_name", "first_name", "last_name", "title", "job_title", "seniority", "department", "email", "email_status", "other_emails", "phone",
    "other_phones", "linkedin_url", "city", "state", "country", "job_start_date", "contact_id",
];
const DIRECTORY_COMPANY_FIELDS: &[&str] = &["name", "domain", "industry", "employees", "city", "country", "website"];

fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut out = Map::new();
    for k in keys {
        if let Some(x) = v.get(*k).filter(|x| !x.is_null()) {
            out.insert((*k).into(), x.clone());
        }
    }
    Value::Object(out)
}

async fn search_directory(h: &dyn ToolHost, ws: &str, a: &Args) -> Result<Value, String> {
    let mut person = Map::new();
    let titles = strs(a, "titles", 10)?;
    if !titles.is_empty() {
        person.insert("titles".into(), json!({ "include": titles }));
    }
    for (arg, key) in [("seniority", "seniority"), ("countries", "countries"), ("cities", "cities")] {
        let v = strs(a, arg, 10)?;
        if !v.is_empty() {
            person.insert(key.into(), json!(v));
        }
    }
    if boolean(a, "has_email")? {
        person.insert("hasEmail".into(), json!(true));
    }
    let mut company = Map::new();
    for (arg, key) in [("industries", "industries"), ("companies", "names")] {
        let v = strs(a, arg, 10)?;
        if !v.is_empty() {
            company.insert(key.into(), json!({ "include": v }));
        }
    }
    let mut args = Map::new();
    args.insert("ws".into(), json!(ws));
    if let Some(k) = text(a, "keywords", 200)? {
        args.insert("keywords".into(), json!(k));
    }
    if !person.is_empty() {
        args.insert("person".into(), Value::Object(person));
    }
    if !company.is_empty() {
        args.insert("company".into(), Value::Object(company));
    }
    args.insert("limit".into(), json!(limit(a)?));
    args.insert("facets".into(), json!([]));
    let r = h.rpc("climbos_directory_search", args).await.map_err(db)?;
    let people: Vec<Value> = r
        .get("people")
        .and_then(Value::as_array)
        .map(|ps| {
            ps.iter()
                .map(|p| {
                    let mut o = pick(p, DIRECTORY_FIELDS);
                    if let Some(c) = p.get("company").filter(|c| c.is_object()) {
                        o["company"] = pick(c, DIRECTORY_COMPANY_FIELDS);
                    }
                    o["in_leads"] = json!(p.get("contact_id").is_some_and(|c| !c.is_null()));
                    o
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({ "total": r.get("total"), "total_is_estimate": r.get("totalIsEstimate"), "shown": people.len(), "people": people }))
}
