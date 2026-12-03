//! packages/runs/src/actions/experiments.ts: a second version of a landing page with a stronger offer, the experiment
//! that compares the two, and the approvals to publish the new page and start the test.
//!
//! What climbOS can't do yet, said plainly in every summary: climbOS landing pages don't split visitors between two
//! pages by themselves. The owner sends half their visitors to each address and records results in Experiments. On
//! the owner's own website, the second version is a fix brief for their web person. Nothing goes live without an
//! approval.

use std::sync::Mutex;

use serde_json::{json, Map, Value};
use unicode_normalization::UnicodeNormalization;

use super::content::{write_one, WriteState};
use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, clean_str, clean_text, is_uuid, limits, line, locale_num, num, obj, one_of, parse_object, plural, url};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

// ---------------------------------------------------------------- Puck documents

/// asDoc(): a copy of the document with `root.props` and the blocks that have a type.
fn as_doc(data: &Value) -> Map<String, Value> {
    let mut d: Map<String, Value> = match data {
        Value::Object(o) => o.clone(),
        Value::Array(a) => a.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).collect(),
        _ => Map::new(),
    };
    let props = match d.get("root") {
        Some(Value::Object(r)) => match r.get("props") {
            Some(Value::Object(p)) => Value::Object(p.clone()),
            _ => json!({}),
        },
        _ => json!({}),
    };
    d.insert("root".into(), json!({ "props": props }));
    let content: Vec<Value> = match d.get("content") {
        Some(Value::Array(a)) => a.iter().filter(|b| b.is_object() && b.get("type").is_some_and(Value::is_string)).cloned().collect(),
        _ => vec![],
    };
    d.insert("content".into(), json!(content));
    d
}

fn str_of(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).map(|s| sc::trim(s).to_string()).unwrap_or_default()
}

fn prop(b: &Value, k: &str) -> String {
    str_of(b.get("props").and_then(|p| p.get(k)))
}

/// currentOffer(): the first Hero's subheadline and button, or null.
pub fn current_offer(data: &Value) -> Value {
    let doc = as_doc(data);
    let Some(hero) = doc["content"].as_array().and_then(|c| c.iter().find(|b| b["type"] == "Hero")) else { return Value::Null };
    let parts: Vec<String> = [prop(hero, "subheadline"), prop(hero, "primaryLabel")].into_iter().filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        Value::Null
    } else {
        json!(clean_str(&parts.join(" · "), 300))
    }
}

/// withOffer(): the page with only the first Hero's headline and subheadline changed (a Hero added when none).
pub fn with_offer(data: &Value, headline: &str, subheadline: &str) -> Value {
    let mut doc = as_doc(data);
    let content = doc.get_mut("content").and_then(Value::as_array_mut).unwrap();
    if let Some(i) = content.iter().position(|b| b["type"] == "Hero") {
        let hero = &mut content[i];
        let mut props = hero.get("props").and_then(Value::as_object).cloned().unwrap_or_default();
        props.insert("headline".into(), json!(headline));
        props.insert("subheadline".into(), json!(subheadline));
        hero["props"] = Value::Object(props);
    } else {
        let anchor = content.iter().find(|b| b["type"] == "LeadForm").map(|f| prop(f, "anchor")).unwrap_or_default();
        content.insert(
            0,
            json!({
                "type": "Hero",
                "props": { "id": "Hero-offer", "tone": "light", "eyebrow": "", "headline": headline, "subheadline": subheadline, "primaryLabel": if anchor.is_empty() { "" } else { "Get in touch" }, "primaryHref": if anchor.is_empty() { String::new() } else { format!("#{anchor}") }, "secondaryLabel": "", "secondaryHref": "", "imageUrl": "", "imageAlt": "", "align": "left" },
            }),
        );
    }
    Value::Object(doc)
}

const CONSENT: &str = "I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.";

