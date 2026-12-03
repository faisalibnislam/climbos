//! packages/runs/src/actions/insights.ts: read what customers say (the existing sentiment and theme analysis, no
//! external AI), turn complaints into a short report with fixes, pick happy customers' stories to share (with their
//! permission), and draft replies to reviews.
//!
//! climbOS has no posting API for Google Business Profile, Yelp or any other review site, so replies are copy-ready
//! text (and a brief for whoever manages the profiles), never posted.

use std::sync::Mutex;

use serde_json::{json, Value};

use super::content::{iso, map_limit, parse_ms, post_slots, slot_label, tick, weekday_label, write_one, SlotOpts, WriteState, CONTENT_STORIES, DAY_MS, WEEKDAYS};
use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, clean_str, clean_text, count, ids, js_round, len16, limits, line, num, obj, one_of, parse_object, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

pub const INSIGHTS_REPLIES: f64 = 25.0;
pub const INSIGHTS_THEMES: f64 = 5.0;

// ---------------------------------------------------------------- insights.analyse

fn analyse_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("days", count(o.get("days"), 7.0, 365.0, 90.0))]))
}

fn analyse_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE * 3.0, format!("Read your feedback from the last {} days and group it into themes", sc::n(p, "days")))
}

fn analyse_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        ctx.progress("reading feedback", Some(20.0));
        let r = ctx.call("insights.analyse", vec![p["days"].clone()]).await?;
        let complaints = sc::arr(&r, "themes").iter().filter(|t| sc::n(t, "negative") > 0.0).count();
        let analysed = sc::n(&r, "analysed");
        let summary = if analysed > 0.0 {
            format!(
                "Read {}: {} as a complaint{}.",
                plural(analysed, "piece of feedback", "pieces of feedback"),
                plural(sc::n(&r, "negative"), "reads", "read"),
                if complaints > 0 { format!(", across {}", plural(complaints as f64, "theme", "themes")) } else { String::new() }
            )
        } else {
            "There's no feedback to read yet. Import a CSV in Customer insights, or connect Livoform.".into()
        };
        Ok(ActionResult::new(r, summary))
    })
}

// ---------------------------------------------------------------- the complaints report

struct Fix {
    test: &'static str,
    fix: &'static str,
    playbook: Option<&'static str>,
}

/// What to do about a theme, by its words. Each points at a playbook when one fits.
const FIXES: [Fix; 7] = [
    Fix { test: r"\b(price|prices|pricing|expensive|cost|costs|charge|charged|fee|fees|quote|bill|overpriced)\b", fix: "Say what things cost before people ask: a starting price on your site, and no surprises on the bill.", playbook: Some("show-a-starting-price") },
    Fix { test: r"\b(wait|waiting|slow|late|delay|delayed|hours|days|response|respond|reply|replied|call back|callback|answer|ignored)\b", fix: "Answer every enquiry within a day, and follow up the ones that didn't book.", playbook: Some("follow-up-unbooked-enquiries") },
    Fix { test: r"\b(book|booking|appointment|appointments|cancel|cancelled|reschedule|slot|slots)\b", fix: "Make booking and changing a visit easy, and send reminders so fewer slip.", playbook: Some("remind-clients-to-rebook") },
    Fix { test: r"\b(website|site|online|link|page|form|phone number|email address|contact)\b", fix: "Check every page's links, phone number and contact form on a phone.", playbook: Some("fix-broken-links-and-contact-details") },
    Fix { test: r"\b(delivery|deliver|delivered|shipping|arrived|arrive|parcel|package|order|orders)\b", fix: "Tell customers when to expect their order, and check where deliveries go wrong.", playbook: None },
    Fix { test: r"\b(rude|staff|attitude|unfriendly|unhelpful|manner|manager|service)\b", fix: "Agree how the team greets and answers customers, and write it down so new staff follow it.", playbook: None },
    Fix { test: r"\b(quality|broke|broken|faulty|wrong|mistake|damaged|dirty|cold)\b", fix: "Find the step where it goes wrong and add a check before it reaches the customer.", playbook: None },
];

