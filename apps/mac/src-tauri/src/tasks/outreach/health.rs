//! outreach_health (every 30 minutes): apps/worker/src/outreach/engine.ts `runOutreachHealth` (each mailbox's score
//! and band from packages/outreach/src/health.ts, the automatic pause with the owners told) and `pickWinners` (ab.ts
//! `decideWinner` on the experiment statistics), then managed.ts `runManagedHealth` (climbOS's pool mailboxes: warm-up
//! stages and pauses from @climbos/leads outreach.ts `warmupDecision`, and what Admin › Managed sending shows).
//!
//! Health bands and thresholds follow Warmbly (Apache-2.0, https://github.com/warmbly/warmbly) through the
//! TypeScript, which credits it.

use serde_json::{json, Value};

use super::experiments::{analyse_experiment, Input, Prior, Variation};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::{num, text};
use crate::tasks::notification_emails::js_slice;
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    lo.max(hi.min(x))
}

/// health.ts `HealthInput`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct HealthInput {
    pub sent_7d: f64,
    pub hard_bounces_7d: f64,
    pub complaints_7d: f64,
    pub opt_outs_7d: f64,
    pub replies_7d: f64,
    /// (delivered, spam) over 14 days.
    pub warmup: Option<(f64, f64)>,
    /// (spf, dkim, dmarc, mx) passing.
    pub dns: Option<(bool, bool, bool, bool)>,
    pub blocklisted: bool,
    pub needs_sign_in: bool,
}

/// health.ts `Health`: score, band and the parts that took points off (biggest first).
#[derive(Debug, Clone, PartialEq)]
pub struct Health {
    pub score: f64,
    pub band: &'static str,
    pub parts: Vec<(&'static str, &'static str, f64)>,
}

impl Health {
    pub fn parts_json(&self) -> Value {
        json!(self.parts.iter().map(|(k, l, p)| json!({ "key": k, "label": l, "points": p })).collect::<Vec<_>>())
    }
}

/// `healthScore`.
pub fn health_score(h: &HealthInput) -> Health {
    let mut parts: Vec<(&'static str, &'static str, f64)> = Vec::new();
    let mut take = |key: &'static str, label: &'static str, points: f64| {
        if points > 0.0 {
            parts.push((key, label, round(points)));
        }
    };
    if h.sent_7d >= 20.0 {
        take("bounces", "Bounces", clamp(h.hard_bounces_7d / h.sent_7d / 0.1 * 40.0, 0.0, 40.0));
        take("opt_outs", "Unsubscribes", clamp((h.opt_outs_7d / h.sent_7d - 0.01) / 0.04 * 15.0, 0.0, 15.0));
        if h.sent_7d >= 100.0 && h.replies_7d / h.sent_7d < 0.01 {
            take("replies", "Few replies", 10.0);
        }
    }
    if h.complaints_7d > 0.0 {
        take("complaints", "Spam complaints", clamp(h.complaints_7d * 10.0, 0.0, 30.0));
    }
    if let Some((delivered, spam)) = h.warmup {
        if delivered >= 20.0 {
            take("warmup", "Warm-up landing in spam", clamp(spam / delivered / 0.4 * 30.0, 0.0, 30.0));
        }
    }
    if let Some((spf, dkim, dmarc, mx)) = h.dns {
        if !spf {
            take("spf", "Sender check (SPF)", 10.0);
        }
        if !dkim {
            take("dkim", "Signature check (DKIM)", 10.0);
        }
        if !dmarc {
            take("dmarc", "Domain policy (DMARC)", 8.0);
        }
        if !mx {
            take("mx", "Mail server (MX)", 5.0);
        }
    }
    if h.blocklisted {
        take("blocklist", "On a blocklist", 25.0);
    }
    if h.needs_sign_in {
        take("sign_in", "Needs you to sign in again", 20.0);
    }
    let score = clamp(100.0 - parts.iter().map(|p| p.2).sum::<f64>(), 0.0, 100.0);
    let bounce_rate = if h.sent_7d >= 50.0 { h.hard_bounces_7d / h.sent_7d } else { 0.0 };
    let band = if bounce_rate >= 0.1 || h.blocklisted {
        "blocked"
    } else if score < 50.0 {
        "throttled"
    } else if score < 80.0 {
        "watch"
    } else {
        "healthy"
    };
    parts.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    Health { score, band, parts }
}