/// pageFromProfile(): a Hero with the current offer and an enquiry form.
pub fn page_from_profile(sender: &Value, headline: &str, subheadline: &str) -> Value {
    json!({
        "root": { "props": { "title": sender["business"] } },
        "content": [
            { "type": "Hero", "props": { "id": "Hero-1", "tone": "light", "eyebrow": "", "headline": headline, "subheadline": subheadline, "primaryLabel": "Get in touch", "primaryHref": "#contact", "secondaryLabel": "", "secondaryHref": "", "imageUrl": "", "imageAlt": "", "align": "left" } },
            { "type": "LeadForm", "props": { "id": "LeadForm-1", "tone": "muted", "anchor": "contact", "heading": "Get in touch", "intro": "Tell us what you need and we'll get back to you.", "showName": true, "showPhone": true, "showMessage": true, "buttonLabel": "Send", "consentText": CONSENT, "successMessage": "Thanks, we've got your message and will reply soon." } },
        ],
    })
}

/// slugOf().
pub fn slug_of(s: &str) -> String {
    let folded: String = s.to_lowercase().nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    let mut out = String::new();
    let mut dash = false;
    for c in folded.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    let t: String = out.trim_matches('-').chars().take(50).collect();
    let t = t.trim_end_matches('-').to_string();
    if t.is_empty() {
        "offer".into()
    } else {
        t
    }
}

// ---------------------------------------------------------------- sample size

const Z_ALPHA: f64 = 1.959964;
const Z_BETA: f64 = 0.841621;

/// perVersion(): visitors per version to detect a relative lift `mde` on a rate `p1`, or None.
pub fn per_version(p1: f64, mde: f64) -> Option<f64> {
    let p2 = p1 * (1.0 + mde);
    if !(p1 > 0.0 && p1 < 1.0 && p2 < 1.0) {
        return None;
    }
    let pbar = (p1 + p2) / 2.0;
    Some(((Z_ALPHA * (2.0 * pbar * (1.0 - pbar)).sqrt() + Z_BETA * (p1 * (1.0 - p1) + p2 * (1.0 - p2)).sqrt()).powi(2) / (p2 - p1).powi(2)).ceil())
}

/// experimentPlan(): the plan from a page's last 30 days (views and responses), or the defaults without them.
pub fn experiment_plan(page: Option<&Value>) -> Map<String, Value> {
    let views = page.map(|p| sc::n(p, "views")).filter(|v| v.is_finite()).unwrap_or(0.0);
    let responses = page.map(|p| sc::n(p, "responses")).unwrap_or(0.0);
    let rate = (views >= 30.0 && responses > 0.0).then(|| responses / views);
    let n = rate.and_then(|r| per_version(r, 0.2));
    let daily = (views >= 30.0).then(|| sc::js_round(views / 30.0).max(1.0));
    let days = match (n, daily) {
        (Some(n), Some(d)) => Some(((n * 2.0) / d).ceil().max(7.0)),
        _ => None,
    };
    let opt = |v: Option<f64>| v.map(num).unwrap_or(Value::Null);
    let rule = match n {
        Some(n) => format!(
            "Run until each version has {} visitors{} and at least 7 days. Keep the stronger offer only if its 95% interval is entirely above the current page; otherwise keep the current page.",
            locale_num(n),
            days.map(|d| format!(" (about {d} days)")).unwrap_or_default()
        ),
        None => "Run for at least 14 days and until each version has a few hundred visitors. Keep the stronger offer only if climbOS's interval rules out no change; otherwise keep the current page.".into(),
    };
    obj(vec![
        ("baselineValue", opt(rate.map(|r| sc::js_round(r * 10_000.0) / 100.0))),
        ("mde", if n.is_some() { json!(0.2) } else { Value::Null }),
        ("dailyUnits", opt(daily)),
        ("plannedUnitsPerVariation", opt(n)),
        ("plannedDays", opt(days)),
        ("decisionRule", json!(rule)),
    ])
}

// ---------------------------------------------------------------- the pages

/// offerCopy(): the sender, the headline and subheadline, and whether AI wrote them.
async fn offer_copy(ctx: &ActionCtx, offer: &str) -> Result<(Value, String, String, bool), StepError> {
    let sender = ctx.call("sender", vec![]).await?;
    let state = Mutex::new(WriteState::default());
    let c = write_one(ctx, json!({ "kind": "offer_headline", "sender": sender, "topic": offer, "link": null, "maxLength": 200 }), &state).await?;
    let headline = Some(clean_text(c.get("title"), 100)).filter(|s| !s.is_empty()).unwrap_or_else(|| clean_str(offer, 100));
    let sub = Some(clean_text(c.get("body"), 200)).filter(|s| !s.is_empty()).unwrap_or_else(|| clean_str(offer, 200));
    let ai = state.lock().unwrap().ai > 0;
    Ok((sender, headline, sub, ai))
}