/// The playbooks the fixes point at (PLAYBOOKS' title, and the path of its module, MODULE_PATH).
fn playbook_of(key: &str) -> Option<(&'static str, &'static str)> {
    Some(match key {
        "show-a-starting-price" => ("Add a clear price or starting price", "pages"),
        "follow-up-unbooked-enquiries" => ("Follow up every enquiry that did not book", "journeys"),
        "remind-clients-to-rebook" => ("Remind regular clients when it is time to book again", "journeys"),
        "fix-broken-links-and-contact-details" => ("Repair broken links and missing contact details", "plan"),
        "reply-to-every-review" => ("Reply to every review, good or bad", "insights"),
        _ => return None,
    })
}

fn matches(src: &str, text: &str) -> bool {
    let re = crate::tasks::outreach::js::regex(src, "i");
    crate::tasks::outreach::js::test(&re, text)
}

/// fixFor(): the suggested fix for a theme, and the playbook (key, title, href) when one fits.
pub fn fix_for(label: &str, quotes: &[String]) -> (String, Option<(String, String, String)>) {
    let text = format!("{label} {}", quotes.join(" "));
    let f = FIXES.iter().find(|x| matches(x.test, label)).or_else(|| FIXES.iter().find(|x| matches(x.test, &text)));
    let pb = f.and_then(|f| f.playbook).and_then(|k| playbook_of(k).map(|(t, m)| (k.to_string(), t.to_string(), m.to_string())));
    (f.map(|f| f.fix).unwrap_or("Read the full comments, find the cause they share, and fix that one thing first.").to_string(), pb)
}

fn report_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "analyse")), ("top", count(o.get("top"), 1.0, INSIGHTS_THEMES, 3.0))]))
}

fn report_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, format!("Write a short report on the top {}, with a fix for each", plural(sc::n(p, "top"), "complaint", "complaints")))
}

fn report_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let r = ctx.output_of(sc::s(&p, "from"))?;
        let mut top: Vec<Value> = sc::arr(&r, "themes").iter().filter(|t| sc::n(t, "negative") > 0.0).cloned().collect();
        top.sort_by(|a, b| {
            let d = sc::n(b, "negative") - sc::n(a, "negative");
            let d = if d != 0.0 { d } else { sc::n(b, "count") - sc::n(a, "count") };
            d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
        });
        top.truncate(sc::n(&p, "top") as usize);
        let analysed = sc::n(&r, "analysed");
        if top.is_empty() {
            let summary = if analysed > 0.0 { "No complaint comes up more than once, so there's no theme to fix first. Check again when more feedback is in." } else { "No feedback to report on yet." };
            return Ok(ActionResult::new(json!({ "themes": 0 }), summary));
        }
        let mut items: Vec<Value> = top
            .iter()
            .map(|t| {
                let quotes: Vec<String> = sc::arr(t, "quotes").iter().take(2).map(|q| sc::s(q, "text").to_string()).collect();
                let (fix, playbook) = fix_for(sc::s(t, "label"), &quotes);
                let mut item = json!({
                    "what": format!("“{}”: {} ({}% of feedback mentions it)", sc::s(t, "label"), plural(sc::n(t, "negative"), "complaint", "complaints"), js_round(sc::n(t, "share") * 100.0)),
                    "where": if quotes.is_empty() { "No short quote to show.".to_string() } else { quotes.iter().map(|q| format!("“{q}”")).collect::<Vec<_>>().join(" ") },
                    "why": match &playbook { Some((_, title, _)) => format!("{fix} Playbook: {title}."), None => fix.clone() },
                });
                if let Some((_, _, href)) = &playbook {
                    item["href"] = json!(href);
                }
                item
            })
            .collect();
        if let Some((title, _)) = playbook_of("reply-to-every-review") {
            items.push(json!({ "what": "Answer the people who complained", "where": "Customer insights", "why": format!("A calm public reply shows future customers you put things right. Playbook: {title}."), "href": "insights" }));
        }
        let brief = json!({
            "kind": "report",
            "title": format!("Your top {}", plural(top.len() as f64, "complaint", "complaints")),
            "summary": format!("From {}, {} in all. Fix the first one before changing anything else.", plural(analysed, "piece of feedback", "pieces of feedback"), plural(sc::n(&r, "negative"), "complaint", "complaints")),
            "items": items,
        });
        ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), sc::s(&brief, "title"))).await?;
        let summary = format!("The most common complaint is “{}” ({}). The report below has a fix for each.", sc::s(&top[0], "label"), plural(sc::n(&top[0], "negative"), "complaint", "complaints"));
        Ok(ActionResult::new(json!({ "themes": top.len() }), summary).briefs(vec![brief]))
    })
}

