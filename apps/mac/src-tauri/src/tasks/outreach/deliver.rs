//! Deliverability that reads mail: apps/worker/src/outreach/deliverability.ts `ingestDmarc` and `unpackReport` with
//! packages/outreach/src/dmarc.ts (aggregate reports from staff's DMARC mailbox, gzip or zip inflated with flate2),
//! `sendPlacementTest` and `checkPlacementTests` (one test copy to every placement seed, then where each landed), and
//! the job kinds `outreach_dmarc`, `outreach_seeds`, `outreach_placement_test` and `outreach_personalise`
//! (tasks/outreach.ts `personalise`: AI first lines for a draft campaign).

use std::io::Read;
use std::sync::{Arc, OnceLock};

use fancy_regex::Regex;
use serde_json::{json, Value};

use super::ai::OutreachAi;
use super::inbound::{load_mailbox, Deps};
use super::js;
use super::mail::{open_client, send_guarded};
use super::mime::{build_mime, new_message_id, Outgoing};
use super::warmup::{check_seed_warmup, load_seed, seed_client};
use crate::db::values::iso_from_unix_ms;
use crate::tasks::db::text;
use crate::tasks::notification_emails::js_slice;
use crate::tasks::request::{run_request, ReqError};
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

const MAX_REPORT: u64 = 20_000_000;

// ---------------------------------------------------------------- dmarc.ts

/// `unpackReport`: the XML inside a report attachment (gzip, zip with deflate or stored, or plain XML), else None.
pub fn unpack_report(name: &str, data: &[u8]) -> Option<String> {
    static FEEDBACK: OnceLock<Regex> = OnceLock::new();
    static XML_NAME: OnceLock<Regex> = OnceLock::new();
    let lossy = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    let inflate = |r: &mut dyn Read| -> Option<Vec<u8>> {
        let mut out = Vec::new();
        r.take(MAX_REPORT + 1).read_to_end(&mut out).ok()?;
        (out.len() as u64 <= MAX_REPORT).then_some(out)
    };
    if data.len() >= 2 && data[0] == 0x1f && data[1] == 0x8b {
        return inflate(&mut flate2::read::MultiGzDecoder::new(data)).map(|b| lossy(&b));
    }
    // `readUInt32LE(0)` and the header fields throw on a short buffer: no report.
    let u16le = |at: usize| data.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize);
    let u32le = |at: usize| data.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    if u32le(0)? == 0x0403_4b50 {
        let (method, size, name_len, extra) = (u16le(8)?, u32le(18)?, u16le(26)?, u16le(28)?);
        let start = (30 + name_len + extra).min(data.len());
        let end = if size > 0 { (start + size).min(data.len()) } else { data.len() };
        let body = &data[start..end.max(start)];
        return match method {
            0 => Some(lossy(body)),
            8 => inflate(&mut flate2::read::DeflateDecoder::new(body)).map(|b| lossy(&b)),
            _ => None,
        };
    }
    let t = lossy(data);
    let feedback = FEEDBACK.get_or_init(|| js::regex(r"<feedback[\s>]", ""));
    let xml_name = XML_NAME.get_or_init(|| js::regex(r"\.xml$", "i"));
    (js::test(feedback, &t) || js::test(xml_name, name)).then_some(t)
}

/// dmarc.ts `DmarcRecord`.
#[derive(Debug, Clone, PartialEq)]
pub struct DmarcRecord {
    pub source_ip: String,
    pub count: f64,
    pub disposition: String,
    pub dkim_pass: bool,
    pub spf_pass: bool,
    pub header_from: String,
}

/// dmarc.ts `DmarcReport`; begin and end in Unix milliseconds.
#[derive(Debug, Clone, PartialEq)]
pub struct DmarcReport {
    pub org_name: String,
    pub report_id: String,
    pub domain: String,
    pub policy: Option<String>,
    pub begin_ms: f64,
    pub end_ms: f64,
    pub records: Vec<DmarcRecord>,
}

fn decode(s: &str) -> String {
    static CDATA: OnceLock<Regex> = OnceLock::new();
    let cdata = CDATA.get_or_init(|| js::regex(r"<!\[CDATA\[([\s\S]*?)\]\]>", "g"));
    let s = cdata.replace_all(s, "$1").into_owned();
    let s = s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&");
    js::trim(&s).to_string()
}