fn page_id(v: Option<&Value>) -> Value {
    match v {
        Some(x) if is_uuid(x) => json!(x.as_str().unwrap_or_default().to_lowercase()),
        _ => Value::Null,
    }
}

fn offer_pages_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("pageId", page_id(o.get("pageId"))), ("offer", line(o.get("offer"), 200, "")), ("current", line(o.get("current"), 300, ""))]))
}

fn offer_or(p: &Value) -> String {
    let o = sc::s(p, "offer");
    if o.is_empty() { "the new offer".into() } else { o.into() }
}

fn offer_pages_estimate(p: &Value) -> Estimate {
    let text = if p["pageId"].is_string() {
        format!("Copy your page and lead with “{}”, changing nothing else (a draft)", offer_or(p))
    } else {
        format!("Make a landing page from your profile, plus a second version that leads with “{}” (drafts)", offer_or(p))
    };
    Estimate::new(limits::DRAFT_CREDITS, limits::DRAFT_CREDITS, limits::SECONDS_DRAFT_EACH + limits::SECONDS_WRITE * 2.0, text)
}

fn offer_pages_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let offer = sc::s(&p, "offer").to_string();
        if offer.is_empty() {
            return Err("Write the offer to test first.".into());
        }
        let prefix = ctx.call("experiments.pagePrefix", vec![]).await?.as_str().unwrap_or_default().to_string();
        let (sender, headline, subheadline, ai) = offer_copy(&ctx, &offer).await?;
        let mut theme = json!("#2f3c29");
        let (mut seo_title, mut seo_description) = (Value::Null, Value::Null);
        let (control, base) = if let Some(id) = sc::opt(&p, "pageId") {
            let page = ctx.call("experiments.page", vec![json!(id)]).await?;
            if !page.is_object() {
                return Err("That landing page isn't there any more. Plan this again.".into());
            }
            theme = page.get("themeColor").cloned().unwrap_or(Value::Null);
            seo_title = page.get("seoTitle").cloned().unwrap_or(Value::Null);
            seo_description = page.get("seoDescription").cloned().unwrap_or(Value::Null);
            (json!({ "id": page["id"], "slug": page["slug"], "title": page["title"], "created": false }), page.get("data").cloned().unwrap_or(Value::Null))
        } else {
            let business = sc::s(&sender, "business");
            let offerings = sc::opt(&sender, "offerings").filter(|s| !s.is_empty());
            let customers = sc::opt(&sender, "customers").filter(|s| !s.is_empty());
            let now_headline = clean_str(&format!("{business}{}", offerings.map(|o| format!(": {o}")).unwrap_or_default()), 100);
            let current = sc::s(&p, "current");
            let now_sub = clean_str(
                &if !current.is_empty() {
                    current.to_string()
                } else {
                    match customers {
                        Some(c) => format!("For {c}. Get in touch and we'll reply within a working day."),
                        None => "Get in touch and we'll reply within a working day.".into(),
                    }
                },
                200,
            );
            let base = page_from_profile(&sender, &now_headline, &now_sub);
            let title = Some(clean_str(business, 100)).filter(|s| !s.is_empty()).unwrap_or_else(|| "Our offer".into());
            let seo = Some(clean_str(business, 70)).filter(|s| !s.is_empty());
            let made = ctx.call("experiments.createPage", vec![json!({ "slug": slug_of(business), "title": title, "data": base, "themeColor": theme, "seoTitle": seo, "seoDescription": null })]).await?;
            let id = sc::s(&made, "id").to_string();
            ctx.record(NewItem::new("landing_page", id.clone(), sc::slice(&format!("Landing page: {business}"), 200)).link(format!("pages/{id}/edit"))).await?;
            (json!({ "id": id, "slug": made["slug"], "title": title, "created": true }), base)
        };
        let title = format!("{} (offer test)", sc::slice(sc::s(&control, "title"), 100));
        let variant = ctx
            .call(
                "experiments.createPage",
                vec![json!({ "slug": format!("{}-offer", sc::slice(sc::s(&control, "slug"), 50)), "title": title, "data": with_offer(&base, &headline, &subheadline), "themeColor": theme, "seoTitle": seo_title, "seoDescription": seo_description })],
            )
            .await?;
        let vid = sc::s(&variant, "id").to_string();
        ctx.record(NewItem::new("landing_page", vid.clone(), sc::slice(&format!("Landing page: {title}"), 200)).link(format!("pages/{vid}/edit"))).await?;
        let summary = format!(
            "Made {}a second version at {prefix}/{} that leads with “{headline}”{}. Both are drafts.",
            if control["created"] == true { "a page from your profile and " } else { "" },
            sc::s(&variant, "slug"),
            if ai { "" } else { " (written from your offer, no AI)" }
        );
        Ok(ActionResult::new(json!({ "control": control, "variant": { "id": vid, "slug": variant["slug"], "title": title }, "headline": headline, "subheadline": subheadline, "website": null, "prefix": prefix }), summary))
    })
}