// ---------------------------------------------------------------- customer stories

pub const NAMINGS: [&str; 3] = ["first_name", "initials", "anonymous"];

fn is_name_word(w: &str) -> bool {
    let mut cs = w.chars();
    cs.next().is_some_and(|c| c.is_alphabetic()) && cs.all(|c| c.is_alphabetic() || c == '\'' || c == '-')
}

/// nameFor(): their first name, their initials, or "A happy customer".
pub fn name_for(author: Option<&str>, naming: &str) -> String {
    let cleaned = clean_str(author.unwrap_or_default(), 120);
    let parts: Vec<&str> = cleaned.split(sc::is_js_space).filter(|w| is_name_word(w)).collect();
    if parts.is_empty() || naming == "anonymous" {
        return "A happy customer".into();
    }
    if naming == "initials" {
        return parts.iter().take(2).map(|w| format!("{}.", String::from_utf16_lossy(&w.encode_utf16().take(1).collect::<Vec<_>>()).to_uppercase())).collect::<Vec<_>>().join(" ");
    }
    super::content::upper_first(parts[0])
}

fn stories_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("ids", ids(o.get("ids"), CONTENT_STORIES)),
            ("naming", one_of(o.get("naming"), &NAMINGS, "first_name")),
            ("permission", one_of(o.get("permission"), &["yes", "no"], "no")),
            ("weekday", one_of(o.get("weekday"), &WEEKDAYS, "thu")),
            ("hour", count(o.get("hour"), 6.0, 21.0, 11.0)),
        ])
    })
}

fn stories_estimate(p: &Value) -> Estimate {
    let n = sc::arr(p, "ids").len();
    let text = if n > 0 { format!("Plan {}, {}s at {}:00", plural(n as f64, "story post", "story posts"), weekday_label(sc::s(p, "weekday")), super::content::hh(sc::n(p, "hour"))) } else { "No stories picked".into() };
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, text)
}

fn stories_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        if sc::s(&p, "permission") != "yes" {
            return Err("Confirm you have permission to quote these customers first.".into());
        }
        let wanted = sc::strings(p.get("ids"));
        if wanted.is_empty() {
            return Ok(ActionResult::new(json!({ "items": [], "timeZone": null, "stories": [] }), "No stories picked."));
        }
        let rows = ctx.call("insights.feedback", vec![json!({ "kind": "all", "limit": wanted.len(), "ids": wanted })]).await?;
        let rows = rows.as_array().cloned().unwrap_or_default();
        // new Map(rows.map(...)): the last row of an id wins.
        let picked: Vec<Value> = wanted.iter().filter_map(|id| rows.iter().rev().find(|r| sc::s(r, "id") == id)).filter(|r| !sc::trim(sc::s(r, "text")).is_empty()).cloned().collect();
        let tz = ctx.call("content.timeZone", vec![]).await?;
        let now = ctx.now_ms;
        let taken = sc::strings(Some(&ctx.call("content.taken", vec![json!(iso(now)), json!(iso(now + 120.0 * DAY_MS))]).await?));
        let slots = post_slots(&SlotOpts { count: picked.len(), weeks: picked.len(), weekday: sc::s(&p, "weekday"), hour: sc::n(&p, "hour") as i64, from: now, now, tz: tz.as_str(), taken: &taken });
        let stories: Vec<Value> = picked
            .iter()
            .map(|r| json!({ "feedbackId": r["id"], "text": sc::trim(sc::s(r, "text")), "name": name_for(sc::opt(r, "author"), sc::s(&p, "naming")), "rating": r.get("rating").cloned().unwrap_or(Value::Null) }))
            .collect();
        let items: Vec<Value> = stories
            .iter()
            .enumerate()
            .map(|(i, s)| {
                json!({
                    "at": slots.get(i).cloned().map(Value::String).unwrap_or(Value::Null),
                    "kind": "social",
                    "topic": "A customer's story about working with us",
                    "quote": { "feedbackId": s["feedbackId"], "text": s["text"], "author": null, "rating": s["rating"], "name": s["name"] },
                })
            })
            .collect();
        let missing = wanted.len() - picked.len();
        let summary = format!(
            "Planned {}, one a week from {}.{}",
            plural(items.len() as f64, "story post", "story posts"),
            items.first().and_then(|i| i["at"].as_str()).map(|at| slot_label(at, tz.as_str())).unwrap_or_else(|| "next week".into()),
            if missing > 0 { format!(" {} no longer in Customer insights and {} left out.", plural(missing as f64, "story is", "stories are"), if missing == 1 { "was" } else { "were" }) } else { String::new() }
        );
        Ok(ActionResult::new(json!({ "items": items, "timeZone": tz, "stories": stories }), summary))
    })
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn testimonials_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "stories"))]))
}