fn blocks(xml: &str, tag: &str) -> Vec<String> {
    let re = js::regex(&format!(r"<{tag}(?:\s[^>]*)?>([\s\S]*?)</{tag}>"), "gi");
    re.captures_iter(xml).filter_map(Result::ok).filter_map(|c| c.get(1).map(|m| m.as_str().to_string())).collect()
}

fn first(xml: &str, tag: &str) -> Option<String> {
    blocks(xml, tag).into_iter().next().map(|b| decode(&b))
}

/// JavaScript's `Number(text)` (`Number(null)` is 0).
pub fn js_number(s: Option<&str>) -> f64 {
    let Some(s) = s else { return 0.0 };
    let t = js::trim(s);
    if t.is_empty() {
        return 0.0;
    }
    let lower = t.to_ascii_lowercase();
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = lower.strip_prefix(prefix) {
            return u64::from_str_radix(digits, radix).map(|v| v as f64).unwrap_or(f64::NAN);
        }
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if t.chars().any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// `parseDmarcReport`: one aggregate report, or None when it isn't one. Never runs entities or DTDs.
pub fn parse_dmarc_report(xml: &str) -> Option<DmarcReport> {
    static DTD: OnceLock<Regex> = OnceLock::new();
    if xml.encode_utf16().count() > 20_000_000 || js::test(DTD.get_or_init(|| js::regex(r"<!DOCTYPE|<!ENTITY", "i")), xml) {
        return None;
    }
    let meta = blocks(xml, "report_metadata").into_iter().next()?;
    let pol = blocks(xml, "policy_published").into_iter().next()?;
    let range = blocks(&meta, "date_range").into_iter().next().unwrap_or_default();
    let begin = js_number(first(&range, "begin").as_deref());
    let end = js_number(first(&range, "end").as_deref());
    let domain = first(&pol, "domain").map(|d| d.to_lowercase()).filter(|d| !d.is_empty())?;
    if !begin.is_finite() || !end.is_finite() {
        return None;
    }
    let records = blocks(xml, "record")
        .into_iter()
        .take(10_000)
        .map(|r| {
            let row = blocks(&r, "row").into_iter().next().unwrap_or_default();
            let evaluated = blocks(&row, "policy_evaluated").into_iter().next().unwrap_or_default();
            let count = js_number(first(&row, "count").as_deref());
            let identifiers = blocks(&r, "identifiers").into_iter().next().unwrap_or_default();
            DmarcRecord {
                source_ip: first(&row, "source_ip").unwrap_or_default(),
                count: if count.is_nan() || count == 0.0 { 0.0 } else { count.max(0.0) },
                disposition: first(&evaluated, "disposition").unwrap_or_else(|| "none".into()).to_lowercase(),
                dkim_pass: first(&evaluated, "dkim").unwrap_or_else(|| "fail".into()).to_lowercase() == "pass",
                spf_pass: first(&evaluated, "spf").unwrap_or_else(|| "fail".into()).to_lowercase() == "pass",
                header_from: first(&identifiers, "header_from").unwrap_or_else(|| domain.clone()).to_lowercase(),
            }
        })
        .filter(|r| !r.source_ip.is_empty())
        .collect();
    Some(DmarcReport {
        org_name: js_slice(&first(&meta, "org_name").unwrap_or_else(|| "unknown".into()), 200),
        report_id: js_slice(&first(&meta, "report_id").unwrap_or_default(), 200),
        domain,
        policy: first(&pol, "p"),
        begin_ms: begin * 1000.0,
        end_ms: end * 1000.0,
        records,
    })
}

impl DmarcReport {
    /// The shape the TypeScript returns (dates as ISO text), for parity.
    pub fn to_json(&self) -> Value {
        let records: Vec<Value> = self
            .records
            .iter()
            .map(|r| {
                json!({ "sourceIp": r.source_ip, "count": num(r.count), "disposition": r.disposition, "dkim": if r.dkim_pass { "pass" } else { "fail" },
                        "spf": if r.spf_pass { "pass" } else { "fail" }, "headerFrom": r.header_from })
            })
            .collect();
        json!({ "orgName": self.org_name, "reportId": self.report_id, "domain": self.domain, "policy": self.policy, "begin": iso(self.begin_ms), "end": iso(self.end_ms), "records": records })
    }
}

/// `new Date(ms).toISOString()`; None where JavaScript throws (out of range).
fn iso(ms: f64) -> Option<String> {
    (ms.abs() <= 8.64e15).then(|| iso_from_unix_ms(ms.trunc() as i64))
}

/// A JSON number as JavaScript writes it (2, not 2.0).
fn num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        json!(x as i64)
    } else {
        json!(x)
    }
}