fn own_site_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("offer", line(o.get("offer"), 200, "")), ("current", line(o.get("current"), 300, "")), ("website", url(o.get("website")))]))
}

fn own_site_estimate(p: &Value) -> Estimate {
    Estimate::new(limits::DRAFT_CREDITS, limits::DRAFT_CREDITS, limits::SECONDS_DRAFT_EACH, format!("Write a brief for your web person: a second version of your page that leads with “{}”", offer_or(p)))
}

fn own_site_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let offer = sc::s(&p, "offer").to_string();
        if offer.is_empty() {
            return Err("Write the offer to test first.".into());
        }
        let (_, headline, subheadline, _) = offer_copy(&ctx, &offer).await?;
        let site = sc::opt(&p, "website").unwrap_or("your website").to_string();
        let brief = json!({
            "kind": "fix",
            "title": "A second version of your page with the new offer",
            "summary": "climbOS can't edit your own website or split its visitors, so your web person makes the second version and you record results in Experiments.",
            "items": [
                { "what": "Copy the page most visitors land on to a new address", "where": format!("{site}, for example /offer"), "why": "The test compares the two pages, so the original stays exactly as it is." },
                { "what": "On the copy, change only the main headline and the line under it", "where": "The top of the new page", "why": "Changing only the offer shows what made the difference.", "snippet": format!("{headline}\n{subheadline}") },
                { "what": "Send half your visitors to each page", "where": "Alternate the links in your ads, emails or posts week by week, or use your site's own A/B tool", "why": "Both versions need a fair share of similar visitors." },
                { "what": "Count visitors and enquiries for each page every week", "where": "Experiments in climbOS: Record results", "why": "climbOS works out which offer wins once both have enough visitors." },
            ],
        });
        ctx.record(NewItem::new("fix_brief", ctx.run.id.clone(), "A second version of your page with the new offer")).await?;
        Ok(ActionResult::new(json!({ "control": null, "variant": null, "headline": headline, "subheadline": subheadline, "website": p["website"], "prefix": "" }), "Wrote the brief for the second version of your page.").briefs(vec![brief]))
    })
}

// ---------------------------------------------------------------- the experiment and its approvals

fn create_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(o.get("from"), 40, "pages")),
            ("offer", line(o.get("offer"), 200, "")),
            ("current", line(o.get("current"), 300, "")),
            ("mode", one_of(o.get("mode"), &["climbos", "own_site"], "climbos")),
        ])
    })
}

fn create_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, "Set up the experiment: half your visitors on each version, decided by enquiries")
}