fn testimonials_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, "Make a testimonial snippet of each story for your website")
}

fn testimonials_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let out = ctx.output_of(sc::s(&p, "from"))?;
        let stories = sc::arr(&out, "stories");
        if stories.is_empty() {
            return Ok(ActionResult::new(json!({ "snippets": 0 }), "No stories for testimonials."));
        }
        let items: Vec<Value> = stories
            .iter()
            .map(|s| {
                json!({
                    "what": format!("Testimonial from {}", sc::s(s, "name")),
                    "where": "Next to the booking button or price: a climbOS landing page (Testimonial block) or your own site",
                    "why": format!("“{}”", sc::s(s, "text")),
                    "snippet": format!("<blockquote class=\"testimonial\">\n  <p>“{}”</p>\n  <footer>{}</footer>\n</blockquote>", escape_html(sc::s(s, "text")), escape_html(sc::s(s, "name"))),
                    "language": "html",
                    "href": "pages",
                })
            })
            .collect();
        let brief = json!({
            "kind": "copy",
            "title": "Testimonials for your website",
            "summary": "Each one is the customer's own words, named the way you chose. Put them next to your booking button or price.",
            "items": items,
        });
        ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), "Testimonials for your website")).await?;
        Ok(ActionResult::new(json!({ "snippets": stories.len() }), format!("Made {} to copy onto your site.", plural(stories.len() as f64, "testimonial snippet", "testimonial snippets"))).briefs(vec![brief]))
    })
}

// ---------------------------------------------------------------- review replies

pub const NO_REVIEW_API: &str = "climbOS can't post replies on Google, Yelp or other review sites: none of them has a connection in climbOS, so nothing here is posted.";

const MONTH_SHORT: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];

/// reviewWhen(): "5 Mar 2026" (UTC), or "" for a date that isn't one.
fn review_when(iso_s: &str) -> String {
    use chrono::Datelike;
    match parse_ms(iso_s).and_then(|ms| chrono::DateTime::from_timestamp_millis(ms as i64)) {
        Some(d) => format!("{} {} {}", d.day(), MONTH_SHORT[d.month0() as usize], d.year()),
        None => String::new(),
    }
}

fn replies_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("ids", ids(o.get("ids"), INSIGHTS_REPLIES as usize)),
            ("days", count(o.get("days"), 1.0, 365.0, 90.0)),
            ("max", count(o.get("max"), 1.0, INSIGHTS_REPLIES, 10.0)),
            ("signoff", line(o.get("signoff"), 80, "")),
        ])
    })
}

fn replies_estimate(p: &Value) -> Estimate {
    let ids = sc::arr(p, "ids").len() as f64;
    let max = sc::n(p, "max");
    let n = if ids > 0.0 { ids.min(max) } else { max };
    Estimate::new(n * limits::DRAFT_CREDITS, n * limits::DRAFT_CREDITS, (n / limits::SECONDS_DRAFT_PARALLEL).ceil() * limits::SECONDS_DRAFT_EACH, format!("Write {} to copy and post yourself (climbOS can't post to review sites)", plural(n, "reply", "replies"))).counts(json!({ "replies": num(n) }))
}

