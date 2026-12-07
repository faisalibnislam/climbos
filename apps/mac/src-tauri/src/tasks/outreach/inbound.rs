//! outreach_sync: replies, bounces, complaints and automatic replies (apps/worker/src/outreach/inbound.ts
//! `syncMailbox` and `handleInbound`).
//!
//! Each mailbox is read incrementally (Gmail history, Graph delta queries, IMAP by UID: only what arrived since the
//! last cursor) and only mail that belongs to outreach is kept: replies to an email climbOS sent (matched by
//! Message-ID, In-Reply-To and References, then by the provider's thread) and delivery reports or spam complaints
//! about one. Everything else is skipped and never stored. Warm-up mail is handed to the warm-up module (by the
//! Message-ID climbOS minted), so it never reaches the Unibox. Labels and drafted answers go through the AI runner;
//! a draft is never sent by itself.

use std::sync::Arc;

use serde_json::{json, Value};

use super::ai::OutreachAi;
use super::js;
use super::mail::{open_client, Client, MailError, MailboxRef};
use super::parse::{parse_mime, Inbound};
use super::read::{guarded, MessageRef};
use super::replies::{built_in_choices, detect_auto_reply, looks_like_bounce, parse_bounce, reply_text, rule_label, DraftContext, DRAFT_FOR};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::{text, Tx};
use crate::tasks::notification_emails::js_slice;
use crate::tasks::outreach_unsubscribes::mark_item;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

const MAX_PER_SYNC: usize = 200;

/// What reading mail needs besides the database: the clock, chance, and the AI (None: no labels or drafts).
pub struct Deps<'a> {
    pub now: i64,
    pub rand: &'a mut (dyn FnMut() -> f64 + Send),
    pub ai: Option<Arc<dyn OutreachAi>>,
}

/// deps.ts `MailboxRow`, the fields reading mail and warm-up use.
#[derive(Debug, Clone)]
pub struct Mailbox {
    pub r: MailboxRef,
    pub status: String,
    pub capabilities: Vec<String>,
    pub sender_name: Option<String>,
    pub sync_cursor: Option<String>,
    /// `last_synced_at ?? created_at`, Unix milliseconds.
    pub since_ms: i64,
    pub warmup_enabled: bool,
    pub warmup_started_ms: Option<i64>,
    pub warmup_target: f64,
    pub warmup_slow: bool,
}

fn ms_sql(col: &str) -> String {
    format!("floor(extract(epoch from {col}) * 1000)::float8")
}

/// deps.ts `loadMailbox`.
pub async fn load_mailbox(ctx: &TaskCtx, id: &str) -> Result<Option<Mailbox>, TaskError> {
    let sql = format!(
        "select m.id::text, m.workspace_id::text, m.connection_id::text, m.source, m.pool_mailbox_id::text, m.provider, m.address, m.sender_name, m.status, m.capabilities,
           m.sync_cursor, {} as since_ms, m.warmup_enabled, {} as warmup_started_ms, m.warmup_target, m.warmup_slow
         from public.outreach_mailboxes m where m.id = $1",
        ms_sql("coalesce(m.last_synced_at, m.created_at)"),
        ms_sql("m.warmup_started_at")
    );
    let Some(r) = ctx.db.service_row(&sql, &[json!(id)]).await? else { return Ok(None) };
    Ok(Some(mailbox_of(&r)))
}

pub fn mailbox_of(r: &Value) -> Mailbox {
    let t = |k: &str| text(r, k).unwrap_or_default();
    Mailbox {
        r: MailboxRef { id: t("id"), workspace_id: t("workspace_id"), connection_id: text(r, "connection_id"), source: t("source"), pool_mailbox_id: text(r, "pool_mailbox_id"), provider: t("provider"), address: t("address") },
        status: t("status"),
        capabilities: r["capabilities"].as_array().map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect()).unwrap_or_default(),
        sender_name: text(r, "sender_name"),
        sync_cursor: text(r, "sync_cursor"),
        since_ms: r["since_ms"].as_f64().unwrap_or(0.0) as i64,
        warmup_enabled: r["warmup_enabled"] == json!(true),
        warmup_started_ms: r["warmup_started_ms"].as_f64().map(|x| x as i64),
        warmup_target: r["warmup_target"].as_f64().unwrap_or(0.0),
        warmup_slow: r["warmup_slow"] == json!(true),
    }
}

