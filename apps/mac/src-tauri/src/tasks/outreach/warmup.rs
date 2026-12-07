//! Own-mailbox warm-up (owner's decision 2026-12-07, docs/gaps-2026-12.md G26): the team's own mailboxes warm each
//! other, plus any warm-up seed mailboxes added in Admin › Outreach engine. There is no paid pool. The platform switch
//! `outreach_warmup_enabled` is on since 20261228900000; Owners and Admins switch each mailbox on. Limits: a mailbox
//! sends at most [`OWN_DAILY_MAX`] warm-up emails a day, and the same two mailboxes exchange at most
//! [`PAIR_DAILY_CAP`] first emails a day, so a small team's warm-up stays small ([`capped_today`]).
//!
//! Ported from apps/worker/src/outreach/warmup.ts
//! with packages/outreach/src/warmup.ts (the ramp, pairing across the network, ordinary emails with no links, and what
//! the receiving mailbox does with them) and hash.ts's seeded random numbers.
//!
//! - `outreach_warmup_tick` (every 5 minutes): queues `outreach_warmup_send` for every opted-in mailbox whose next
//!   warm-up email is due, and every warm-up reply that is due, on the sender's own queue.
//! - `outreach_warmup_send`: picks a partner (other workspaces and providers first, never the same domain, within
//!   daily caps), writes an ordinary email and sends it; replies go in the same thread.
//! - [`on_warmup_mail`]: the recipient's reply sync sees a warm-up email by the Message-ID climbOS minted, records where
//!   it landed, rescues it from spam, marks it read and sometimes important, and maybe schedules a reply. It never
//!   reaches the Unibox. Seed mailboxes (staff's) are looked up by Message-ID instead ([`check_seed_warmup`]).
//!
//! Adapted from Warmbly (Apache-2.0, https://github.com/warmbly/warmbly) through the TypeScript, which credits it.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::inbound::{load_mailbox, Deps, Mailbox};
use super::js;
use super::mail::{imap_options, key_of, open_client, refresh_access_token, send_guarded, smtp_options, Client, MailError};
use super::mime::{build_mime, new_message_id, Outgoing};
use super::parse::Inbound;
use super::read::{guarded, Change, Folder, MessageRef};
use super::time::local_parts;
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::{count, num, text};
use crate::tasks::notification_emails::js_slice;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

pub const WARMUP_START: f64 = 2.0;
const WARMUP_START_MINUTE: i64 = 8 * 60;
const WARMUP_END_MINUTE: i64 = 20 * 60;
const MISSING_AFTER_MINUTES: i64 = 120;
const DAY_MS: f64 = 86_400_000.0;

// ---------------------------------------------------------------- hash.ts and packages/outreach warmup.ts

/// hash.ts `seededRandom`: mulberry32 seeded with FNV-1a, numbers in [0, 1).
pub fn seeded_random(seed: &str) -> impl FnMut() -> f64 {
    let mut a = js::fnv1a32(seed);
    move || {
        a = a.wrapping_add(0x6d2b_79f5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    }
}

/// `Math.round`: halves go up.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `rampToday`: warm-up emails to send today, from about 2 a day up to the target, rising by 2 a day (1 when slow).
pub fn ramp_today(day: f64, target: f64, slow: bool, spam_recently: bool, seed: &str) -> f64 {
    let step = if slow { 1.0 } else { 2.0 };
    let base = target.min(WARMUP_START + day.max(0.0) * step);
    let mut rand = seeded_random(&format!("{seed}:wobble"));
    let wobble = if rand() < 0.15 { 0.6 } else { 0.75 + rand() * 0.35 };
    let n = round(base * wobble * if spam_recently { 0.75 } else { 1.0 });
    let n = n.max(WARMUP_START.min(target));
    target.min(n)
}

/// Own-mailbox warm-up: the most warm-up emails one mailbox sends in a day, whatever its target.
pub const OWN_DAILY_MAX: f64 = 40.0;
/// Own-mailbox warm-up: the most first emails one mailbox sends to the same partner in a day.
pub const PAIR_DAILY_CAP: f64 = 4.0;

/// The ramp without the daily wobble: what a mailbox is planned to send on `day` (0 is the first day).
pub fn ramp_base(day: f64, target: f64, slow: bool) -> f64 {
    let step = if slow { 1.0 } else { 2.0 };
    target.min(OWN_DAILY_MAX).min(WARMUP_START + day.max(0.0).floor() * step)
}

/// The planned ramp for the first `days` days, for the mailbox sheet's progress view.
pub fn ramp_schedule(target: f64, slow: bool, days: usize) -> Vec<f64> {
    (0..days).map(|d| ramp_base(d as f64, target, slow)).collect()
}

/// The most a mailbox can send in a day with `partners` other mailboxes to write to.
pub fn network_cap(partners: usize) -> f64 {
    partners as f64 * PAIR_DAILY_CAP
}

/// Today's number from the ramp, within the own-mailbox limits.
pub fn capped_today(today: f64, partners: usize) -> f64 {
    today.min(OWN_DAILY_MAX).min(network_cap(partners))
}

/// Partners already written to [`PAIR_DAILY_CAP`] times today (recipient ids of today's first emails).
pub fn pairs_full_today<'a>(recipients_today: impl IntoIterator<Item = &'a str>) -> HashSet<String> {
    let mut n: HashMap<&str, f64> = HashMap::new();
    for r in recipients_today {
        *n.entry(r).or_insert(0.0) += 1.0;
    }
    n.into_iter().filter(|(_, c)| *c >= PAIR_DAILY_CAP).map(|(r, _)| r.to_string()).collect()
}

/// warmup.ts `PoolMailbox`.
#[derive(Debug, Clone, PartialEq)]
pub struct PoolMailbox {
    pub id: String,
    pub workspace_id: Option<String>,
    pub domain: String,
    pub provider: String,
    pub received_today: f64,
    pub receive_cap: f64,
}

/// warmup.ts `PairHistory`.
#[derive(Debug, Clone, Default)]
pub struct PairHistory {
    pub recent_pairs: HashSet<String>,
    pub domain_counts_7d: HashMap<String, f64>,
    pub used_today: HashSet<String>,
}