/// `autoPauseReason`: a plain reason to pause the mailbox now, or None.
pub fn auto_pause_reason(sent: f64, bounces: f64, complaints: f64) -> Option<String> {
    if sent >= 50.0 && bounces / sent >= 0.05 {
        return Some(format!(
            "{} of the last {} emails bounced ({}%). Paused to protect your mailbox: check the list, then resume.",
            bounces as i64,
            sent as i64,
            round(bounces / sent * 100.0) as i64
        ));
    }
    if complaints >= 3.0 || (sent >= 100.0 && complaints / sent >= 0.003) {
        return Some(format!("{} people marked these emails as unwanted this week. Paused to protect your mailbox: look at who you're writing to and what you say, then resume.", complaints as i64));
    }
    None
}

/// A bounce spike in the last 24 hours (docs/ux-audit-1.5.md section 4, idea 7): the 7-day rule above needs 50 sends,
/// so a new mailbox or a bad list could bounce a third of a day's emails before it spoke up. At least this many sent…
pub const SPIKE_MIN_SENT: f64 = 10.0;
/// …at least this many hard bounces…
pub const SPIKE_MIN_BOUNCES: f64 = 3.0;
/// …and at least this share of the day's sends.
pub const SPIKE_RATE: f64 = 0.1;

/// A plain reason to pause the mailbox for a bounce spike today, with how to fix it, or None.
pub fn spike_pause_reason(sent_24h: f64, bounces_24h: f64) -> Option<String> {
    if sent_24h < SPIKE_MIN_SENT || bounces_24h < SPIKE_MIN_BOUNCES || bounces_24h / sent_24h < SPIKE_RATE {
        return None;
    }
    Some(format!(
        "{} of the {} emails sent in the last day bounced ({}%). Paused to protect your mailbox. To fix it: open the campaign's People, take out the addresses marked invalid or risky, check the rest in Leads › People, then resume.",
        bounces_24h as i64,
        sent_24h as i64,
        round(bounces_24h / sent_24h * 100.0) as i64
    ))
}

/// ab.ts `VariantResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct VariantResult {
    pub key: String,
    pub sent: f64,
    pub replies: f64,
    pub positive: f64,
    pub weight: Option<f64>,
}

/// ab.ts `decideWinner`: (status, key, headline).
pub fn decide_winner(results: &[VariantResult], positive_metric: bool, min_sample: f64, days_running: f64, min_days: Option<f64>) -> (&'static str, Option<String>, String) {
    let mut vs = results.to_vec();
    vs.sort_by(|a, b| a.key.cmp(&b.key));
    if vs.len() < 2 {
        return ("waiting", None, "Only one version".into());
    }
    let rate = |v: &VariantResult| if v.sent != 0.0 { (if positive_metric { v.positive } else { v.replies }) / v.sent } else { 0.0 };
    let leading = vs.iter().skip(1).fold(&vs[0], |x, y| if rate(y) > rate(x) { y } else { x }).clone();
    let lead = || {
        if leading.sent > 0.0 && rate(&leading) > 0.0 {
            ("leading", Some(leading.key.clone()), format!("{} is leading", leading.key))
        } else {
            ("waiting", None, "No results yet".to_string())
        }
    };
    if vs.iter().any(|v| v.sent < min_sample) {
        return lead();
    }
    let n = vs.len() as f64;
    let a = analyse_experiment(&Input {
        proportion: true,
        decrease: false,
        variations: vs
            .iter()
            .map(|v| Variation { key: v.key.clone(), name: v.key.clone(), weight: v.weight.unwrap_or(1.0 / n), units: v.sent, conversions: if positive_metric { v.positive } else { v.replies }, sum: 0.0, sum_squares: 0.0 })
            .collect(),
        alpha: 0.05,
        planned_units: Some(min_sample),
        days_running,
        min_days: min_days.unwrap_or(2.0),
        min_conversions: 3.0,
        // A flat prior lets large relative changes in reply rates show (ab.ts explains).
        prior: Prior { mean: 0.0, variance: 1.0, proper: false },
    });
    if a.verdict.status == "winner" {
        if let Some(k) = a.verdict.winner_key {
            return ("winner", Some(k.clone()), format!("{k} wins"));
        }
    }
    if a.verdict.status == "loser" {
        return ("winner", Some("A".into()), "A wins".into());
    }
    lead()
}