/// inbound.ts `SyncSummary`.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Summary {
    pub fetched: u32,
    pub replies: u32,
    pub auto_replies: u32,
    pub bounces: u32,
    pub complaints: u32,
    pub warmup: u32,
    pub skipped: u32,
}

/// What one incoming message was.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Replies,
    AutoReplies,
    Bounces,
    Complaints,
    Warmup,
    Skipped,
}

impl Summary {
    fn add(&mut self, k: Kind) {
        match k {
            Kind::Replies => self.replies += 1,
            Kind::AutoReplies => self.auto_replies += 1,
            Kind::Bounces => self.bounces += 1,
            Kind::Complaints => self.complaints += 1,
            Kind::Warmup => self.warmup += 1,
            Kind::Skipped => self.skipped += 1,
        }
    }

    pub fn to_json(&self) -> Value {
        json!({ "fetched": self.fetched, "replies": self.replies, "autoReplies": self.auto_replies, "bounces": self.bounces, "complaints": self.complaints, "warmup": self.warmup, "skipped": self.skipped })
    }
}

/// `syncMailbox`.
pub async fn sync_mailbox(ctx: &TaskCtx, d: &mut Deps<'_>, mailbox_id: &str) -> Result<Summary, TaskError> {
    let mut s = Summary::default();
    let Some(m) = load_mailbox(ctx, mailbox_id).await? else { return Ok(s) };
    if m.status == "error" || !(m.r.connection_id.is_some() || m.r.pool_mailbox_id.is_some()) || !m.capabilities.iter().any(|c| c == "read") {
        return Ok(s);
    }
    let now = d.now;
    let out: Result<(), MailError> = async {
        let client = open_client(ctx, &m.r).await?;
        let changes = guarded(ctx, &m.r, client.changes(ctx, m.sync_cursor.as_deref(), m.since_ms).await).await?;
        for r in changes.refs.iter().take(MAX_PER_SYNC) {
            let seen = ctx.db.service_row("select 1 from public.outreach_messages where mailbox_id = $1 and provider_message_id = $2", &[json!(m.r.id), json!(r.provider_message_id)]).await?.is_some();
            if seen {
                continue;
            }
            let Some(raw) = guarded(ctx, &m.r, client.fetch_raw(ctx, &r.provider_message_id).await).await? else { continue };
            s.fetched += 1;
            let mail = parse_mime(&raw);
            let k = handle_inbound(ctx, d, &m, r, &mail, &client).await?;
            s.add(k);
        }
        ctx.db
            .service_rows(
                "update public.outreach_mailboxes set sync_cursor = $2, last_synced_at = $3, sync_error = null, updated_at = now() where id = $1",
                &[json!(m.r.id), json!(js_slice(&changes.cursor, 4000)), json!(iso_from_unix_ms(now))],
            )
            .await?;
        Ok(())
    }
    .await;
    match out {
        Ok(()) => Ok(s),
        Err(MailError::Reconnect(_)) | Err(MailError::NotReady(_)) => Ok(s),
        Err(MailError::Provider { message, .. }) => {
            ctx.db.service_rows("update public.outreach_mailboxes set sync_error = $2, last_synced_at = $3 where id = $1", &[json!(m.r.id), json!(js_slice(&message, 500)), json!(iso_from_unix_ms(now))]).await?;
            Ok(s)
        }
        Err(MailError::Rejected(e)) | Err(MailError::Db(e)) => Err(TaskError(e)),
    }
}

/// inbound.ts `Match`: the outreach thread a message belongs to.
#[derive(Debug, Clone, PartialEq)]
struct Match {
    thread_id: String,
    item_id: Option<String>,
    batch_id: Option<String>,
    contact_id: Option<String>,
    counterpart: Option<String>,
}