fn replies_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let max = sc::n(&p, "max") as usize;
        let mut q = json!({ "kind": "reviews", "limit": p["max"], "days": p["days"] });
        if !sc::arr(&p, "ids").is_empty() {
            q["ids"] = p["ids"].clone();
        }
        let mut reviews: Vec<Value> = ctx.call("insights.feedback", vec![q]).await?.as_array().cloned().unwrap_or_default();
        reviews.truncate(max);
        if reviews.is_empty() {
            return Ok(ActionResult::new(json!({ "replies": 0, "ai": 0, "templates": 0 }), format!("No reviews from the last {} days in Customer insights. Import them as a CSV first.", sc::n(&p, "days"))));
        }
        let sender = ctx.call("sender", vec![]).await?;
        let signoff = sc::s(&p, "signoff").to_string();
        let state = Mutex::new(WriteState::default());
        let done = Mutex::new(0usize);
        let total = reviews.len();
        let replies = map_limit(reviews, limits::SECONDS_DRAFT_PARALLEL as usize, |r, _| {
            let (ctx, sender, state, done, signoff) = (&ctx, &sender, &state, &done, &signoff);
            async move {
                let rating = r.get("rating").cloned().unwrap_or(Value::Null);
                let stars = rating.as_f64().filter(|x| *x != 0.0);
                let input = json!({
                    "kind": "review_reply",
                    "sender": sender,
                    "topic": format!("A {}review", stars.map(|s| format!("{}-star ", num(s))).unwrap_or_default()),
                    "quote": { "text": sc::slice(sc::s(&r, "text"), 1500), "author": r.get("author").cloned().unwrap_or(Value::Null), "rating": rating },
                    "link": null,
                    "maxLength": 600,
                });
                let c = write_one(ctx, input, state).await?;
                let d = {
                    let mut g = done.lock().unwrap();
                    *g += 1;
                    *g
                };
                ctx.progress(&format!("{d} of {total} written"), Some(d as f64 / total as f64 * 95.0));
                let body = if signoff.is_empty() { sc::trim(sc::s(&c, "body")).to_string() } else { format!("{}\n\n{signoff}", sc::trim(sc::s(&c, "body"))) };
                tick().await;
                Ok((r, body))
            }
        })
        .await?;
        let items: Vec<Value> = replies
            .iter()
            .map(|(r, body)| {
                let stars = r.get("rating").and_then(Value::as_f64).filter(|x| *x != 0.0);
                let when = review_when(sc::s(r, "createdAt"));
                let author = clean_text(r.get("author"), 60);
                let text = sc::s(r, "text");
                json!({
                    "what": format!(
                        "Reply to {}{}{}",
                        if author.is_empty() { "a customer".to_string() } else { author },
                        stars.map(|s| format!(" ({} {})", num(s), if s == 1.0 { "star" } else { "stars" })).unwrap_or_default(),
                        if when.is_empty() { String::new() } else { format!(", {when}") }
                    ),
                    "where": "Where the review was posted (Google, Yelp, Facebook…)",
                    "why": format!("They wrote: “{}{}”", clean_str(text, 280), if len16(text) > 280 { "…" } else { "" }),
                    "snippet": body,
                })
            })
            .collect();
        let brief = json!({
            "kind": "copy",
            "title": format!("Replies to {}", plural(replies.len() as f64, "review", "reviews")),
            "summary": format!("{NO_REVIEW_API} Copy each reply onto the review, or email this list to whoever manages your profiles."),
            "items": items,
        });
        ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), sc::s(&brief, "title"))).await?;
        let (ai, no_credits) = {
            let s = state.lock().unwrap();
            (s.ai, s.no_credits)
        };
        let templates = replies.len() - ai;
        let summary = format!(
            "Wrote {} to copy. Nothing was posted: climbOS has no way to post to review sites.{}",
            plural(replies.len() as f64, "reply", "replies"),
            if templates > 0 { format!(" {templates} {} written from a template{}.", if templates == 1 { "was" } else { "were" }, if no_credits { " (the reserved credits ran out)" } else { "" }) } else { String::new() }
        );
        Ok(ActionResult::new(json!({ "replies": replies.len(), "ai": ai, "templates": templates }), summary).briefs(vec![brief]))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "insights.analyse", parse: analyse_parse, estimate: analyse_estimate, run: analyse_run },
    ActionDef { key: "insights.complaints_report", parse: report_parse, estimate: report_estimate, run: report_run },
    ActionDef { key: "insights.stories", parse: stories_parse, estimate: stories_estimate, run: stories_run },
    ActionDef { key: "insights.testimonials", parse: testimonials_parse, estimate: testimonials_estimate, run: testimonials_run },
    ActionDef { key: "insights.reply_drafts", parse: replies_parse, estimate: replies_estimate, run: replies_run },
];