/// `summariseDmarc`: (messages, aligned, failed, quarantined, rejected, sources).
pub fn summarise_dmarc(reports: &[DmarcReport]) -> [f64; 6] {
    let mut s = [0.0; 6];
    let mut ips = std::collections::HashSet::new();
    for r in reports {
        for x in &r.records {
            s[0] += x.count;
            if x.dkim_pass || x.spf_pass {
                s[1] += x.count;
            } else {
                s[2] += x.count;
            }
            if x.disposition == "quarantine" {
                s[3] += x.count;
            }
            if x.disposition == "reject" {
                s[4] += x.count;
            }
            ips.insert(x.source_ip.clone());
        }
    }
    s[5] = ips.len() as f64;
    s
}

/// A message's attachments as the window's parser lists them: (file name, bytes).
fn attachments(raw: &[u8]) -> Vec<(String, Vec<u8>)> {
    use mail_parser::MimeHeaders;
    let Some(m) = mail_parser::MessageParser::default().parse(raw) else { return Vec::new() };
    m.attachments().map(|a| (a.attachment_name().unwrap_or("").to_string(), a.contents().to_vec())).collect()
}

/// `ingestDmarc`: new reports from staff's DMARC mailboxes, filed under the workspaces that send from each domain.
pub async fn ingest_dmarc(ctx: &TaskCtx) -> Result<u64, TaskError> {
    let seeds = ctx
        .db
        .service_rows(
            "select id::text, sync_cursor, floor(extract(epoch from created_at) * 1000)::float8 as created_ms from public.outreach_seed_mailboxes where status = 'active' and 'dmarc' = any (purposes) and auth = 'oauth'",
            &[],
        )
        .await?;
    let mut n = 0;
    for s in &seeds {
        let id = text(s, "id").unwrap_or_default();
        let Some(seed) = load_seed(ctx, &id).await? else { continue };
        let fail = |e: super::mail::MailError| TaskError(e.message().to_string());
        let client = seed_client(ctx, &seed).await.map_err(fail)?;
        let changes = client.changes(ctx, text(s, "sync_cursor").as_deref(), s["created_ms"].as_f64().unwrap_or(0.0) as i64).await.map_err(fail)?;
        for r in changes.refs.iter().take(200) {
            let Some(raw) = client.fetch_raw(ctx, &r.provider_message_id).await.map_err(fail)? else { continue };
            for (name, data) in attachments(&raw) {
                let Some(report) = unpack_report(&name, &data).and_then(|x| parse_dmarc_report(&x)) else { continue };
                let sum = summarise_dmarc(std::slice::from_ref(&report));
                let (Some(begin), Some(end)) = (iso(report.begin_ms), iso(report.end_ms)) else { return Err(TaskError("Invalid time value".into())) };
                let rows = ctx
                    .db
                    .service_rows(
                        "insert into public.outreach_dmarc_reports (workspace_id, domain, org_name, report_id, begin_at, end_at, policy, messages, aligned, failed, quarantined, rejected, sources)
                         select o.workspace_id, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12 from public.outreach_domains o where o.domain = $1
                         on conflict (workspace_id, domain, org_name, report_id) do nothing returning id",
                        &[
                            json!(report.domain),
                            json!(report.org_name),
                            json!(report.report_id),
                            json!(begin),
                            json!(end),
                            json!(report.policy),
                            num(sum[0]),
                            num(sum[1]),
                            num(sum[2]),
                            num(sum[3]),
                            num(sum[4]),
                            num(sum[5]),
                        ],
                    )
                    .await?;
                n += rows.len() as u64;
            }
        }
        ctx.db.service_rows("update public.outreach_seed_mailboxes set sync_cursor = $2, last_checked_at = now() where id = $1", &[json!(id), json!(js_slice(&changes.cursor, 4000))]).await?;
    }
    Ok(n)
}

// ---------------------------------------------------------------- placement tests

const PLACEMENT_WAIT_MINUTES: i64 = 30;