/// `pickPartner`: never the same domain or mailbox, never one at its daily cap or already used today; other
/// workspaces first, then pairs not used in 72 hours; inside a bucket a weighted draw.
pub fn pick_partner<'p>(sender: &PoolMailbox, pool: &'p [PoolMailbox], history: &PairHistory, rand: &mut dyn FnMut() -> f64) -> Option<&'p PoolMailbox> {
    let eligible: Vec<&PoolMailbox> = pool.iter().filter(|m| m.id != sender.id && m.domain != sender.domain && m.received_today < m.receive_cap && !history.used_today.contains(&m.id)).collect();
    if eligible.is_empty() {
        return None;
    }
    let bucket = |m: &PoolMailbox| (if m.workspace_id.is_some() && m.workspace_id == sender.workspace_id { 2 } else { 0 }) + i32::from(history.recent_pairs.contains(&format!("{}>{}", sender.id, m.id)));
    let lowest = eligible.iter().map(|m| bucket(m)).min().unwrap_or(0);
    let in_bucket: Vec<&PoolMailbox> = eligible.into_iter().filter(|m| bucket(m) == lowest).collect();
    let weight = |m: &PoolMailbox| (1.0 / (1.0 + history.domain_counts_7d.get(&m.domain).copied().unwrap_or(0.0))) * (if m.provider != sender.provider { 1.3 } else { 1.0 }) * (1.0 / (1.0 + m.received_today));
    let total: f64 = in_bucket.iter().map(|m| weight(m)).sum();
    let mut x = rand() * total;
    for m in &in_bucket {
        x -= weight(m);
        if x <= 0.0 {
            return Some(m);
        }
    }
    in_bucket.last().copied()
}

/// warmup.ts `Engagement`.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Engagement {
    pub mark_read: bool,
    pub mark_important: bool,
    pub rescue: bool,
    pub reply: bool,
    pub neglect: bool,
}

/// `engagementFor`: what the receiving mailbox does with one warm-up email (stable per email).
pub fn engagement_for(token: &str, in_spam: bool, reply_rate: Option<f64>, recovering: bool) -> Engagement {
    let mut r = seeded_random(&format!("{token}:engage"));
    let neglect = r() < 0.07 && !in_spam;
    let reply_rate = if recovering { reply_rate.unwrap_or(0.35).max(0.6) } else { reply_rate.unwrap_or(0.35) };
    let rescue = in_spam && r() < if recovering { 0.95 } else { 0.85 };
    let mark_read = !neglect && r() < 0.95;
    let mark_important = !neglect && r() < if recovering { 0.6 } else { 0.3 };
    let reply = !neglect && r() < reply_rate;
    Engagement { mark_read, mark_important, rescue, reply, neglect }
}

const SUBJECTS: [&str; 18] = [
    "Quick question about Thursday", "Notes from today", "Following up on our chat", "Lunch next week?", "That article you mentioned", "Plans for the weekend", "Re-scheduling our call",
    "Thanks again", "Book recommendation", "Coffee sometime?", "Project timeline", "Catching up", "The workshop", "A small favour", "Your thoughts on this", "Weekend recap",
    "Ideas for the offsite", "Travel plans",
];
const OPENERS: [&str; 5] = ["Hi {name},", "Hello {name},", "Hey {name},", "Morning {name},", "Hi there,"];
const LINES: [&str; 14] = [
    "I was going through my notes and wanted to check one thing with you.",
    "Hope your week is going well so far.",
    "Thanks for the chat earlier, it was useful.",
    "I finally finished the book you recommended and really enjoyed it.",
    "Could we move our call to later in the week? Something came up on my side.",
    "I've been thinking about what you said about planning ahead.",
    "The team liked the idea, so let's talk about the next steps.",
    "I found a nice place for lunch near the office if you're free.",
    "Do you still have the list we put together last month?",
    "No rush on this, whenever you have a minute is fine.",
    "Let me know what works for you and I'll sort out the rest.",
    "I'll be away for a couple of days but back on Monday.",
    "The weather has been great here, perfect for a long walk.",
    "Shall we aim for the end of the month instead?",
];
const CLOSERS: [&str; 6] = ["Thanks,", "Best,", "Cheers,", "Speak soon,", "All the best,", "Talk later,"];
const REPLIES: [&str; 8] = [
    "Thanks for this, sounds good to me.",
    "Great, that works. Let's go with that.",
    "Thanks! I'll take a look later today.",
    "Good idea. Thursday afternoon is fine for me.",
    "Appreciate it. I'll get back to you by Friday.",
    "Sure, no problem at all.",
    "Perfect, see you then.",
    "Thanks for the reminder, almost forgot about it.",
];

fn pick<'a>(xs: &[&'a str], r: &mut dyn FnMut() -> f64) -> &'a str {
    xs.get((r() * xs.len() as f64).floor() as usize).copied().unwrap_or(xs[0])
}

/// `s.split(/\s+/)[0]`.
fn first_word(s: &str) -> &str {
    s.split(js::is_space).next().unwrap_or("")
}

/// `warmupEmail`: (subject, body) of a first warm-up email in a new thread.
pub fn warmup_email(seed: &str, from: &str, to: &str) -> (String, String) {
    let mut r = seeded_random(seed);
    let mut lines: Vec<&str> = Vec::new();
    let n = 1 + (r() * 3.0).floor() as usize;
    while lines.len() < n {
        let l = pick(&LINES, &mut r);
        if !lines.contains(&l) {
            lines.push(l);
        }
    }
    let to = Some(first_word(to)).filter(|w| !w.is_empty()).unwrap_or("there");
    let opener = pick(&OPENERS, &mut r).replacen("{name}", to, 1);
    let closer = pick(&CLOSERS, &mut r);
    let from_first = Some(first_word(from)).filter(|w| !w.is_empty()).unwrap_or(from);
    let body = format!("{opener}\n\n{}\n\n{closer}\n{from_first}", lines.join(" "));
    (pick(&SUBJECTS, &mut r).to_string(), body)
}