fn create_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let pages = ctx.output_of(sc::s(&p, "from"))?;
        let control = pages.get("control").filter(|c| c.is_object());
        let variant = pages.get("variant").filter(|c| c.is_object());
        let prefix = sc::s(&pages, "prefix");
        let stats = match control {
            Some(c) => ctx.call("experiments.pages", vec![]).await?.as_array().and_then(|a| a.iter().find(|x| x["id"] == c["id"]).cloned()),
            None => None,
        };
        let plan = experiment_plan(stats.as_ref());
        let control_name = control.map(|c| format!("Current page ({prefix}/{})", sc::s(c, "slug"))).unwrap_or_else(|| "Your current page".into());
        let variant_name = variant.map(|v| format!("Stronger offer ({prefix}/{})", sc::s(v, "slug"))).unwrap_or_else(|| "Page with the new offer".into());
        let (offer, current) = (sc::s(&p, "offer"), sc::s(&p, "current"));
        let name = clean_str(&format!("Offer test: {offer}"), 200);
        let mut input = obj(vec![
            ("name", json!(name)),
            ("hypothesis", json!(clean_str(&format!("Leading with “{offer}”{} will get more visitors to enquire, because the offer is the main reason people say yes or no.", if current.is_empty() { String::new() } else { format!(" instead of “{current}”") }), 2000))),
            ("metricName", json!("enquiries")),
            ("unitName", json!("visitors")),
            ("variations", json!([{ "key": "control", "name": sc::slice(&control_name, 120), "weight": 0.5 }, { "key": "offer", "name": sc::slice(&variant_name, 120), "weight": 0.5 }])),
        ]);
        input.extend(plan.clone());
        let id = sc::s(&ctx.call("experiments.createExperiment", vec![Value::Object(input)]).await?, "id").to_string();
        ctx.record(NewItem::new("experiment", id.clone(), name).link(format!("experiments/{id}"))).await?;
        let summary = match plan["plannedUnitsPerVariation"].as_f64() {
            Some(n) => format!("Set up the experiment: {} visitors per version{}.", locale_num(n), plan["plannedDays"].as_f64().map(|d| format!(", about {d} days at your current traffic")).unwrap_or_default()),
            None => format!(
                "Set up the experiment.{}",
                stats.as_ref().map(|s| format!(" The page had {} in 30 days, too few to plan a length, so run it at least 14 days.", plural(sc::n(s, "views"), "view", "views"))).unwrap_or_default()
            ),
        };
        Ok(ActionResult::new(json!({ "experimentId": id }), summary))
    })
}

fn start_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("pages", line(o.get("pages"), 40, "pages")), ("experiment", line(o.get("experiment"), 40, "experiment"))]))
}

fn start_estimate(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, "Send the new page and the experiment to Approvals: nothing goes live until you approve").approval(true)
}

fn start_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let pages = ctx.output_of(sc::s(&p, "pages"))?;
        let experiment = ctx.output_of(sc::s(&p, "experiment"))?;
        let experiment_id = experiment.get("experimentId").cloned().unwrap_or(Value::Null);
        let control = pages.get("control").filter(|c| c.is_object());
        let variant = pages.get("variant").filter(|c| c.is_object());
        let to_publish: Vec<&Value> = [control.filter(|c| c["created"] == true), variant].into_iter().flatten().collect();
        for page in &to_publish {
            ctx.call("experiments.requestPagePublish", vec![page["id"].clone()]).await?;
        }
        ctx.call("experiments.requestStart", vec![experiment_id.clone()]).await?;
        let prefix = sc::s(&pages, "prefix");
        let split = match variant {
            Some(v) => format!(
                "climbOS pages don't split visitors by themselves yet: once both are live, send half your visitors to {prefix}/{} and half to {prefix}/{} (alternate the links in your ads, emails or posts), and record results in Experiments.",
                control.map(|c| sc::s(c, "slug")).unwrap_or_default(),
                sc::s(v, "slug")
            ),
            None => "Record each version's visitors and enquiries in Experiments every week.".into(),
        };
        let summary = format!(
            "{} in Approvals. {split}",
            if to_publish.is_empty() { "The experiment waits".to_string() } else { format!("{} and the experiment wait", plural(to_publish.len() as f64, "page", "pages")) }
        );
        Ok(ActionResult::new(json!({ "pages": to_publish.len(), "experimentId": experiment_id }), summary))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "experiments.offer_pages", parse: offer_pages_parse, estimate: offer_pages_estimate, run: offer_pages_run },
    ActionDef { key: "experiments.own_site_brief", parse: own_site_parse, estimate: own_site_estimate, run: own_site_run },
    ActionDef { key: "experiments.create", parse: create_parse, estimate: create_estimate, run: create_run },
    ActionDef { key: "experiments.request_start", parse: start_parse, estimate: start_estimate, run: start_run },
];