/// `sendPlacementTest`: one test copy from the mailbox to every active placement seed, one at a time.
pub async fn send_placement_test(ctx: &TaskCtx, test_id: &str) -> Result<u32, TaskError> {
    let t = ctx.db.service_row("select id::text, workspace_id::text, mailbox_id::text, status from public.outreach_placement_tests where id = $1", &[json!(test_id)]).await?;
    let Some(t) = t.filter(|t| t["status"] == "queued") else { return Ok(0) };
    let Some(m) = load_mailbox(ctx, &text(&t, "mailbox_id").unwrap_or_default()).await? else { return Ok(0) };
    let (tid, ws) = (text(&t, "id").unwrap_or_default(), text(&t, "workspace_id").unwrap_or_default());
    ctx.db.service_rows("update public.outreach_placement_tests set status = 'sending' where id = $1", &[json!(tid)]).await?;
    let seeds = ctx.db.service_rows("select id::text, provider, address from public.outreach_seed_mailboxes where status = 'active' and 'placement' = any (purposes) order by provider, address", &[]).await?;
    // The campaign's own first email when there is one (what really goes out), else a plain note.
    let sample = ctx
        .db
        .service_row("select subject, body_text from public.outreach_messages where mailbox_id = $1 and kind = 'campaign' and step = 0 and status = 'sent' order by created_at desc limit 1", &[json!(m.r.id)])
        .await?;
    let client = open_client(ctx, &m.r).await.map_err(|e| TaskError(e.message().to_string()))?;
    let mut sent = 0;
    for s in &seeds {
        let rfc = new_message_id(&m.r.address, None);
        ctx.db
            .service_rows(
                "insert into public.outreach_placement_results (test_id, workspace_id, seed_id, provider, rfc_message_id, status) values ($1, $2, $3, $4, $5, 'sending')",
                &[json!(tid), json!(ws), s["id"].clone(), s["provider"].clone(), json!(rfc)],
            )
            .await?;
        let out = Outgoing {
            from_name: m.sender_name.clone().unwrap_or_else(|| m.r.address.clone()),
            from_address: m.r.address.clone(),
            to: text(s, "address").unwrap_or_default(),
            subject: sample.as_ref().and_then(|x| text(x, "subject")).unwrap_or_else(|| "Quick question".into()),
            text: sample.as_ref().and_then(|x| text(x, "body_text")).unwrap_or_else(|| "Hi,\n\nI wanted to ask you a quick question about your week. Do you have a minute on Thursday?\n\nThanks".into()),
            message_id: rfc.clone(),
            date_ms: super::now_ms(),
            attachments: Vec::new(),
            ..Default::default()
        };
        let ok = match build_mime(&out) {
            Ok(raw) => send_guarded(ctx, &m.r, &client, raw.as_bytes(), None, &rfc).await.is_ok(),
            Err(_) => false,
        };
        let status = if ok { "update public.outreach_placement_results set status = 'sent', sent_at = now() where rfc_message_id = $1" } else { "update public.outreach_placement_results set status = 'failed' where rfc_message_id = $1" };
        ctx.db.service_rows(status, &[json!(rfc)]).await?;
        sent += u32::from(ok);
    }
    ctx.db
        .service_rows(
            "update public.outreach_placement_tests set status = $2, error = $3 where id = $1",
            &[json!(tid), json!(if sent > 0 { "checking" } else { "failed" }), if sent > 0 { Value::Null } else { json!("No test email could be sent.") }],
        )
        .await?;
    Ok(sent)
}