fn match_of(r: &Value, counterpart: Option<String>) -> Match {
    Match { thread_id: text(r, "thread_id").unwrap_or_default(), item_id: text(r, "item_id"), batch_id: text(r, "batch_id"), contact_id: text(r, "contact_id"), counterpart }
}

/// `matchThread`.
async fn match_thread(q: &Tx, m: &Mailbox, r: &MessageRef, mail: &Inbound, rfc_ids: &[String]) -> Result<Option<Match>, TaskError> {
    let ids: Vec<&String> = rfc_ids.iter().filter(|x| !x.is_empty()).take(60).collect();
    let ws = &m.r.workspace_id;
    if !ids.is_empty() {
        let row = q
            .row(
                "select x.thread_id::text, x.item_id::text, x.batch_id::text, x.contact_id::text, x.id::text, x.to_address from public.outreach_messages x
                 where x.workspace_id = $1 and x.direction = 'out' and x.rfc_message_id = any ($2::text[]) and x.thread_id is not null
                 order by x.created_at desc limit 1",
                &[json!(ws), json!(ids)],
            )
            .await?;
        if let Some(row) = row {
            return Ok(Some(match_of(&row, text(&row, "to_address"))));
        }
        // Legacy batches kept their Message-IDs on the item.
        let legacy = q.row("select id::text, batch_id::text, contact_id::text, email from public.outreach_items where workspace_id = $1 and message_ids && $2::text[] limit 1", &[json!(ws), json!(ids)]).await?;
        if let Some(l) = legacy {
            let item = text(&l, "id").unwrap_or_default();
            let thread = match q.row("select id::text from public.outreach_threads where item_id = $1 limit 1", &[json!(item)]).await? {
                Some(t) => text(&t, "id").unwrap_or_default(),
                None => {
                    let t = q
                        .row(
                            "insert into public.outreach_threads (workspace_id, mailbox_id, contact_id, batch_id, item_id, provider_thread_id, subject, counterpart) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id::text",
                            &[json!(ws), json!(m.r.id), l["contact_id"].clone(), l["batch_id"].clone(), json!(item), json!(r.provider_thread_id), json!(js_slice(&mail.subject, 400)), l["email"].clone()],
                        )
                        .await?;
                    t.and_then(|t| text(&t, "id")).unwrap_or_default()
                }
            };
            return Ok(Some(Match { thread_id: thread, item_id: Some(item), batch_id: text(&l, "batch_id"), contact_id: text(&l, "contact_id"), counterpart: text(&l, "email") }));
        }
    }
    if let Some(pt) = &r.provider_thread_id {
        let t = q.row("select id::text as thread_id, item_id::text, batch_id::text, contact_id::text, counterpart from public.outreach_threads where mailbox_id = $1 and provider_thread_id = $2", &[json!(m.r.id), json!(pt)]).await?;
        if let Some(t) = t {
            return Ok(Some(match_of(&t, text(&t, "counterpart"))));
        }
    }
    Ok(None)
}

/// The latest outreach email this mailbox sent to an address (a bounce or complaint without the original's id).
async fn match_by_recipient(q: &Tx, m: &Mailbox, to: &str) -> Result<Option<Match>, TaskError> {
    let r = q
        .row(
            "select thread_id::text, item_id::text, batch_id::text, contact_id::text, id::text from public.outreach_messages where mailbox_id = $1 and direction = 'out' and lower(to_address) = $2 and thread_id is not null order by created_at desc limit 1",
            &[json!(m.r.id), json!(to)],
        )
        .await?;
    Ok(r.map(|r| match_of(&r, Some(to.to_string()))))
}

fn received_iso(mail: &Inbound, fallback_ms: i64) -> String {
    iso_from_unix_ms(mail.date_ms.unwrap_or(fallback_ms))
}