/// @climbos/leads outreach.ts `warmupDecision` for a pool mailbox: ("advance", stage), ("pause", reason) or "hold".
pub fn warmup_decision(stage: f64, stage_changed_ms: Option<f64>, sent_7d: f64, bounced_7d: f64, opted_out_7d: f64, now: i64) -> (&'static str, Option<f64>, Option<String>) {
    const CAPS: [f64; 5] = [5.0, 10.0, 20.0, 30.0, 40.0];
    let sent = sent_7d.max(0.0);
    if sent >= 20.0 {
        if bounced_7d / sent >= 0.08 {
            return ("pause", None, Some(format!("Bounces were {}% of sends in the last 7 days.", round(bounced_7d / sent * 100.0) as i64)));
        }
        if opted_out_7d / sent >= 0.05 {
            return ("pause", None, Some(format!("Opt-outs were {}% of sends in the last 7 days.", round(opted_out_7d / sent * 100.0) as i64)));
        }
    }
    if stage >= CAPS.len() as f64 {
        return ("hold", None, None);
    }
    // `new Date(null)` is the epoch, so a mailbox without a stage date has waited long enough.
    let days = (now as f64 - stage_changed_ms.unwrap_or(0.0)) / 86_400_000.0;
    let cap = CAPS[((stage - 1.0).max(0.0) as usize).min(CAPS.len() - 1)];
    let enough = sent >= 20f64.max(cap * 3.0);
    if days >= 7.0 && enough && bounced_7d / sent < 0.03 && opted_out_7d / sent < 0.02 {
        return ("advance", Some(stage + 1.0), None);
    }
    ("hold", None, None)
}