/// `checkPlacementTests`: where each copy landed; after 30 minutes a copy that hasn't arrived counts as missing.
pub async fn check_placement_tests(ctx: &TaskCtx, now: i64) -> Result<u32, TaskError> {
    let rows = ctx
        .db
        .service_rows(
            "select r.id::text, r.test_id::text, r.seed_id::text, r.rfc_message_id, floor(extract(epoch from r.sent_at) * 1000)::float8 as sent_ms from public.outreach_placement_results r
             join public.outreach_placement_tests t on t.id = r.test_id where t.status = 'checking' and r.status = 'sent' and r.placement is null limit 200",
            &[],
        )
        .await?;
    let mut n = 0;
    for r in &rows {
        let seed = match text(r, "seed_id") {
            Some(s) => load_seed(ctx, &s).await?,
            None => None,
        };
        let mut placement: Option<String> = None;
        if let Some(seed) = seed {
            if let Ok(client) = seed_client(ctx, &seed).await {
                if let Ok(Some(found)) = client.find_by_rfc_id(ctx, &text(r, "rfc_message_id").unwrap_or_default()).await {
                    placement = Some(found.folder.as_str().to_string());
                }
            }
        }
        // `new Date(sent_at)`: a missing time compares as NaN, never late.
        let late = r["sent_ms"].as_f64().is_some_and(|sent| (now as f64) - sent > (PLACEMENT_WAIT_MINUTES * 60_000) as f64);
        if placement.is_none() && late {
            placement = Some("missing".into());
        }
        if let Some(p) = placement {
            ctx.db.service_rows("update public.outreach_placement_results set placement = $2, checked_at = now() where id = $1", &[r["id"].clone(), json!(p)]).await?;
            n += 1;
        }
    }
    ctx.db
        .service_rows(
            "update public.outreach_placement_tests t set status = 'done', finished_at = now(), summary = (
               select jsonb_build_object(
                 'inbox', count(*) filter (where r.placement = 'inbox'), 'promotions', count(*) filter (where r.placement = 'promotions'),
                 'spam', count(*) filter (where r.placement = 'spam'), 'missing', count(*) filter (where r.placement in ('missing', 'other')),
                 'by_provider', (select jsonb_object_agg(p.provider, p.counts) from (
                   select r2.provider, jsonb_build_object('inbox', count(*) filter (where r2.placement = 'inbox'), 'promotions', count(*) filter (where r2.placement = 'promotions'),
                     'spam', count(*) filter (where r2.placement = 'spam'), 'missing', count(*) filter (where r2.placement in ('missing', 'other'))) as counts
                   from public.outreach_placement_results r2 where r2.test_id = t.id and r2.status = 'sent' group by r2.provider) p))
               from public.outreach_placement_results r where r.test_id = t.id and r.status = 'sent')
             where t.status = 'checking' and not exists (select 1 from public.outreach_placement_results r where r.test_id = t.id and r.status = 'sent' and r.placement is null)",
            &[],
        )
        .await?;
    Ok(n)
}

// ---------------------------------------------------------------- personalise

/// tasks/outreach.ts `personalise`: an AI first line (`{{first_line}}`) for everyone in a draft campaign without one.
pub async fn personalise(ctx: &TaskCtx, ai: Option<&dyn OutreachAi>, ws: &str, batch_id: &Value, actor: Option<&str>, progress: &crate::tasks::request::Progress) -> Result<Value, ReqError> {
    let Some(batch) = batch_id.as_str().filter(|_| crate::tasks::request::is_uuid(batch_id)) else { return Err(ReqError::permanent("batch_id is required.")) };
    let Some(actor) = actor else { return Err(ReqError::permanent("Someone has to ask for this.")) };
    let Some(ai) = ai else { return Err(ReqError::permanent("AI isn't set up for this workspace.")) };
    let b = ctx.db.service_row("select status::text, engine from public.outreach_batches where id = $1 and workspace_id = $2", &[json!(batch), json!(ws)]).await?;
    let Some(b) = b.filter(|b| b["engine"] == "v2") else { return Err(ReqError::permanent("Campaign not found.")) };
    if b["status"] != "draft" {
        return Err(ReqError::permanent("First lines can only be written before you ask for approval."));
    }
    let items = ctx
        .db
        .service_rows(
            "select i.id::text, i.vars, co.category, left(coalesce(to_jsonb(co) ->> 'description', ''), 400) as description
             from public.outreach_items i left join public.companies co on co.id = i.company_id
             where i.batch_id = $1 and coalesce(i.vars ->> 'first_line', '') = '' order by i.created_at limit 500",
            &[json!(batch)],
        )
        .await?;
    let (mut done, mut failed) = (0u64, 0u64);
    static STOP: OnceLock<Regex> = OnceLock::new();
    let stop = STOP.get_or_init(|| js::regex(r"credits|limit|isn't set up", "i"));
    for (n, it) in items.iter().enumerate() {
        progress.report("Writing first lines", Some(&format!("{} of {}", n + 1, items.len())), Some((n as f64 / items.len().max(1) as f64) * 100.0));
        let v = &it["vars"];
        let facts: Vec<(String, String)> = [("company", &v["company"]), ("website", &v["website"]), ("city", &v["city"]), ("their_role", &v["title"]), ("category", &it["category"]), ("about", &it["description"])]
            .into_iter()
            .filter_map(|(k, x)| x.as_str().filter(|s| !js::trim(s).is_empty()).map(|s| (k.to_string(), s.to_string())))
            .collect();
        let id = text(it, "id").unwrap_or_default();
        match ai.first_line(ws, actor, &id, &facts).await {
            Err(e) => {
                failed += 1;
                if js::test(stop, &e) {
                    break;
                }
            }
            Ok(line) => {
                let saved = ctx
                    .db
                    .service_rows(
                        "update public.outreach_items i set vars = i.vars || jsonb_build_object('first_line', $2::text) from public.outreach_batches b where i.id = $1 and b.id = i.batch_id and b.status = 'draft' returning i.id",
                        &[json!(id), json!(js_slice(&line, 300))],
                    )
                    .await?;
                done += saved.len() as u64;
            }
        }
    }
    Ok(json!({ "written": done, "failed": failed, "total": items.len() }))
}