/// `handleInbound`: one incoming message, and what it was.
pub async fn handle_inbound(ctx: &TaskCtx, d: &mut Deps<'_>, m: &Mailbox, r: &MessageRef, mail: &Inbound, client: &Client) -> Result<Kind, MailError> {
    if mail.from == m.r.address {
        return Ok(Kind::Skipped);
    }
    if super::warmup::on_warmup_mail(ctx, d, m, r, mail, client).await? {
        return Ok(Kind::Warmup);
    }
    let ws = m.r.workspace_id.clone();

    // A feedback-loop report: the recipient marked our email as spam. They never hear from this workspace again (and,
    // from a climbOS pool mailbox, from any workspace), and it counts towards the pause.
    if let Some((kind, recipient)) = &mail.feedback {
        let mut q = ctx.db.as_service().await?;
        let by_id = match &mail.returned_message_id {
            Some(id) => match_thread(&q, m, r, mail, std::slice::from_ref(id)).await?,
            None => None,
        };
        let found = match (by_id, recipient) {
            (Some(x), _) => Some(x),
            (None, Some(rcpt)) => match_by_recipient(&q, m, rcpt).await?,
            (None, None) => None,
        };
        q.commit().await?;
        let Some(found) = found else { return Ok(Kind::Skipped) };
        let mut q = ctx.db.as_service().await?;
        let ins = q
            .query(
                "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
                   provider_message_id, provider_thread_id, from_address, to_address, subject, snippet, received_at)
                 values ($1, $2, $3, $4, $5, $6, 'in', 'complaint', 'received', $7, $8, $9, $10, $11, $12, $13, $14)
                 on conflict (mailbox_id, provider_message_id) do nothing returning id",
                &[
                    json!(ws),
                    json!(m.r.id),
                    json!(found.thread_id),
                    json!(found.batch_id),
                    json!(found.item_id),
                    json!(found.contact_id),
                    json!(mail.rfc_message_id.as_deref().map(|x| js_slice(x, 500))),
                    json!(r.provider_message_id),
                    json!(r.provider_thread_id),
                    json!(js_slice(&mail.from, 320)),
                    json!(m.r.address),
                    json!(js_slice(&mail.subject, 400)),
                    json!(js_slice(&format!("Marked as spam ({kind})"), 300)),
                    json!(received_iso(mail, d.now)),
                ],
            )
            .await?;
        let fresh = !ins.is_empty();
        if fresh {
            if let Some(item) = &found.item_id {
                mark_item(&q, &ws, item, "opted_out", Some("complaint"), None).await?;
            }
            if let Some(to) = found.counterpart.as_deref().map(str::to_lowercase).filter(|t| !t.is_empty()) {
                q.query("insert into public.suppressions (workspace_id, value, reason) values ($1, $2, 'marked an outreach email as spam') on conflict (workspace_id, value) do nothing", &[json!(ws), json!(to)]).await?;
                // From a climbOS pool mailbox: no workspace emails them through the pool again.
                if m.r.source == "managed" {
                    q.query("insert into public.outreach_platform_suppressions (value, reason, source, workspace_id) values ($1, 'marked an email as spam', 'opt_out', $2) on conflict (value) do nothing", &[json!(to), json!(ws)]).await?;
                }
            }
        }
        q.commit().await?;
        if fresh {
            ctx.db
                .service_rows(
                    "select public.notify($1, 'outreach.complaint', $2, $3, public.workspace_path($1, $4), 'owners')",
                    &[
                        json!(ws),
                        json!(format!("{} marked your email as spam", found.counterpart.as_deref().unwrap_or("Someone"))),
                        json!("climbOS stopped all email to them. Several of these pause the mailbox to protect it."),
                        json!(format!("outreach/unibox?thread={}", found.thread_id)),
                    ],
                )
                .await?;
        }
        return Ok(if fresh { Kind::Complaints } else { Kind::Skipped });
    }

    if looks_like_bounce(&mail.from, &mail.subject, &mail.content_type) {
        let b = parse_bounce(mail.delivery_status.as_deref().unwrap_or(&mail.text));
        let mut q = ctx.db.as_service().await?;
        let by_id = match &mail.returned_message_id {
            Some(id) => match_thread(&q, m, r, mail, std::slice::from_ref(id)).await?,
            None => None,
        };
        let found = match (by_id, &b.recipient) {
            (Some(x), _) => Some(x),
            (None, Some(rcpt)) => match_by_recipient(&q, m, rcpt).await?,
            (None, None) => None,
        };
        q.commit().await?;
        let Some(found) = found else { return Ok(Kind::Skipped) };
        let mut q = ctx.db.as_service().await?;
        let ins = q
            .query(
                "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
                   provider_message_id, provider_thread_id, from_address, to_address, subject, snippet, bounce, received_at)
                 values ($1, $2, $3, $4, $5, $6, 'in', 'bounce', 'received', $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)
                 on conflict (mailbox_id, provider_message_id) do nothing returning id",
                &[
                    json!(ws),
                    json!(m.r.id),
                    json!(found.thread_id),
                    json!(found.batch_id),
                    json!(found.item_id),
                    json!(found.contact_id),
                    json!(mail.rfc_message_id.as_deref().map(|x| js_slice(x, 500))),
                    json!(r.provider_message_id),
                    json!(r.provider_thread_id),
                    json!(js_slice(&mail.from, 320)),
                    json!(m.r.address),
                    json!(js_slice(&mail.subject, 400)),
                    json!(js_slice(b.diagnostic.as_deref().unwrap_or(&mail.subject), 300)),
                    json!(b.to_json().to_string()),
                    // The window uses the wall clock here, not the engine's.
                    json!(received_iso(mail, super::now_ms())),
                ],
            )
            .await?;
        if !ins.is_empty() && b.hard {
            if let Some(item) = &found.item_id {
                let outcome = js_slice(&format!("bounced_{}", b.status.as_deref().unwrap_or("hard")), 60);
                mark_item(&q, &ws, item, "bounced", Some(&outcome), None).await?;
            }
        }
        q.commit().await?;
        return Ok(Kind::Bounces);
    }

    let mut ids: Vec<String> = mail.in_reply_to.iter().cloned().collect();
    ids.extend(mail.references.iter().cloned());
    let mut q = ctx.db.as_service().await?;
    let found = match_thread(&q, m, r, mail, &ids).await?;
    q.commit().await?;
    let Some(found) = found else { return Ok(Kind::Skipped) };
    let headers = |name: &str| mail.header(name).map(String::from);
    let auto = detect_auto_reply(&headers, &mail.subject, &mail.from, &mail.text);
    let text_ = reply_text(&mail.text);
    let snippet = js_slice(&js::collapse_spaces(&text_), 300);
    let kind = if auto.auto { "auto_reply" } else { "reply" };
    let received = received_iso(mail, d.now);
    let refs: Vec<String> = mail.references.iter().skip(mail.references.len().saturating_sub(50)).map(|x| js_slice(x, 500)).collect();
    let mut q = ctx.db.as_service().await?;
    let ins = q
        .query(
            "insert into public.outreach_messages (workspace_id, mailbox_id, thread_id, batch_id, item_id, contact_id, direction, kind, status, rfc_message_id,
               in_reply_to, references_ids, provider_message_id, provider_thread_id, from_address, from_name, to_address, subject, body_text, snippet, received_at)
             values ($1, $2, $3, $4, $5, $6, 'in', $7, 'received', $8, $9, $10::text[], $11, $12, $13, $14, $15, $16, $17, $18, $19)
             on conflict (mailbox_id, provider_message_id) do nothing returning id",
            &[
                json!(ws),
                json!(m.r.id),
                json!(found.thread_id),
                json!(found.batch_id),
                json!(found.item_id),
                json!(found.contact_id),
                json!(kind),
                json!(mail.rfc_message_id.as_deref().map(|x| js_slice(x, 500))),
                json!(mail.in_reply_to.as_deref().map(|x| js_slice(x, 500))),
                json!(refs),
                json!(r.provider_message_id),
                json!(r.provider_thread_id),
                json!(js_slice(&mail.from, 320)),
                json!(mail.from_name.as_deref().map(|x| js_slice(x, 200))),
                json!(m.r.address),
                json!(js_slice(&mail.subject, 400)),
                json!(js_slice(&text_, 20000)),
                json!(snippet),
                json!(received),
            ],
        )
        .await?;
    if ins.is_empty() {
        q.commit().await?;
        return Ok(Kind::Skipped);
    }
    // The reply's files, for the Unibox (too large ones keep their name and size).
    if let Some(message_id) = text(&ins[0], "id") {
        for f in &mail.attachments {
            q.query(
                "insert into public.outreach_attachments (workspace_id, message_id, thread_id, file_name, mime, bytes, data) values ($1, $2, $3, $4, $5, $6, decode($7, 'base64'))",
                &[json!(ws), json!(message_id), json!(found.thread_id), json!(f.name), json!(f.mime), json!(f.size as i64), json!(f.data.as_deref().map(crate::tasks::crypto::b64))],
            )
            .await?;
        }
    }
    q.query(
        "update public.outreach_threads set last_inbound_at = $2, last_message_at = greatest(coalesce(last_message_at, $2), $2), message_count = message_count + 1,
           unread = true, archived_at = null, snippet = $3, provider_thread_id = coalesce(provider_thread_id, $4), counterpart_name = coalesce(counterpart_name, $5), updated_at = now()
         where id = $1",
        &[json!(found.thread_id), json!(received), json!(snippet), json!(r.provider_thread_id), json!(mail.from_name.as_deref().map(|x| js_slice(x, 200)))],
    )
    .await?;
    q.commit().await?;

    let campaign = match &found.batch_id {
        Some(b) => ctx.db.service_row("select settings, engine, created_by::text from public.outreach_batches where id = $1", &[json!(b)]).await?,
        None => None,
    };
    let settings = campaign.as_ref().map(|c| c["settings"].clone()).unwrap_or(json!({}));
    // settings.ts: `stop_on_reply ?? true`, `stop_on_auto_reply ?? false`, `stop_company_on_reply ?? true`.
    let flag = |k: &str, default: bool| if settings[k].is_null() { default } else { truthy(&settings[k]) };
    let (stop_on_reply, stop_on_auto_reply, stop_company_on_reply) = (flag("stop_on_reply", true), flag("stop_on_auto_reply", false), flag("stop_company_on_reply", true));
    let v2 = campaign.as_ref().is_some_and(|c| c["engine"] == "v2");

    // What the reply means for the sequence.
    if let Some(item) = &found.item_id {
        let mut q = ctx.db.as_service().await?;
        if auto.auto && auto.out_of_office && !auto.bulk && v2 {
            // Away: the next email waits until the day after they're back (or a week), never stops them (G22).
            let (resume, back) = super::ooo::resume_at(&format!("{}\n{}", mail.subject, mail.text), mail.date_ms.unwrap_or(d.now));
            q.query(
                "update public.outreach_items set next_send_at = greatest(coalesce(next_send_at, $2::timestamptz), $2::timestamptz),
                   sub_next_at = case when sub_next_at is not null then greatest(sub_next_at, $2::timestamptz) end,
                   away_until = $3::date, updated_at = now()
                 where id = $1 and status in ('queued', 'emailed')",
                &[json!(item), json!(iso_from_unix_ms(resume)), json!(back.map(|b| b.to_string()))],
            )
            .await?;
        } else if auto.auto {
            if stop_on_auto_reply && !auto.bulk {
                mark_item(&q, &ws, item, "stopped", Some("auto_reply"), None).await?;
            }
        } else {
            if stop_on_reply || !v2 {
                mark_item(&q, &ws, item, "replied", None, Some(&js_slice(&text_, 600))).await?;
            }
            if stop_company_on_reply && v2 {
                if let Some(c) = &found.counterpart {
                    stop_company(&q, &ws, item, c).await?;
                }
            }
        }
        q.commit().await?;
    }

    // The label: rules first (opt-outs, legal threats, away replies), then AI.
    if let Some((label, why)) = rule_label(&text_, &auto) {
        ctx.db.service_rows("select public.apply_outreach_label($1, $2, 'rule')", &[json!(found.thread_id), json!(label)]).await?;
        if why == "escalation" {
            ctx.db
                .service_rows(
                    "select public.notify($1, 'outreach.complaint', $2, $3, public.workspace_path($1, $4), 'owners')",
                    &[
                        json!(ws),
                        json!(format!("{} complained about your email", mail.from_name.as_deref().unwrap_or(&mail.from))),
                        json!("climbOS stopped all email to them. Read their reply and decide whether to answer."),
                        json!(format!("outreach/unibox?thread={}", found.thread_id)),
                    ],
                )
                .await?;
        }
        return Ok(if auto.auto { Kind::AutoReplies } else { Kind::Replies });
    }
    if auto.auto {
        return Ok(Kind::AutoReplies);
    }
    let Some(ai) = d.ai.clone() else { return Ok(Kind::Replies) };
    let created_by = campaign.as_ref().and_then(|c| text(c, "created_by"));
    let Some(actor) = ai_actor(ctx, &ws, created_by.as_deref()).await? else { return Ok(Kind::Replies) };
    // A person's label (or a person clearing it) stands: the AI isn't asked (nothing spent on a label that would be
    // ignored), and the draft follows the person's label.
    let current = ctx.db.service_row("select label, label_source from public.outreach_threads where id = $1", &[json!(found.thread_id)]).await?.unwrap_or(Value::Null);
    let label = if current["label_source"] == json!("person") {
        let Some(mine) = text(&current, "label") else { return Ok(Kind::Replies) };
        mine
    } else {
        let custom = ctx.db.service_rows("select key, name from public.outreach_labels where workspace_id = $1", &[json!(ws)]).await?;
        let mut labels = built_in_choices();
        labels.extend(custom.iter().map(|c| (text(c, "key").unwrap_or_default(), text(c, "name").unwrap_or_default())));
        let Ok(label) = ai.label(&ws, &actor, &found.thread_id, &text_, &labels).await else { return Ok(Kind::Replies) };
        ctx.db.service_rows("select public.apply_outreach_label($1, $2, 'ai')", &[json!(found.thread_id), json!(label)]).await?;
        label
    };

    // A drafted answer, for the owner to edit and send. Never sent by itself.
    if DRAFT_FOR.contains(&label.as_str()) {
        draft_answer(ctx, ai.as_ref(), m, &found.thread_id, &label, &actor, &text_, mail.from_name.as_deref()).await?;
    }
    Ok(Kind::Replies)
}