/// `warmupReply`: (subject, body) of a warm-up reply in the same thread.
pub fn warmup_reply(seed: &str, subject: &str, from_name: &str) -> (String, String) {
    let mut r = seeded_random(&format!("{seed}:reply"));
    let subject = if subject.get(..3).is_some_and(|p| p.eq_ignore_ascii_case("re:")) { subject.to_string() } else { format!("Re: {subject}") };
    let reply = pick(&REPLIES, &mut r);
    let closer = pick(&CLOSERS, &mut r);
    let from_first = Some(first_word(from_name)).filter(|w| !w.is_empty()).unwrap_or(from_name);
    (subject, format!("{reply}\n\n{closer}\n{from_first}"))
}

/// worker warmup.ts `firstName`: the name's first word, else the address's local part, capitalised.
pub fn first_name(name: Option<&str>, address: &str) -> String {
    let base = match name.map(js::trim).filter(|n| !n.is_empty()) {
        Some(n) => n.to_string(),
        None => {
            let local = address.split('@').next().unwrap_or("");
            let mut out = String::new();
            let mut in_run = false;
            for c in local.chars() {
                if matches!(c, '.' | '_' | '-') {
                    if !in_run {
                        out.push(' ');
                    }
                    in_run = true;
                } else {
                    out.push(c);
                    in_run = false;
                }
            }
            out
        }
    };
    let w = first_word(&base);
    let mut cs = w.chars();
    match cs.next() {
        Some(c) if !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') => c.to_uppercase().collect::<String>() + cs.as_str(),
        _ => w.to_string(),
    }
}

// ---------------------------------------------------------------- the engine side

pub fn send_queue(mailbox_id: &str) -> String {
    format!("outreach_mb:{mailbox_id}")
}

pub fn seed_queue(seed_id: &str) -> String {
    format!("outreach_seed:{seed_id}")
}

/// `warmupOn`.
pub async fn warmup_on(ctx: &TaskCtx) -> Result<bool, TaskError> {
    Ok(ctx.db.service_row("select public.outreach_platform_flag('outreach_warmup_enabled') as on", &[]).await?.is_some_and(|r| r["on"] == json!(true)))
}

/// The engine's `defaultEnqueue`, as the runner's own queries queue (outreach_tick.rs explains why).
async fn enqueue(ctx: &TaskCtx, task: &str, payload: Value, queue: &str, job_key: &str) -> Result<(), TaskError> {
    ctx.db
        .runner_rows(
            "select graphile_worker.add_job(identifier => $1, payload => $2::json, queue_name => $3, max_attempts => 1, job_key => $4, job_key_mode => 'preserve_run_at')",
            &[json!(task), json!(payload.to_string()), json!(queue), json!(job_key)],
        )
        .await?;
    Ok(())
}

/// `todayTarget`.
fn today_target(id: &str, started_ms: Option<i64>, target: f64, slow: bool, now: i64, spam_recently: bool) -> f64 {
    let day = started_ms.map(|s| (((now - s) as f64) / DAY_MS).floor().max(0.0)).unwrap_or(0.0);
    ramp_today(day, target, slow, spam_recently, &format!("{id}:{}", local_parts(now, Some("UTC")).ymd))
}

/// `WarmupTick`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Tick {
    pub queued: u32,
    pub replies: u32,
    pub missing: u32,
    pub off: bool,
}

/// `runWarmupTick`.
pub async fn run_warmup_tick(ctx: &TaskCtx, now: i64) -> Result<Tick, TaskError> {
    let mut out = Tick::default();
    if !warmup_on(ctx).await? {
        out.off = true;
        return Ok(out);
    }
    let at = iso_from_unix_ms(now);
    out.missing = ctx
        .db
        .service_rows(
            "update public.outreach_warmup_sends set placement = 'missing', checked_at = now() where status = 'sent' and placement is null and sent_at < $1::timestamptz - make_interval(mins => $2) returning id",
            &[json!(at), json!(MISSING_AFTER_MINUTES)],
        )
        .await?
        .len() as u32;
    let due = ctx
        .db
        .service_rows(
            &format!(
                "select m.id::text, {} as started_ms, m.warmup_target, m.warmup_slow,
                   (select count(*) from public.outreach_warmup_sends w where w.sender_id = m.id and w.parent_id is null and w.created_at >= date_trunc('day', $1::timestamptz)) as sent_today,
                   exists (select 1 from public.outreach_warmup_sends w where w.sender_id = m.id and w.placement = 'spam' and w.created_at > $1::timestamptz - interval '48 hours') as spam_recent,
                   public.outreach_warmup_partners(m.id) as partners
                 from public.outreach_mailboxes m
                 where m.warmup_enabled and m.status <> 'error' and (m.connection_id is not null or m.pool_mailbox_id is not null) and 'modify' = any (m.capabilities)
                   and (m.warmup_next_at is null or m.warmup_next_at <= $1)
                 limit 1000",
                "floor(extract(epoch from m.warmup_started_at) * 1000)::float8"
            ),
            &[json!(at)],
        )
        .await?;
    let minute = local_parts(now, Some("UTC")).minute;
    for m in &due {
        if !(WARMUP_START_MINUTE..WARMUP_END_MINUTE).contains(&minute) {
            break;
        }
        let id = text(m, "id").unwrap_or_default();
        let target = today_target(&id, m["started_ms"].as_f64().map(|x| x as i64), num(m, "warmup_target"), m["warmup_slow"] == json!(true), now, m["spam_recent"] == json!(true));
        let target = capped_today(target, num(m, "partners").max(0.0) as usize);
        if num(m, "sent_today") >= target {
            continue;
        }
        enqueue(ctx, "outreach_warmup_send", json!({ "mailbox_id": id }), &send_queue(&id), &format!("outreach_warmup:{id}")).await?;
        out.queued += 1;
    }
    let replies = ctx
        .db
        .service_rows("select id::text, recipient_id::text, recipient_seed_id::text from public.outreach_warmup_sends where reply_due_at <= $1 and replied_at is null and status = 'sent' limit 500", &[json!(at)])
        .await?;
    for r in &replies {
        let id = text(r, "id").unwrap_or_default();
        let queue = match text(r, "recipient_id") {
            Some(m) => send_queue(&m),
            None => seed_queue(&text(r, "recipient_seed_id").unwrap_or_default()),
        };
        enqueue(ctx, "outreach_warmup_send", json!({ "reply_of": id }), &queue, &format!("outreach_warmup_reply:{id}")).await?;
        out.replies += 1;
    }
    Ok(out)
}