// ---------------------------------------------------------------- the job kinds

/// outreach_dmarc (hourly): DMARC aggregate reports.
pub fn outreach_dmarc(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let n = ingest_dmarc(&ctx).await?;
        if n > 0 {
            ctx.log.info("dmarc reports filed", Some(json!({ "n": n })));
        }
        Ok(())
    })
}

/// outreach_seeds (every 2 minutes): seed warm-up and placement checks.
pub fn outreach_seeds(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let mut rand = super::time::random;
        let now = super::now_ms();
        let mut d = Deps { now, rand: &mut rand, ai: None };
        check_seed_warmup(&ctx, &mut d).await?;
        check_placement_tests(&ctx, now).await?;
        Ok(())
    })
}

/// outreach_placement_test (a job request: `{ test_id }`).
pub fn outreach_placement_test(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "outreach_placement_test", &payload, |req, progress| async move {
            let test_id = &req.payload["test_id"];
            if !crate::tasks::request::is_uuid(test_id) {
                return Err(ReqError::permanent("test_id is required."));
            }
            let owns = c.db.service_row("select 1 from public.outreach_placement_tests where id = $1 and workspace_id = $2", &[test_id.clone(), json!(req.workspace_id)]).await?.is_some();
            if !owns {
                return Err(ReqError::permanent("Test not found."));
            }
            progress.report("Sending the test emails", None, None);
            let sent = send_placement_test(&c, test_id.as_str().unwrap_or("")).await?;
            Ok(json!({ "sent": sent }))
        })
        .await
    })
}

/// outreach_personalise (a job request: `{ batch_id }`).
pub fn outreach_personalise(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        let ai: Option<Arc<dyn OutreachAi>> = super::ai::RunnerAi::from_app();
        run_request(&ctx, "outreach_personalise", &payload, |req, progress| async move {
            personalise(&c, ai.as_deref(), &req.workspace_id, &req.payload["batch_id"], req.requested_by.as_deref(), &progress).await
        })
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases(name: &str) -> Vec<(Value, Value)> {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-dmarc.json")).unwrap();
        f[name].as_array().unwrap_or_else(|| panic!("no {name}")).iter().map(|c| (c["in"].clone(), c["out"].clone())).collect()
    }

    fn bytes(hex: &str) -> Vec<u8> {
        hex::decode(hex).unwrap()
    }

    #[test]
    fn dmarc_reports_match_the_window() {
        for (i, o) in cases("unpackReport") {
            let got = unpack_report(i["name"].as_str().unwrap(), &bytes(i["hex"].as_str().unwrap()));
            assert_eq!(json!(got), o, "unpackReport({i})");
        }
        for (i, o) in cases("parseDmarcReport") {
            let got = parse_dmarc_report(i.as_str().unwrap()).map(|r| r.to_json()).unwrap_or(Value::Null);
            assert_eq!(got, o, "parseDmarcReport({i})");
        }
        for (i, o) in cases("summariseDmarc") {
            let reports: Vec<DmarcReport> = i.as_array().unwrap().iter().filter_map(|x| parse_dmarc_report(x.as_str().unwrap())).collect();
            let s = summarise_dmarc(&reports);
            let got = json!({ "messages": num(s[0]), "aligned": num(s[1]), "failed": num(s[2]), "quarantined": num(s[3]), "rejected": num(s[4]), "sources": num(s[5]) });
            assert_eq!(got, o, "summariseDmarc({i})");
        }
    }

    #[test]
    fn javascript_numbers() {
        assert_eq!(js_number(None), 0.0);
        assert_eq!(js_number(Some(" 12 ")), 12.0);
        assert_eq!(js_number(Some("0x10")), 16.0);
        assert!(js_number(Some("12abc")).is_nan());
        assert!(js_number(Some("inf")).is_nan());
        assert_eq!(js_number(Some("1e3")), 1000.0);
    }
}