/// `runOutreachHealth`: (checked, paused, winners).
pub async fn run_outreach_health(ctx: &TaskCtx, now: i64) -> Result<(u32, u32, u32), TaskError> {
    let at = iso_from_unix_ms(now);
    let (mut checked, mut paused) = (0, 0);
    let boxes = ctx.db.service_rows("select m.id::text, m.workspace_id::text, m.address, m.status, m.health from public.outreach_mailboxes m order by m.updated_at limit 2000", &[]).await?;
    for m in &boxes {
        let (id, ws, address) = (text(m, "id").unwrap_or_default(), text(m, "workspace_id").unwrap_or_default(), text(m, "address").unwrap_or_default());
        let stats = ctx
            .db
            .service_row(
                "select
                   (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > $2::timestamptz - interval '7 days') as sent,
                   (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'in' and x.kind = 'bounce' and coalesce((x.bounce ->> 'hard')::boolean, false) and x.received_at > $2::timestamptz - interval '7 days') as bounces,
                   (select count(*) from public.outreach_items i where i.mailbox_id = $1 and i.status = 'opted_out' and i.updated_at > $2::timestamptz - interval '7 days') as opt_outs,
                   (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > $2::timestamptz - interval '1 day') as sent_24h,
                   (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'in' and x.kind = 'bounce' and coalesce((x.bounce ->> 'hard')::boolean, false) and x.received_at > $2::timestamptz - interval '1 day') as bounces_24h,
                   (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.direction = 'in' and x.kind = 'reply' and x.received_at > $2::timestamptz - interval '7 days') as replies,
                   ((select count(*) from public.outreach_threads t where t.mailbox_id = $1 and t.label = 'unsubscribe' and t.label_source = 'rule' and t.snippet ~* '(spam|harass|report you|gdpr|lawyer)' and t.last_inbound_at > $2::timestamptz - interval '7 days')
                    + (select count(*) from public.outreach_messages x where x.mailbox_id = $1 and x.kind = 'complaint' and x.received_at > $2::timestamptz - interval '7 days')) as complaints,
                   coalesce((select count(*) from public.outreach_warmup_sends w where w.sender_id = $1 and w.placement in ('inbox', 'spam', 'promotions') and w.created_at > $2::timestamptz - interval '14 days'), 0) as w_delivered,
                   coalesce((select count(*) from public.outreach_warmup_sends w where w.sender_id = $1 and w.placement = 'spam' and w.created_at > $2::timestamptz - interval '14 days'), 0) as w_spam,
                   (select d.checks_summary from public.outreach_domains d where d.workspace_id = $3 and d.domain = split_part($4, '@', 2)) as dns",
                &[json!(id), json!(at), json!(ws), json!(address)],
            )
            .await?
            .unwrap_or(Value::Null);
        let dns = stats["dns"].as_object().map(|d| {
            let pass = |k: &str| d.get(k).and_then(Value::as_str) != Some("fail");
            (pass("spf"), pass("dkim"), pass("dmarc"), pass("mx"))
        });
        let input = HealthInput {
            sent_7d: num(&stats, "sent"),
            hard_bounces_7d: num(&stats, "bounces"),
            complaints_7d: num(&stats, "complaints"),
            opt_outs_7d: num(&stats, "opt_outs"),
            replies_7d: num(&stats, "replies"),
            warmup: Some((num(&stats, "w_delivered"), num(&stats, "w_spam"))),
            dns,
            blocklisted: m["health"]["blocklisted"] == json!(true),
            needs_sign_in: m["status"] == "error",
        };
        let h = health_score(&input);
        let reason = if m["status"] == "active" {
            auto_pause_reason(input.sent_7d, input.hard_bounces_7d, input.complaints_7d).or_else(|| spike_pause_reason(num(&stats, "sent_24h"), num(&stats, "bounces_24h")))
        } else {
            None
        };
        let mut q = ctx.db.as_service().await?;
        let summary = json!({ "band": h.band, "parts": h.parts_json(), "at": at, "sent_7d": input.sent_7d as i64, "bounces_7d": input.hard_bounces_7d as i64, "complaints_7d": input.complaints_7d as i64 });
        q.query("update public.outreach_mailboxes set health_score = $2, health = health || $3::jsonb, updated_at = now() where id = $1", &[json!(id), json!(h.score as i64), json!(summary.to_string())]).await?;
        if let Some(reason) = reason {
            let rows = q.query("update public.outreach_mailboxes set status = 'paused', auto_paused = true, status_reason = $2 where id = $1 and status = 'active' returning id", &[json!(id), json!(reason)]).await?;
            if !rows.is_empty() {
                paused += 1;
                q.query(
                    "select public.notify($1, 'outreach.mailbox_paused', $2, $3, public.workspace_path($1, 'outreach/mailboxes'), 'owners')",
                    &[json!(ws), json!(format!("{address} was paused")), json!(js_slice(&reason, 300))],
                )
                .await?;
            }
        }
        q.commit().await?;
        checked += 1;
    }
    let winners = pick_winners(ctx, now).await?;
    Ok((checked, paused, winners))
}