/// A staff seed mailbox (`loadSeed`).
#[derive(Debug, Clone)]
pub struct Seed {
    pub id: String,
    pub provider: String,
    pub address: String,
    pub auth: String,
    pub secret: String,
    pub scopes: Vec<String>,
}

/// `loadSeed`: an active seed mailbox.
pub async fn load_seed(ctx: &TaskCtx, id: &str) -> Result<Option<Seed>, TaskError> {
    let r = ctx.db.service_row("select id::text, provider, address, auth, secret_ciphertext, scopes from public.outreach_seed_mailboxes where id = $1 and status = 'active'", &[json!(id)]).await?;
    Ok(r.map(|r| Seed {
        id: text(&r, "id").unwrap_or_default(),
        provider: text(&r, "provider").unwrap_or_default(),
        address: text(&r, "address").unwrap_or_default(),
        auth: text(&r, "auth").unwrap_or_default(),
        secret: text(&r, "secret_ciphertext").unwrap_or_default(),
        scopes: r["scopes"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default(),
    }))
}

/// `seedClient`: IMAP and SMTP with the seed's saved password, or Gmail/Graph with its refresh token.
pub async fn seed_client(ctx: &TaskCtx, s: &Seed) -> Result<Client, MailError> {
    let Some(key) = key_of(ctx) else { return Err(MailError::NotReady("Seed mailboxes need CONNECTIONS_KEY.".into())) };
    let plain = crate::api::secrets::open(&s.secret, &key, None).map_err(|e| MailError::Db(format!("The seed mailbox's saved sign-in couldn't be opened ({e}).")))?;
    if s.auth == "imap" {
        let secret: Value = serde_json::from_str(&plain).map_err(|e| MailError::Db(e.to_string()))?;
        let password = secret["password"].as_str().unwrap_or("").to_string();
        let port = |k: &str| secret[k].as_u64().map(|p| p as u16);
        return Ok(Client::Smtp {
            address: s.address.clone(),
            smtp: smtp_options(&s.provider, &s.address, &password, secret["smtp_host"].as_str(), port("smtp_port")),
            imap: imap_options(&s.provider, &s.address, &password, secret["imap_host"].as_str(), port("imap_port")),
        });
    }
    let provider = if s.provider == "outlook" { "outlook" } else { "gmail" };
    let (id_var, secret_var) = if provider == "gmail" { ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET") } else { ("MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET") };
    let env = |k: &str| ctx.env.get(k).map(|v| js::trim(&v).to_string()).unwrap_or_default();
    let (token, _) = refresh_access_token(ctx, provider, &plain, &env(id_var), &env(secret_var), &s.scopes).await?;
    Ok(if provider == "gmail" { Client::Gmail { token } } else { Client::Graph { token, folders: Default::default() } })
}

/// A warm-up email's sender: one of the network's mailboxes or a staff seed.
enum Party {
    Mailbox(Box<Mailbox>),
    Seed(Seed),
}

impl Party {
    fn address(&self) -> &str {
        match self {
            Party::Mailbox(m) => &m.r.address,
            Party::Seed(s) => &s.address,
        }
    }

    fn name(&self) -> String {
        match self {
            Party::Mailbox(m) => m.sender_name.clone().unwrap_or_else(|| first_name(None, &m.r.address)),
            Party::Seed(s) => first_name(None, &s.address),
        }
    }
}

struct To {
    address: String,
    mailbox_id: Option<String>,
    seed_id: Option<String>,
    workspace_id: Option<String>,
}

/// Whether a warm-up recipient is one of the team's own mailboxes or an active warm-up seed, by id and address.
pub(crate) async fn own_recipient(ctx: &TaskCtx, mailbox_id: Option<&str>, seed_id: Option<&str>, address: &str) -> Result<bool, TaskError> {
    let row = ctx
        .db
        .service_row(
            "select exists (select 1 from public.outreach_mailboxes m where m.id = $1::uuid and lower(m.address) = lower($3))
                 or exists (select 1 from public.outreach_seed_mailboxes s where s.id = $2::uuid and s.status = 'active' and 'warmup' = any (s.purposes) and lower(s.address) = lower($3)) as ok",
            &[json!(mailbox_id), json!(seed_id), json!(address)],
        )
        .await?;
    Ok(row.is_some_and(|r| r["ok"] == json!(true)))
}

struct Parent {
    id: String,
    conversation: String,
    rfc: String,
    thread_id: Option<String>,
}

/// `WarmupSendOutcome`.
#[derive(Debug, Clone, PartialEq)]
pub enum SendOutcome {
    Sent(String),
    Idle(String),
}

fn idle(why: &str) -> Result<SendOutcome, TaskError> {
    Ok(SendOutcome::Idle(why.into()))
}

/// `sendWarmup`: a new conversation from a mailbox, or a reply in one.
pub async fn send_warmup(ctx: &TaskCtx, d: &mut Deps<'_>, mailbox_id: Option<&str>, reply_of: Option<&str>) -> Result<SendOutcome, TaskError> {
    if !warmup_on(ctx).await? {
        return idle("warm-up is off");
    }
    let now = d.now;
    if let Some(parent) = reply_of {
        return send_reply(ctx, parent, now).await;
    }
    let m = match mailbox_id {
        Some(id) => load_mailbox(ctx, id).await?,
        None => None,
    };
    let Some(m) = m.filter(|m| m.warmup_enabled && m.status != "error") else { return idle("not warming up") };
    let at = iso_from_unix_ms(now);
    let ms = "floor(extract(epoch from m.warmup_started_at) * 1000)::float8";

    // The network: the team's opted-in mailboxes (every workspace on this install is the team's), and the warm-up seeds
    // added in Admin › Outreach engine.
    let boxes = ctx
        .db
        .service_rows(
            &format!(
                "select m.id::text, m.workspace_id::text, m.address, m.provider, {ms} as started_ms, m.warmup_target, m.warmup_slow,
                   (select count(*) from public.outreach_warmup_sends w where w.recipient_id = m.id and w.created_at >= date_trunc('day', $1::timestamptz)) as received
                 from public.outreach_mailboxes m join public.workspaces ws on ws.id = m.workspace_id
                 where m.warmup_enabled and m.status <> 'error' and 'modify' = any (m.capabilities) and public.workspace_is_active(ws.id)"
            ),
            &[json!(at)],
        )
        .await?;
    let seeds = ctx
        .db
        .service_rows(
            "select s.id::text, s.address, s.provider, s.daily_cap,
               (select count(*) from public.outreach_warmup_sends w where w.recipient_seed_id = s.id and w.created_at >= date_trunc('day', $1::timestamptz)) as received
             from public.outreach_seed_mailboxes s where s.status = 'active' and 'warmup' = any (s.purposes)",
            &[json!(at)],
        )
        .await?;
    let domain = |a: &str| a.split('@').nth(1).unwrap_or("").to_string();
    let mut pool: Vec<PoolMailbox> = boxes
        .iter()
        .map(|b| {
            let id = text(b, "id").unwrap_or_default();
            let target = today_target(&id, b["started_ms"].as_f64().map(|x| x as i64), num(b, "warmup_target"), b["warmup_slow"] == json!(true), now, false);
            PoolMailbox {
                workspace_id: text(b, "workspace_id"),
                domain: domain(&text(b, "address").unwrap_or_default()),
                provider: text(b, "provider").unwrap_or_default(),
                received_today: num(b, "received"),
                receive_cap: 5f64.max((target * 1.2).ceil()),
                id,
            }
        })
        .collect();
    pool.extend(seeds.iter().map(|s| PoolMailbox {
        id: format!("seed:{}", text(s, "id").unwrap_or_default()),
        workspace_id: None,
        domain: domain(&text(s, "address").unwrap_or_default()),
        provider: text(s, "provider").unwrap_or_default(),
        received_today: num(s, "received"),
        receive_cap: num(s, "daily_cap"),
    }));
    let rows = ctx
        .db
        .service_rows(
            "select coalesce(w.recipient_id::text, 'seed:' || w.recipient_seed_id::text) as rid,
               split_part(coalesce(r.address, s.address), '@', 2) as domain,
               w.created_at > $2::timestamptz - interval '72 hours' as recent, w.created_at >= date_trunc('day', $2::timestamptz) as today
             from public.outreach_warmup_sends w
             left join public.outreach_mailboxes r on r.id = w.recipient_id
             left join public.outreach_seed_mailboxes s on s.id = w.recipient_seed_id
             where w.sender_id = $1 and w.parent_id is null and w.created_at > $2::timestamptz - interval '7 days'",
            &[json!(m.r.id), json!(at)],
        )
        .await?;
    let mut history = PairHistory::default();
    let mut today = Vec::new();
    for r in &rows {
        let rid = text(r, "rid").unwrap_or_default();
        *history.domain_counts_7d.entry(text(r, "domain").unwrap_or_default()).or_insert(0.0) += 1.0;
        if r["recent"] == json!(true) {
            history.recent_pairs.insert(format!("{}>{rid}", m.r.id));
        }
        if r["today"] == json!(true) {
            today.push(rid);
        }
    }
    // A small network: the same partner can take a few a day, up to PAIR_DAILY_CAP.
    history.used_today = pairs_full_today(today.iter().map(String::as_str));
    let me = PoolMailbox { id: m.r.id.clone(), workspace_id: Some(m.r.workspace_id.clone()), domain: domain(&m.r.address), provider: m.r.provider.clone(), received_today: 0.0, receive_cap: 0.0 };
    let partner = pick_partner(&me, &pool, &history, d.rand).cloned();
    let partners = pool.iter().filter(|p| p.id != me.id && p.domain != me.domain).count();
    // The next one, spread over the rest of the day.
    let left = (capped_today(today_target(&m.r.id, m.warmup_started_ms, m.warmup_target, m.warmup_slow, now, false), partners) - 1.0).max(1.0);
    let minutes_left = 30f64.max((WARMUP_END_MINUTE - local_parts(now, Some("UTC")).minute) as f64);
    let next = now as f64 + (minutes_left / left) * (0.55 + (d.rand)() * 0.9) * 60_000.0;
    ctx.db.service_rows("update public.outreach_mailboxes set warmup_next_at = $2 where id = $1", &[json!(m.r.id), json!(iso_from_unix_ms(next.trunc() as i64))]).await?;
    let Some(partner) = partner else { return idle("no partner") };

    let (to_address, to_name, to_workspace) = match partner.id.strip_prefix("seed:") {
        Some(seed) => match load_seed(ctx, seed).await? {
            Some(s) => (s.address, None, None),
            None => return idle("partner gone"),
        },
        None => match ctx.db.service_row("select address, sender_name, workspace_id::text from public.outreach_mailboxes where id = $1", &[json!(partner.id)]).await? {
            Some(r) => (text(&r, "address").unwrap_or_default(), text(&r, "sender_name"), text(&r, "workspace_id")),
            None => return idle("partner gone"),
        },
    };
    let seed = uuid::Uuid::new_v4().to_string();
    let from = m.sender_name.clone().unwrap_or_else(|| first_name(None, &m.r.address));
    let (subject, body) = warmup_email(&seed, &from, &first_name(to_name.as_deref(), &to_address));
    let is_seed = partner.id.starts_with("seed:");
    let to = To {
        address: to_address,
        mailbox_id: (!is_seed).then(|| partner.id.clone()),
        seed_id: partner.id.strip_prefix("seed:").map(String::from),
        workspace_id: if is_seed { None } else { to_workspace },
    };
    deliver(ctx, Party::Mailbox(Box::new(m)), to, &subject, &body, None, now).await
}

async fn send_reply(ctx: &TaskCtx, parent_id: &str, now: i64) -> Result<SendOutcome, TaskError> {
    let p = ctx
        .db
        .service_row(
            "select w.id::text, w.conversation::text, w.sender_id::text, w.sender_seed_id::text, w.recipient_id::text, w.recipient_seed_id::text, w.sender_workspace_id::text,
               w.recipient_workspace_id::text, w.rfc_message_id, w.subject, w.recipient_thread_id,
               (select count(*) from public.outreach_warmup_sends x where x.conversation = w.conversation)::int as depth
             from public.outreach_warmup_sends w where w.id = $1 and w.replied_at is null",
            &[json!(parent_id)],
        )
        .await?;
    let Some(p) = p else { return idle("already replied") };
    let pid = text(&p, "id").unwrap_or_default();
    ctx.db.service_rows("update public.outreach_warmup_sends set replied_at = now(), reply_due_at = null where id = $1", &[json!(pid)]).await?;
    // The recipient answers the sender.
    let from = match text(&p, "recipient_id") {
        Some(r) => load_mailbox(ctx, &r).await?.filter(|m| m.warmup_enabled && m.status != "error").map(|m| Party::Mailbox(Box::new(m))),
        None => load_seed(ctx, &text(&p, "recipient_seed_id").unwrap_or_default()).await?.map(Party::Seed),
    };
    let Some(from) = from else { return idle("recipient gone") };
    let to_address = match text(&p, "sender_id") {
        Some(s) => ctx.db.service_row("select address from public.outreach_mailboxes where id = $1", &[json!(s)]).await?,
        None => ctx.db.service_row("select address from public.outreach_seed_mailboxes where id = $1", &[p["sender_seed_id"].clone()]).await?,
    }
    .and_then(|r| text(&r, "address"))
    .filter(|a| !a.is_empty());
    let Some(to_address) = to_address else { return idle("sender gone") };
    let (subject, body) = warmup_reply(&pid, &text(&p, "subject").unwrap_or_default(), &from.name());
    let to = To { address: to_address, mailbox_id: text(&p, "sender_id"), seed_id: text(&p, "sender_seed_id"), workspace_id: text(&p, "sender_workspace_id") };
    let parent = Parent { id: pid, conversation: text(&p, "conversation").unwrap_or_default(), rfc: text(&p, "rfc_message_id").unwrap_or_default(), thread_id: text(&p, "recipient_thread_id") };
    deliver(ctx, from, to, &subject, &body, Some(parent), now).await
}

async fn deliver(ctx: &TaskCtx, from: Party, to: To, subject: &str, body: &str, parent: Option<Parent>, now: i64) -> Result<SendOutcome, TaskError> {
    // Warm-up never writes to anyone outside the team (G26): the address must be one of the team's own mailboxes or a
    // warm-up seed from Admin › Outreach engine, checked against the database right before sending.
    if !own_recipient(ctx, to.mailbox_id.as_deref(), to.seed_id.as_deref(), &to.address).await? {
        return idle("not one of the team's mailboxes");
    }
    let from_address = from.address().to_string();
    let from_name = from.name();
    let rfc = new_message_id(&from_address, None);
    let (sender_id, sender_seed, sender_ws) = match &from {
        Party::Mailbox(m) => (Some(m.r.id.clone()), None, Some(m.r.workspace_id.clone())),
        Party::Seed(s) => (None, Some(s.id.clone()), None),
    };
    let row = ctx
        .db
        .service_row(
            "insert into public.outreach_warmup_sends (sender_id, sender_seed_id, recipient_id, recipient_seed_id, sender_workspace_id, recipient_workspace_id, conversation, parent_id, rfc_message_id, subject, status)
             values ($1, $2, $3, $4, $5, $6, coalesce($7::uuid, gen_random_uuid()), $8, $9, $10, 'sending') returning id::text",
            &[
                json!(sender_id),
                json!(sender_seed),
                json!(to.mailbox_id),
                json!(to.seed_id),
                json!(sender_ws),
                json!(to.workspace_id),
                json!(parent.as_ref().map(|p| p.conversation.clone())),
                json!(parent.as_ref().map(|p| p.id.clone())),
                json!(rfc),
                json!(js_slice(subject, 200)),
            ],
        )
        .await?;
    let id = row.and_then(|r| text(&r, "id")).unwrap_or_default();
    let sent: Result<super::mail::SentRef, MailError> = async {
        let client = match &from {
            Party::Mailbox(m) => open_client(ctx, &m.r).await?,
            Party::Seed(s) => seed_client(ctx, s).await?,
        };
        let out = Outgoing {
            from_name: from_name.clone(),
            from_address: from_address.clone(),
            to: to.address.clone(),
            subject: subject.into(),
            text: body.into(),
            message_id: rfc.clone(),
            in_reply_to: parent.as_ref().map(|p| p.rfc.clone()),
            references: parent.as_ref().map(|p| vec![p.rfc.clone()]).unwrap_or_default(),
            date_ms: super::now_ms(),
            attachments: Vec::new(),
            ..Default::default()
        };
        let raw = build_mime(&out).map_err(MailError::Db)?;
        let thread = parent.as_ref().and_then(|p| p.thread_id.clone());
        match &from {
            Party::Mailbox(m) => send_guarded(ctx, &m.r, &client, raw.as_bytes(), thread.as_deref(), &rfc).await,
            Party::Seed(_) => client.send(ctx, raw.as_bytes(), thread.as_deref(), &rfc).await,
        }
    }
    .await;
    match sent {
        Ok(s) => {
            ctx.db
                .service_rows(
                    "update public.outreach_warmup_sends set status = 'sent', sent_at = $2, provider_message_id = $3, provider_thread_id = $4, rfc_message_id = $5 where id = $1",
                    &[json!(id), json!(iso_from_unix_ms(now)), json!(s.provider_message_id), json!(s.provider_thread_id), json!(js_slice(&s.rfc_message_id, 500))],
                )
                .await?;
            Ok(SendOutcome::Sent(id))
        }
        Err(e) => {
            let refused = matches!(e, MailError::Reconnect(_) | MailError::Rejected(_) | MailError::NotReady(_)) || matches!(e, MailError::Provider { status, .. } if (400..500).contains(&status));
            ctx.db.service_rows("update public.outreach_warmup_sends set status = $2 where id = $1", &[json!(id), json!(if refused { "failed" } else { "unknown" })]).await?;
            match e {
                MailError::Reconnect(m) | MailError::NotReady(m) => Ok(SendOutcome::Idle(m)),
                other => Err(TaskError(other.message().to_string())),
            }
        }
    }
}

/// `onWarmupMail`: the recipient's side of a warm-up email. True when the message is warm-up mail (so it stays out of
/// the Unibox).
pub async fn on_warmup_mail(ctx: &TaskCtx, d: &mut Deps<'_>, m: &Mailbox, r: &MessageRef, mail: &Inbound, client: &Client) -> Result<bool, MailError> {
    let mut ids: Vec<String> = mail.rfc_message_id.iter().chain(mail.in_reply_to.iter()).cloned().collect();
    ids.extend(mail.references.iter().cloned());
    ids.retain(|x| !x.is_empty());
    if ids.is_empty() {
        return Ok(false);
    }
    let w = ctx
        .db
        .service_row(
            "select id::text, recipient_id::text, placement from public.outreach_warmup_sends where rfc_message_id = any ($1::text[]) order by (rfc_message_id = $2) desc limit 1",
            &[json!(ids), json!(mail.rfc_message_id.clone().unwrap_or_default())],
        )
        .await?;
    let Some(w) = w else { return Ok(false) };
    if text(&w, "recipient_id").as_deref() != Some(m.r.id.as_str()) || text(&w, "placement").is_some() {
        return Ok(true);
    }
    let active = m.warmup_enabled && warmup_on(ctx).await?;
    engage(ctx, d, &text(&w, "id").unwrap_or_default(), r, client, Some(&m.r), active).await?;
    Ok(true)
}

/// `engage`: one warm-up email in the recipient's mailbox. `pool` guards a climbOS pool mailbox's client.
async fn engage(ctx: &TaskCtx, d: &mut Deps<'_>, send_id: &str, r: &MessageRef, client: &Client, pool: Option<&super::mail::MailboxRef>, active: bool) -> Result<(), TaskError> {
    let now = d.now;
    let in_spam = r.folder == Folder::Spam;
    let e = engagement_for(send_id, in_spam, None, false);
    if active && !e.neglect {
        // Engagement is best effort.
        let change = Change { read: e.mark_read, important: e.mark_important, to_inbox: e.rescue };
        let out = client.modify(ctx, &r.provider_message_id, change).await;
        if let Some(m) = pool {
            let _ = guarded(ctx, m, out).await;
        }
    }
    let depth = count(
        ctx.db.service_row("select count(*)::int as n from public.outreach_warmup_sends where conversation = (select conversation from public.outreach_warmup_sends where id = $1)", &[json!(send_id)]).await?.as_ref(),
        "n",
    );
    let reply_at = if active && e.reply && depth < 4 { Some(now + (45 + ((d.rand)() * 255.0).floor() as i64) * 60_000) } else { None };
    ctx.db
        .service_rows(
            "update public.outreach_warmup_sends set placement = $2, rescued = $3, opened = $4, important = $5, reply_due_at = $6, recipient_message_id = $7, recipient_thread_id = $8, checked_at = now() where id = $1",
            &[
                json!(send_id),
                json!(r.folder.as_str()),
                json!(active && e.rescue && in_spam),
                json!(active && e.mark_read),
                json!(active && e.mark_important),
                json!(reply_at.map(iso_from_unix_ms)),
                json!(js_slice(&r.provider_message_id, 500)),
                json!(r.provider_thread_id.as_deref().map(|t| js_slice(t, 500))),
            ],
        )
        .await?;
    Ok(())
}

/// `checkSeedWarmup`: seeds don't sync, so warm-up emails sent to them are looked up by Message-ID.
pub async fn check_seed_warmup(ctx: &TaskCtx, d: &mut Deps<'_>) -> Result<u32, TaskError> {
    let rows = ctx
        .db
        .service_rows("select id::text, recipient_seed_id::text, rfc_message_id from public.outreach_warmup_sends where recipient_seed_id is not null and status = 'sent' and placement is null order by sent_at limit 100", &[])
        .await?;
    let active = warmup_on(ctx).await?;
    let mut n = 0;
    for r in &rows {
        let Some(seed) = load_seed(ctx, &text(r, "recipient_seed_id").unwrap_or_default()).await? else { continue };
        // Anything that fails is tried again next time.
        let one: Result<bool, String> = async {
            let client = seed_client(ctx, &seed).await.map_err(|e| e.message().to_string())?;
            let Some(found) = client.find_by_rfc_id(ctx, &text(r, "rfc_message_id").unwrap_or_default()).await.map_err(|e| e.message().to_string())? else { return Ok(false) };
            engage(ctx, d, &text(r, "id").unwrap_or_default(), &found, &client, None, active).await.map_err(|e| e.0)?;
            Ok(true)
        }
        .await;
        if one == Ok(true) {
            n += 1;
        }
    }
    Ok(n)
}

fn uuid_of(v: &Value) -> Option<String> {
    v.as_str().filter(|s| s.len() == 36 && uuid::Uuid::parse_str(s).is_ok()).map(String::from)
}

/// outreach_warmup_tick (every 5 minutes).
pub fn outreach_warmup_tick(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        run_warmup_tick(&ctx, super::now_ms()).await?;
        Ok(())
    })
}