/// JavaScript truthiness of a settings value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `stopCompany`: someone at a company replied, so nobody else there gets more of this workspace's campaigns.
async fn stop_company(q: &Tx, ws: &str, item_id: &str, counterpart: &str) -> Result<(), TaskError> {
    let Some(domain) = counterpart.split('@').nth(1).map(str::to_lowercase) else { return Ok(()) };
    let free = q.row("select public.is_free_mail($1) as free", &[json!(counterpart)]).await?.is_some_and(|r| r["free"] == json!(true));
    if free {
        return Ok(());
    }
    let rows = q
        .query(
            "select i.id::text, i.status::text from public.outreach_items i join public.outreach_batches b on b.id = i.batch_id
             where i.workspace_id = $1 and i.id <> $2 and b.engine = 'v2' and b.status in ('draft', 'pending', 'approved', 'sending')
               and i.status in ('queued', 'emailed') and split_part(i.email, '@', 2) = $3
               and coalesce((b.settings ->> 'stop_company_on_reply')::boolean, true)",
            &[json!(ws), json!(item_id), json!(domain)],
        )
        .await?;
    for r in rows {
        let status = if r["status"] == "queued" { "skipped" } else { "stopped" };
        mark_item(q, ws, &text(&r, "id").unwrap_or_default(), status, Some("company_replied"), None).await?;
    }
    Ok(())
}