/// `pickWinners`: locks in an A/B winner per step once the statistics say so (campaign setting auto_winner).
pub async fn pick_winners(ctx: &TaskCtx, now: i64) -> Result<u32, TaskError> {
    let mut n = 0;
    let campaigns = ctx.db.service_rows("select b.id::text, b.settings, b.steps, b.variant_state from public.outreach_batches b where b.engine = 'v2' and b.status in ('approved', 'sending')", &[]).await?;
    for c in &campaigns {
        let w = &c["settings"]["auto_winner"];
        // settings.ts: `enabled ?? true`, `metric ?? "replies"`, `min_sample ?? 100`.
        let enabled = if w["enabled"].is_null() { true } else { w["enabled"] == json!(true) };
        if !enabled {
            continue;
        }
        let positive = w["metric"] == "positive";
        let min_sample = w["min_sample"].as_f64().unwrap_or(100.0);
        let id = text(c, "id").unwrap_or_default();
        for (i, step) in c["steps"].as_array().into_iter().flatten().enumerate() {
            let has_variants = step["variants"].as_array().is_some_and(|v| !v.is_empty());
            let decided = !c["variant_state"][i.to_string()]["winner"].is_null() && c["variant_state"][i.to_string()]["winner"] != json!(false) && c["variant_state"][i.to_string()]["winner"] != json!("");
            if !has_variants || decided {
                continue;
            }
            let rows = ctx
                .db
                .service_rows(
                    "select x.variant, count(*) as sent,
                       count(*) filter (where exists (select 1 from public.outreach_messages r where r.thread_id = x.thread_id and r.direction = 'in' and r.kind = 'reply' and r.received_at > x.sent_at)) as replies,
                       count(*) filter (where exists (select 1 from public.outreach_threads t where t.id = x.thread_id and t.label in ('interested', 'meeting_booked'))) as positive,
                       floor(extract(epoch from min(x.sent_at)) * 1000)::float8 as first_ms
                     from public.outreach_messages x where x.batch_id = $1 and x.kind = 'campaign' and x.step = $2 and x.status = 'sent' and x.variant is not null
                     group by x.variant",
                    &[json!(id), json!(i)],
                )
                .await?;
            if rows.len() < 2 {
                continue;
            }
            let first = rows.iter().map(|r| r["first_ms"].as_f64().unwrap_or(f64::NAN)).fold(f64::INFINITY, f64::min);
            let results: Vec<VariantResult> = rows
                .iter()
                .map(|r| VariantResult { key: text(r, "variant").unwrap_or_default(), sent: num(r, "sent"), replies: num(r, "replies"), positive: num(r, "positive"), weight: None })
                .collect();
            let (status, key, _) = decide_winner(&results, positive, min_sample, ((now as f64 - first) / 86_400_000.0).floor(), None);
            if status == "winner" {
                ctx.db
                    .service_rows(
                        "update public.outreach_batches set variant_state = variant_state || jsonb_build_object($2::text, jsonb_build_object('winner', $3::text, 'at', $4::text)) where id = $1",
                        &[json!(id), json!(i.to_string()), json!(key), json!(iso_from_unix_ms(now))],
                    )
                    .await?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// `runManagedHealth`: (checked, advanced, paused, links ready).
pub async fn run_managed_health(ctx: &TaskCtx, now: i64, links: Option<&super::send::PublicLinks>) -> Result<(u32, u32, u32, bool), TaskError> {
    let at = iso_from_unix_ms(now);
    let (mut checked, mut advanced, mut paused) = (0, 0, 0);
    let rows = ctx
        .db
        .service_rows(
            "select p.id::text, p.address, p.warmup_stage, floor(extract(epoch from p.stage_changed_at) * 1000)::float8 as stage_changed_ms,
               (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.direction = 'out' and x.kind in ('campaign', 'subsequence') and x.status = 'sent' and x.sent_at > $1::timestamptz - interval '7 days') as sent_7d,
               (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.kind = 'bounce' and coalesce((x.bounce ->> 'hard')::boolean, true) and x.received_at > $1::timestamptz - interval '7 days') as bounced_7d,
               (select count(*) from public.outreach_items i where i.mailbox_id = m.id and i.status = 'opted_out' and i.updated_at > $1::timestamptz - interval '7 days') as opted_out_7d,
               (select count(*) from public.outreach_messages x where x.mailbox_id = m.id and x.kind = 'complaint' and x.received_at > $1::timestamptz - interval '7 days') as complaints_7d
             from public.outreach_pool_mailboxes p join public.outreach_mailboxes m on m.pool_mailbox_id = p.id
             where p.status = 'active'",
            &[json!(at)],
        )
        .await?;
    for r in &rows {
        checked += 1;
        let complaints = num(r, "complaints_7d");
        // Complaints count as opt-outs here, and three in a week pause the mailbox whatever the volume.
        let (action, stage, reason) = if complaints >= 3.0 {
            ("pause", None, Some(format!("{} people marked its emails as spam in the last 7 days.", complaints as i64)))
        } else {
            warmup_decision(num(r, "warmup_stage"), r["stage_changed_ms"].as_f64(), num(r, "sent_7d"), num(r, "bounced_7d"), num(r, "opted_out_7d") + complaints, now)
        };
        if action == "hold" {
            continue;
        }
        let id = text(r, "id").unwrap_or_default();
        let mut q = ctx.db.as_service().await?;
        if action == "advance" {
            let stage = stage.unwrap_or(0.0) as i64;
            q.query("update public.outreach_pool_mailboxes set warmup_stage = $2, stage_changed_at = $3, updated_at = now() where id = $1 and warmup_stage = $2 - 1", &[json!(id), json!(stage), json!(at)]).await?;
            q.query("select public.write_platform_audit(null, 'outreach.pool_mailbox_advanced', 'outreach_pool_mailbox', $1, jsonb_build_object('stage', $2::int))", &[json!(id), json!(stage)]).await?;
            advanced += 1;
        } else {
            let reason = reason.unwrap_or_default();
            q.query("update public.outreach_pool_mailboxes set status = 'paused', status_reason = $2, updated_at = now() where id = $1 and status = 'active'", &[json!(id), json!(js_slice(&reason, 300))]).await?;
            q.query("select public.write_platform_audit(null, 'outreach.pool_mailbox_paused', 'outreach_pool_mailbox', $1, jsonb_build_object('reason', $2::text))", &[json!(id), json!(reason)]).await?;
            paused += 1;
        }
        q.commit().await?;
    }
    let pool = ctx
        .db
        .service_row(
            "select count(*) filter (where p.status = 'active' and p.password_ciphertext is not null) as ready,
               count(*) filter (where exists (select 1 from public.outreach_mailboxes m where m.pool_mailbox_id = p.id)) as in_use
             from public.outreach_pool_mailboxes p",
            &[],
        )
        .await?
        .unwrap_or(Value::Null);
    let health = json!({ "links_ready": links.is_some(), "links_relay": links.is_some_and(|l| l.relay), "pool_ready": num(&pool, "ready") as i64, "pool_in_use": num(&pool, "in_use") as i64, "health_at": at });
    ctx.db.service_rows("update public.outreach_managed_service set health = health || $1::jsonb, last_checked_at = $2 where id", &[json!(health.to_string()), json!(at)]).await?;
    Ok((checked, advanced, paused, links.is_some()))
}

/// outreach_health (every 30 minutes, queue outreach_checks).
pub fn outreach_health(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let now = super::now_ms();
        let (checked, paused, winners) = run_outreach_health(&ctx, now).await?;
        if paused > 0 || winners > 0 {
            ctx.log.info("outreach health", Some(json!({ "checked": checked, "paused": paused, "winners": winners })));
        }
        // climbOS's pool mailboxes: warm-up stages, pauses, and what the admin checklist shows.
        let links = super::send::team_links();
        let (checked, advanced, paused, links_ready) = run_managed_health(&ctx, now, links.as_ref()).await?;
        if advanced > 0 || paused > 0 {
            ctx.log.info("managed sending health", Some(json!({ "checked": checked, "advanced": advanced, "paused": paused, "linksReady": links_ready })));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases(name: &str) -> Vec<(Value, Value)> {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-health.json")).unwrap();
        f[name].as_array().unwrap_or_else(|| panic!("no {name}")).iter().map(|c| (c["in"].clone(), c["out"].clone())).collect()
    }

    /// Equal JSON, numbers to within a relative 1e-9 (V8's and macOS's log and exp may differ in the last place).
    fn close(a: &Value, b: &Value, path: &str) {
        match (a, b) {
            (Value::Number(x), Value::Number(y)) => {
                let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
                assert!((x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1e-12), "{path}: {x} vs {y}");
            }
            (Value::Array(x), Value::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}");
                for (i, (p, q)) in x.iter().zip(y).enumerate() {
                    close(p, q, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(x), Value::Object(y)) => {
                let mut keys: Vec<&String> = x.keys().chain(y.keys()).collect();
                keys.sort();
                keys.dedup();
                for k in keys {
                    close(x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null), &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(a, b, "{path}"),
        }
    }

    fn input(i: &Value) -> HealthInput {
        let f = |k: &str| i[k].as_f64().unwrap_or(0.0);
        HealthInput {
            sent_7d: f("sent7d"),
            hard_bounces_7d: f("hardBounces7d"),
            complaints_7d: f("complaints7d"),
            opt_outs_7d: f("optOuts7d"),
            replies_7d: f("replies7d"),
            warmup: i["warmup"].as_object().map(|w| (w["delivered"].as_f64().unwrap_or(0.0), w["spam"].as_f64().unwrap_or(0.0))),
            dns: i["dns"].as_object().map(|d| (d["spf"] == json!(true), d["dkim"] == json!(true), d["dmarc"] == json!(true), d["mx"] == json!(true))),
            blocklisted: i["blocklisted"] == json!(true),
            needs_sign_in: i["needsSignIn"] == json!(true),
        }
    }

    #[test]
    fn health_scores_and_pauses_match_the_window() {
        for (i, o) in cases("healthScore") {
            let h = health_score(&input(&i));
            close(&json!({ "score": h.score, "band": h.band, "parts": h.parts_json() }), &o, "healthScore");
        }
        for (i, o) in cases("autoPauseReason") {
            assert_eq!(json!(auto_pause_reason(i["sent7d"].as_f64().unwrap(), i["hardBounces7d"].as_f64().unwrap(), i["complaints7d"].as_f64().unwrap())), o, "autoPauseReason({i})");
        }
        for (i, o) in cases("warmupDecision") {
            let ms = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis();
            let changed = i["stage_changed_at"].as_str().map(|s| ms(s) as f64);
            let now = ms(i["now"].as_str().unwrap());
            let (action, stage, reason) = warmup_decision(i["warmup_stage"].as_f64().unwrap(), changed, i["sent_7d"].as_f64().unwrap(), i["bounced_7d"].as_f64().unwrap(), i["opted_out_7d"].as_f64().unwrap(), now);
            let mut got = json!({ "action": action });
            if let Some(s) = stage {
                got["stage"] = json!(s as i64);
            }
            if let Some(r) = reason {
                got["reason"] = json!(r);
            }
            assert_eq!(got, o, "warmupDecision({i})");
        }
    }

    #[test]
    fn experiment_statistics_and_winners_match_the_window() {
        for (i, o) in cases("analyseExperiment") {
            close(&analyse_experiment(&Input::from_json(&i)).to_json(), &o, &format!("analyseExperiment({i})"));
        }
        for (i, o) in cases("decideWinner") {
            let results: Vec<VariantResult> = i["results"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| VariantResult { key: r["key"].as_str().unwrap().into(), sent: r["sent"].as_f64().unwrap(), replies: r["replies"].as_f64().unwrap(), positive: r["positive"].as_f64().unwrap(), weight: r["weight"].as_f64() })
                .collect();
            let o2 = &i["options"];
            let (status, key, headline) = decide_winner(&results, o2["metric"] == "positive", o2["minSample"].as_f64().unwrap(), o2["daysRunning"].as_f64().unwrap(), o2["minDays"].as_f64());
            assert_eq!(json!({ "status": status, "key": key, "headline": headline }), o, "decideWinner({i})");
        }
    }
}