/// outreach_warmup_send: `{ mailbox_id }` or `{ reply_of }`, on the sender's queue.
pub fn outreach_warmup_send(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let mut rand = super::time::random;
        let mut d = Deps { now: super::now_ms(), rand: &mut rand, ai: None };
        send_warmup(&ctx, &mut d, uuid_of(&payload["mailbox_id"]).as_deref(), uuid_of(&payload["reply_of"]).as_deref()).await?;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases(name: &str) -> Vec<(Value, Value)> {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-warmup.json")).unwrap();
        f[name].as_array().unwrap_or_else(|| panic!("no {name}")).iter().map(|c| (c["in"].clone(), c["out"].clone())).collect()
    }

    fn n(v: &Value) -> Value {
        // JSON numbers as the TypeScript writes them (2, not 2.0).
        match v.as_f64() {
            Some(x) if x.fract() == 0.0 => json!(x as i64),
            _ => v.clone(),
        }
    }

    #[test]
    fn warmup_pairing_and_text_match_the_window() {
        for (i, o) in cases("seededRandom") {
            let mut r = seeded_random(i.as_str().unwrap());
            // serde_json reads the recorded numbers to within one unit in the last place.
            for want in o.as_array().unwrap() {
                assert!((r() - want.as_f64().unwrap()).abs() < 1e-15, "seededRandom({i})");
            }
        }
        for (i, o) in cases("rampToday") {
            let got = ramp_today(i["day"].as_f64().unwrap(), i["target"].as_f64().unwrap(), i["slow"] == json!(true), i["spamRecently"] == json!(true), i["seed"].as_str().unwrap());
            assert_eq!(n(&json!(got)), o, "rampToday({i})");
        }
        for (i, o) in cases("engagementFor") {
            let e = engagement_for(i["token"].as_str().unwrap(), i["inSpam"] == json!(true), i["replyRate"].as_f64(), i["recovering"] == json!(true));
            assert_eq!(json!({ "markRead": e.mark_read, "markImportant": e.mark_important, "rescue": e.rescue, "reply": e.reply, "neglect": e.neglect }), o, "engagementFor({i})");
        }
        for (i, o) in cases("warmupEmail") {
            let (subject, body) = warmup_email(i["seed"].as_str().unwrap(), i["from"].as_str().unwrap(), i["to"].as_str().unwrap());
            assert_eq!(json!({ "subject": subject, "body": body }), o, "warmupEmail({i})");
        }
        for (i, o) in cases("warmupReply") {
            let (subject, body) = warmup_reply(i["seed"].as_str().unwrap(), i["subject"].as_str().unwrap(), i["fromName"].as_str().unwrap());
            assert_eq!(json!({ "subject": subject, "body": body }), o, "warmupReply({i})");
        }
        let mb = |v: &Value| PoolMailbox {
            id: v["id"].as_str().unwrap().into(),
            workspace_id: v["workspaceId"].as_str().map(String::from),
            domain: v["domain"].as_str().unwrap().into(),
            provider: v["provider"].as_str().unwrap().into(),
            received_today: v["receivedToday"].as_f64().unwrap(),
            receive_cap: v["receiveCap"].as_f64().unwrap(),
        };
        for (i, o) in cases("pickPartner") {
            let pool: Vec<PoolMailbox> = i["pool"].as_array().unwrap().iter().map(mb).collect();
            let strings = |k: &str| i["history"][k].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect::<HashSet<_>>();
            let history = PairHistory {
                recent_pairs: strings("recentPairs"),
                used_today: strings("usedToday"),
                domain_counts_7d: i["history"]["domainCounts7d"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_f64().unwrap())).collect(),
            };
            let draws: Vec<f64> = i["rand"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
            let mut k = 0;
            let mut rand = || {
                let x = draws[k % draws.len()];
                k += 1;
                x
            };
            let got = pick_partner(&mb(&i["sender"]), &pool, &history, &mut rand).map(|p| p.id.clone());
            assert_eq!(json!(got), o, "pickPartner({i})");
        }
    }

    #[test]
    fn the_ramp_starts_small_rises_and_stops_at_the_limits() {
        // Two a day on day one, two more each day (one when slow), up to the target.
        assert_eq!(ramp_schedule(20.0, false, 12), vec![2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 14.0, 16.0, 18.0, 20.0, 20.0, 20.0]);
        assert_eq!(ramp_schedule(5.0, true, 6), vec![2.0, 3.0, 4.0, 5.0, 5.0, 5.0]);
        // Never above the own-mailbox maximum, even with a higher target saved before.
        assert_eq!(ramp_base(100.0, 80.0, false), OWN_DAILY_MAX);
        assert_eq!(ramp_base(-3.0, 40.0, false), 2.0);
        // The wobbled daily number stays between the start and the target.
        for day in 0..40 {
            let n = ramp_today(day as f64, 30.0, false, false, &format!("mb:{day}"));
            assert!((2.0..=30.0).contains(&n), "day {day}: {n}");
            assert!(n <= (ramp_base(day as f64, 30.0, false) * 1.1).ceil(), "day {day}: {n}");
        }
        // A small network caps it: one partner takes PAIR_DAILY_CAP a day, none means nothing to send.
        assert_eq!(capped_today(18.0, 1), PAIR_DAILY_CAP);
        assert_eq!(capped_today(18.0, 0), 0.0);
        assert_eq!(capped_today(18.0, 20), 18.0);
        assert_eq!(capped_today(70.0, 50), OWN_DAILY_MAX);
    }

    #[test]
    fn a_partner_takes_a_few_a_day_then_another_is_picked() {
        let full = pairs_full_today(["b", "b", "b", "b", "c", "c"]);
        assert_eq!(full, HashSet::from(["b".to_string()]));
        let mb = |id: &str, domain: &str| PoolMailbox { id: id.into(), workspace_id: Some("w".into()), domain: domain.into(), provider: "gmail".into(), received_today: 0.0, receive_cap: 50.0 };
        let me = mb("a", "acme.test");
        let pool = vec![me.clone(), mb("b", "beta.test"), mb("c", "gamma.test"), mb("d", "acme.test")];
        let history = PairHistory { used_today: full, ..Default::default() };
        let mut r = || 0.0;
        // b is full today and d shares the sender's domain: only c is left.
        assert_eq!(pick_partner(&me, &pool, &history, &mut r).map(|p| p.id.as_str()), Some("c"));
    }

    #[test]
    fn first_names() {
        assert_eq!(first_name(Some("  ada lovelace "), "x@y.test"), "Ada");
        assert_eq!(first_name(None, "bob.smith@y.test"), "Bob");
        assert_eq!(first_name(Some(""), "__carol-x@y.test"), "");
        assert_eq!(first_name(None, "élodie@y.test"), "Élodie");
    }
}