/// `aiActor`: the campaign's creator if still an owner or editor, else an owner.
async fn ai_actor(ctx: &TaskCtx, ws: &str, preferred: Option<&str>) -> Result<Option<String>, TaskError> {
    let r = ctx
        .db
        .service_row(
            "select user_id::text from public.workspace_members where workspace_id = $1 and role in ('owner', 'editor') order by (user_id = $2) desc, (role = 'owner') desc limit 1",
            &[json!(ws), json!(preferred)],
        )
        .await?;
    Ok(r.and_then(|r| text(&r, "user_id")))
}

/// `draftAnswer`.
#[allow(clippy::too_many_arguments)]
async fn draft_answer(ctx: &TaskCtx, ai: &dyn OutreachAi, m: &Mailbox, thread_id: &str, label: &str, actor: &str, reply: &str, name: Option<&str>) -> Result<(), TaskError> {
    let ws = &m.r.workspace_id;
    let mut q = ctx.db.as_service().await?;
    let t = q.row("select draft_source from public.outreach_threads where id = $1", &[json!(thread_id)]).await?;
    if t.as_ref().and_then(|t| text(t, "draft_source")).as_deref() == Some("person") {
        return Ok(());
    }
    let history = q.query("select direction, body_text from public.outreach_messages where thread_id = $1 and kind in ('campaign', 'subsequence', 'reply') order by created_at", &[json!(thread_id)]).await?;
    let sender = q.row("select sender_name from public.outreach_sender($1)", &[json!(ws)]).await?;
    let business = q.row("select name from public.workspaces where id = $1", &[json!(ws)]).await?;
    // The booking link for Interested replies (gap G11): the campaign maker's own, else the team's.
    let booking = q.row("select public.outreach_booking_url($1::uuid, $2::uuid) as u", &[json!(ws), json!(actor)]).await?.and_then(|r| text(&r, "u")).filter(|u| u.starts_with("https://"));
    q.commit().await?;
    let business_name = business.as_ref().and_then(|b| text(b, "name"));
    let sender_name = m.sender_name.clone().or_else(|| sender.as_ref().and_then(|s| text(s, "sender_name"))).or_else(|| business_name.clone()).unwrap_or_default();
    let past = &history[..history.len().saturating_sub(1)];
    let context = DraftContext {
        label: label.into(),
        reply: reply.into(),
        history: past
            .iter()
            .map(|h| {
                let body = text(h, "body_text").unwrap_or_default();
                (h["direction"] == "out", body.split("\n--\n").next().unwrap_or("").to_string())
            })
            .collect(),
        sender_name,
        business: business_name.unwrap_or_default(),
        recipient_name: name.map(String::from),
        booking_url: booking,
    };
    let Ok(draft) = ai.draft(ws, actor, thread_id, &context).await else { return Ok(()) };
    let (_, _, max_words) = super::replies::draft_prompt(&context);
    if super::replies::draft_problem(&draft, context.booking_url.as_deref(), max_words).is_some() {
        return Ok(());
    }
    ctx.db
        .service_rows("update public.outreach_threads set draft_body = $2, draft_source = 'ai', draft_at = now() where id = $1 and draft_source is distinct from 'person'", &[json!(thread_id), json!(js_slice(&draft, 10000))])
        .await?;
    Ok(())
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36 && uuid::Uuid::parse_str(s).is_ok()
}

/// outreach_sync: `{ mailbox_id }`, on the mailbox's own queue.
pub fn outreach_sync(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(id) = payload["mailbox_id"].as_str().filter(|s| is_uuid(s)).map(String::from) else { return Ok(()) };
        let mut rand = super::time::random;
        let mut d = Deps { now: super::now_ms(), rand: &mut rand, ai: super::ai::RunnerAi::from_app() };
        let s = sync_mailbox(&ctx, &mut d, &id).await?;
        if s.replies > 0 || s.bounces > 0 {
            let mut v = s.to_json();
            v["mailbox_id"] = json!(id);
            ctx.log.info("outreach sync", Some(v));
        }
        Ok(())
    })
}
