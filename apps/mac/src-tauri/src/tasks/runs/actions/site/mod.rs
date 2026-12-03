//! packages/runs/src/actions/site.ts: use or run a website audit, list broken links with replacements, check contact
//! details, fix climbOS landing pages, build LocalBusiness structured data, find the slowest page on phones, and write
//! page titles. climbOS can't edit the owner's own website, so every change there comes back as a fix brief; climbOS
//! landing pages are changed as drafts, and anything live waits for the owner's approval (request_page_publish).

pub mod contact;
pub mod issues;
pub mod jsonld;
pub mod landing;
pub mod links;
pub mod search;
pub mod speed;
pub mod titles;

use serde_json::{json, Map, Value};

use self::contact::{contact_issues, contact_snippet, site_contacts, tel, Official, SiteContacts};
use self::jsonld::{json_ld_script, local_business_json_ld, opening_hours, type_label, validate_local_business, LocalBusinessInput, BUSINESS_TYPES};
use self::landing::{landing_links, replace_links};
use self::links::{by_page, escape_html, link_changes, short_url, status_text, suggest_replacement};
use self::speed::{bytes, seconds, speed_brief};
use self::titles::{counted, template_titles, TITLE_MAX};
use crate::tasks::runs::schemas::{arr, b, count, flag, line, n, num, obj, opt, parse_object, phrases, plural, s, slice, strings, url};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

/// Credits per AI-written title and description (ai_feature_cost('playbook_titles')).
pub const TITLE_CREDITS: f64 = 1.0;
/// Rough seconds for one PageSpeed run.
const SPEED_SECONDS: f64 = 40.0;
const DAY: f64 = 86_400_000.0;

/// `Date.parse(iso)` in milliseconds (NaN when it doesn't parse).
pub fn parse_ms(iso: &str) -> f64 {
    chrono::DateTime::parse_from_rfc3339(iso).map(|d| d.timestamp_millis() as f64).unwrap_or(f64::NAN)
}

/// ageDays(): whole days since `iso` (at least 0).
pub fn age_days(iso: &str, now_ms: f64) -> f64 {
    ((now_ms - parse_ms(iso)) / DAY).floor().max(0.0)
}

/// dayText(): "28 Nov" (en-GB, UTC).
pub fn day_text(iso: &str) -> String {
    let ms = parse_ms(iso);
    if ms.is_nan() {
        return "Invalid Date".into();
    }
    let d = chrono::DateTime::from_timestamp_millis(ms as i64).unwrap_or_default();
    const M: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];
    use chrono::Datelike;
    format!("{} {}", d.day(), M[d.month0() as usize])
}

/// hostOf(): the host without "www.", or "your website".
pub fn host_of(u: Option<&str>) -> String {
    u.filter(|x| !x.is_empty()).and_then(|x| url::Url::parse(x).ok()).and_then(|x| x.host_str().map(|h| h.strip_prefix("www.").unwrap_or(h).to_string())).unwrap_or_else(|| "your website".into())
}

fn field<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    o.get(k)
}

// ---------------------------------------------------------------- site.audit

fn needs_details(a: &Value) -> bool {
    arr(a, "issues").iter().any(|i| s(i, "code") == "broken-internal-link" && arr(i, "links").is_empty())
}

fn audit_out(a: &Value, fresh: bool) -> Value {
    json!({ "auditId": a["id"], "finishedAt": a["finishedAt"], "url": a["url"], "fresh": fresh, "pages": arr(a, "pages").len() })
}

fn parse_audit(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("maxAgeDays", count(field(o, "maxAgeDays"), 0.0, 90.0, 7.0)), ("fresh", flag(field(o, "fresh"), false))]))
}

fn estimate_audit(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 120.0, format!("Run a fresh website audit of {} (about 2 minutes)", host_of(None)))
}

async fn audit_run(p: Value, ctx: ActionCtx) -> StepResult {
    let latest = ctx.call("site.latestAudit", vec![]).await?;
    if !latest.is_null() && !b(&p, "fresh") && age_days(s(&latest, "finishedAt"), ctx.now_ms) <= n(&p, "maxAgeDays") && !needs_details(&latest) {
        return Ok(ActionResult::new(audit_out(&latest, false), format!("Used your website audit from {} ({}).", day_text(s(&latest, "finishedAt")), plural(arr(&latest, "pages").len() as f64, "page", "pages"))));
    }
    ctx.progress("starting the audit", Some(2.0));
    let c2 = ctx.clone();
    let fresh = ctx
        .call_p(
            "site.runAudit",
            vec![],
            std::sync::Arc::new(move |v: Value| {
                let detail = v.get(0).and_then(Value::as_str).or_else(|| v.as_str()).unwrap_or_default().to_string();
                c2.progress(&detail, v.get(1).and_then(Value::as_f64));
            }),
        )
        .await?;
    Ok(ActionResult::new(audit_out(&fresh, true), format!("Audited {}: read {}.", host_of(opt(&fresh, "url")), plural(arr(&fresh, "pages").len() as f64, "page", "pages"))))
}

/// auditOf(): the newest audit (an earlier step must have one).
async fn audit_of(ctx: &ActionCtx, from: &str) -> Result<Value, StepError> {
    ctx.output_of(from)?;
    let a = ctx.call("site.latestAudit", vec![]).await?;
    if a.is_null() {
        return Err("The website audit isn't there any more. Run this again.".into());
    }
    Ok(a)
}

// ---------------------------------------------------------------- site.broken_links

fn parse_broken(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "audit")), ("playbook", line(field(o, "playbook"), 80, ""))]))
}

fn estimate_broken(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 2.0, "List every broken link with its page, its text and a working page to point it to")
}

/// stepIdOf(): an earlier run's step by the shape it holds.
fn step_id_of(outputs: &Value, prefer: &str) -> String {
    if outputs.get(prefer).is_some() {
        return prefer.into();
    }
    outputs.as_object().and_then(|o| o.iter().find(|(_, v)| v.get("broken").is_some_and(Value::is_array)).map(|(k, _)| k.clone())).unwrap_or_else(|| prefer.into())
}

async fn broken_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = audit_of(&ctx, s(&p, "from")).await?;
    let pages = arr(&a, "pages").to_vec();
    let links: Vec<Value> = arr(&a, "issues").iter().find(|i| s(i, "code") == "broken-internal-link").map(|i| arr(i, "links").to_vec()).unwrap_or_default();
    let broken: Vec<Value> = links
        .iter()
        .take(100)
        .map(|l| {
            let mut x = l.clone();
            x["suggestion"] = json!(suggest_replacement(s(l, "to"), opt(l, "text"), &pages));
            x
        })
        .collect();
    let last = if s(&p, "playbook").is_empty() { Value::Null } else { ctx.call("site.lastRun", vec![json!(s(&p, "playbook"))]).await? };
    let before = (!last.is_null()).then(|| last["outputs"][step_id_of(&last["outputs"], "broken")]["broken"].as_array().cloned()).flatten();
    let changes = before.map(|bf| link_changes(&bf, &broken));
    let mut froms: Vec<&str> = vec![];
    for x in &broken {
        if !froms.contains(&s(x, "from")) {
            froms.push(s(x, "from"));
        }
    }
    let page_count = froms.len();
    let found = if broken.is_empty() {
        "Found no broken links.".to_string()
    } else {
        format!(
            "Found {} on {}; {} with a suggested replacement.",
            plural(broken.len() as f64, "broken link", "broken links"),
            plural(page_count as f64, "page", "pages"),
            broken.iter().filter(|x| !x["suggestion"].is_null()).count()
        )
    };
    let since = changes.map(|(f, st, ad)| format!(" Since the last check: {f} fixed, {st} still broken, {ad} new.")).unwrap_or_default();
    let ch = changes.map(|(f, st, ad)| json!({ "fixed": f, "still": st, "added": ad })).unwrap_or(Value::Null);
    Ok(ActionResult::new(json!({ "broken": broken, "pages": page_count, "changes": ch }), found + &since))
}

// ---------------------------------------------------------------- site.contact_check

fn official_fields(o: &Map<String, Value>) -> Vec<(&'static str, Value)> {
    vec![("name", line(field(o, "name"), 120, "")), ("phone", line(field(o, "phone"), 40, "")), ("email", line(field(o, "email"), 120, "")), ("address", line(field(o, "address"), 300, ""))]
}

fn parse_contact(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(official_fields(o)))
}

fn estimate_contact(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Check every page shows your phone, email and address, and that they match your business profile")
}

/// phoneFor(): the owner's phone: given, or confirmed from what the site shows (the run pauses once to ask).
fn phone_for(ctx: &ActionCtx, given: &str, found: &SiteContacts) -> Result<Option<String>, StepError> {
    if !given.is_empty() {
        return Ok(Some(given.to_string()));
    }
    if found.phones.is_empty() {
        return Ok(None);
    }
    let mut options: Vec<Value> = found.phones.iter().take(5).map(|p| json!({ "value": p.value, "label": p.value, "detail": format!("On {}", plural(p.pages.len() as f64, "page", "pages")) })).collect();
    let first = options[0]["value"].clone();
    options.push(json!({ "value": "none", "label": "None of these" }));
    let answer = ctx.ask(json!({
        "key": "phone",
        "kind": "choice",
        "label": "Which is your main phone number?",
        "help": "Your site shows more than one number, or none is in your Business profile. climbOS checks every page against the one you pick.",
        "options": options,
        "required": true,
        "value": first,
    }))?;
    Ok(answer.as_str().filter(|a| *a != "none").map(|a| slice(a, 40)))
}

async fn contact_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = audit_of(&ctx, "audit").await?;
    let business = ctx.call("site.business", vec![]).await?;
    let found = site_contacts(arr(&a, "pages"));
    let official = Official {
        name: if s(&p, "name").is_empty() { s(&business, "name").to_string() } else { s(&p, "name").to_string() },
        phone: phone_for(&ctx, s(&p, "phone"), &found)?,
        email: Some(s(&p, "email").to_string()).filter(|x| !x.is_empty()),
        address: if s(&p, "address").is_empty() { opt(&business, "address").map(String::from) } else { Some(s(&p, "address").to_string()) },
    };
    let issues = contact_issues(&found, &official);
    let missing_phone = issues.iter().find(|i| s(i, "kind") == "missing_phone");
    let mismatches = issues.iter().filter(|i| ["other_phone", "other_email", "address_mismatch", "name_mismatch"].contains(&s(i, "kind"))).count();
    let summary = format!(
        "Checked {}: {}, {} match your business profile.",
        plural(found.checked.len() as f64, "page", "pages"),
        match missing_phone {
            Some(m) => format!("{} no phone number", plural(arr(m, "pages").len() as f64, "page shows", "pages show")),
            None => "every page shows a phone number".into(),
        },
        plural(mismatches as f64, "detail doesn't", "details don't")
    );
    Ok(ActionResult::new(
        json!({
            "official": official.to_json(),
            "issues": issues,
            "found": { "checked": found.checked, "contactPage": found.contact_page, "phones": found.phones.len(), "emails": found.emails.len(), "addresses": found.addresses.len() },
        }),
        summary,
    ))
}

// ---------------------------------------------------------------- site.fix_landing_links

fn parse_landing_fix(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "audit")), ("enabled", flag(field(o, "enabled"), true))]))
}

fn estimate_landing_fix(p: &Value) -> Estimate {
    if b(p, "enabled") {
        Estimate::new(0.0, 0.0, 10.0, "Check the links on your climbOS landing pages and fix broken ones as drafts; live pages wait for your approval").approval(true)
    } else {
        Estimate::new(0.0, 0.0, 0.0, "Leave your climbOS landing pages as they are")
    }
}

fn landing_none(summary: &str) -> StepResult {
    Ok(ActionResult::new(json!({ "pages": 0, "fixed": 0, "approvals": 0, "unresolved": [] }), summary))
}

async fn landing_fix_run(p: Value, ctx: ActionCtx) -> StepResult {
    if !b(&p, "enabled") {
        return landing_none("Left your climbOS landing pages as they are.");
    }
    let a = audit_of(&ctx, s(&p, "from")).await?;
    let pages = ctx.call("site.landingPages", vec![]).await?.as_array().cloned().unwrap_or_default();
    if pages.is_empty() {
        return landing_none("You have no climbOS landing pages to check.");
    }
    let crawled: Vec<(String, f64)> = arr(&a, "pages").iter().flat_map(|pg| [(s(pg, "url").to_string(), n(pg, "status")), (s(pg, "finalUrl").to_string(), n(pg, "status"))]).collect();
    let crawled_status = |u: &str| crawled.iter().rev().find(|(k, _)| k == u).map(|(_, st)| *st);
    let mut all: Vec<String> = vec![];
    for pg in &pages {
        for (_, l) in landing_links(&pg["data"]) {
            if !all.contains(&l) {
                all.push(l);
            }
        }
    }
    all.truncate(60);
    let unknown: Vec<String> = all.iter().filter(|u| crawled_status(u).is_none()).cloned().collect();
    ctx.progress(&format!("checking {}", plural(all.len() as f64, "link", "links")), Some(20.0));
    let checked = if unknown.is_empty() { json!({}) } else { ctx.call("site.checkLinks", vec![json!(unknown)]).await? };
    let status = |u: &str| crawled_status(u).or_else(|| checked.get(u).and_then(Value::as_f64)).unwrap_or(200.0);
    let (mut fixed, mut approvals) = (0usize, 0usize);
    let mut unresolved: Vec<Value> = vec![];
    let site_host = host_of(opt(&a, "url"));
    for pg in &pages {
        let mut broken: Vec<String> = vec![];
        for (_, u) in landing_links(&pg["data"]) {
            let st = status(&u);
            if (st == 0.0 || st >= 400.0) && !broken.contains(&u) {
                broken.push(u);
            }
        }
        if broken.is_empty() {
            continue;
        }
        let mut swap: Vec<(String, String)> = vec![];
        for u in &broken {
            let on_site = host_of(Some(u)) == site_host;
            let suggestion = if on_site { suggest_replacement(u, None, arr(&a, "pages")) } else { None };
            match suggestion {
                Some(sg) => swap.push((u.clone(), sg)),
                None => unresolved.push(json!({ "page": pg["publicUrl"], "title": pg["title"], "link": u, "status": num(status(u)) })),
            }
        }
        if swap.is_empty() {
            continue;
        }
        let (next, _) = replace_links(&pg["data"], &swap);
        ctx.call("site.updateLandingPage", vec![pg["id"].clone(), json!({ "data": next }), pg["updatedAt"].clone()]).await?;
        ctx.record(NewItem::new("page_edit", s(pg, "id"), format!("Fixed {} on “{}”", plural(swap.len() as f64, "link", "links"), s(pg, "title"))).link(format!("pages/{}/edit", s(pg, "id")))).await?;
        fixed += swap.len();
        if s(pg, "status") == "published" {
            ctx.call("site.requestPublish", vec![pg["id"].clone()]).await?;
            approvals += 1;
        }
    }
    let summary = if fixed > 0 {
        format!(
            "Fixed {} on your climbOS landing pages{}.{}",
            plural(fixed as f64, "broken link", "broken links"),
            if approvals > 0 { format!("; {} for your approval to publish", plural(approvals as f64, "live page waits", "live pages wait")) } else { " (drafts, not live yet)".into() },
            if unresolved.is_empty() { String::new() } else { format!(" {} you to pick a new address.", plural(unresolved.len() as f64, "link needs", "links need")) }
        )
    } else if !unresolved.is_empty() {
        format!("{} on your climbOS landing pages {} broken with no clear replacement; they're in the fix brief.", plural(unresolved.len() as f64, "link", "links"), if unresolved.len() == 1 { "is" } else { "are" })
    } else {
        format!("Checked {} on {}: none are broken.", plural(all.len() as f64, "link", "links"), plural(pages.len() as f64, "landing page", "landing pages"))
    };
    Ok(ActionResult::new(json!({ "pages": pages.len(), "fixed": fixed, "approvals": approvals, "unresolved": unresolved }), summary))
}

// ---------------------------------------------------------------- site.links_brief

/// One brief item, with the page it groups under.
fn brief_item(page: &str, what: String, where_: String, why: String, lang_snippet: Option<(&str, String)>) -> (String, Value) {
    let mut v = json!({ "what": what, "where": where_, "why": why });
    if let Some((l, sn)) = lang_snippet {
        v["language"] = json!(l);
        v["snippet"] = json!(sn);
    }
    (page.to_string(), v)
}

/// contactItems(): fix brief items for contact issues, each with its page.
pub fn contact_items(issues: &[Value], official: &Official, origin: &str) -> Vec<(String, Value)> {
    let mut out = vec![];
    let pages_text = |pages: &[String]| -> String {
        if pages.len() > 4 {
            format!("{} and {} more", pages[..4].iter().map(|u| short_url(u, Some(origin))).collect::<Vec<_>>().join(", "), pages.len() - 4)
        } else {
            pages.iter().map(|u| short_url(u, Some(origin))).collect::<Vec<_>>().join(", ")
        }
    };
    let phone = official.phone.as_deref().filter(|x| !x.is_empty());
    let null = |x: Option<&str>| x.map(String::from).unwrap_or_else(|| "null".into());
    for i in issues {
        let pages = strings(i.get("pages"));
        let first = pages.first().cloned().unwrap_or_default();
        let value = s(i, "value");
        match s(i, "kind") {
            "missing_phone" => {
                let all = b(i, "all");
                out.push(brief_item(
                    if all { "every page" } else { &first },
                    match phone {
                        Some(ph) => format!("Show your phone number ({ph}) in the header or footer"),
                        None => "Add your phone number to the header or footer".into(),
                    },
                    if all { "The header or footer of every page".into() } else { format!("{} ({} without it)", pages_text(&pages), plural(pages.len() as f64, "page", "pages")) },
                    "People ready to call look at the top or bottom of the page. A tap-to-call link works on phones.".into(),
                    phone.map(|ph| ("html", format!("<a href=\"tel:{}\">{}</a>", tel(ph), escape_html(ph)))),
                ));
            }
            "other_phone" => out.push(brief_item(&first, format!("Replace {value} with {}", null(official.phone.as_deref())), pages_text(&pages), "Different numbers on different pages confuse customers, and search engines trust consistent details more.".into(), None)),
            "other_email" => out.push(brief_item(&first, format!("Check {value}: should it be {}?", null(official.email.as_deref())), pages_text(&pages), "Every page should send people to the inbox you read.".into(), None)),
            "missing_email" => {
                let e = official.email.clone().unwrap_or_default();
                out.push(brief_item(&first, format!("Add your email ({})", null(official.email.as_deref())), short_url(&first, Some(origin)), "Some people would rather write than call.".into(), Some(("html", format!("<a href=\"mailto:{}\">{}</a>", escape_html(&e), escape_html(&e))))));
            }
            "missing_address" => out.push(brief_item(
                &first,
                "Mark up your address so search engines can read it".into(),
                format!("{} and the footer", short_url(&first, Some(origin))),
                "climbOS found no address in an <address> tag or structured data on any page. If it's there as plain text, wrapping it like this helps search engines match it to your listings.".into(),
                Some(("html", contact_snippet(official))),
            )),
            "address_mismatch" => out.push(brief_item(&first, format!("Change the address “{value}” to “{}”", null(official.address.as_deref())), pages_text(&pages), "The address should match your Business profile and your map listings exactly.".into(), None)),
            "name_mismatch" => out.push(brief_item(&first, format!("Use your business name “{}” instead of “{value}” in the page's structured data", official.name), pages_text(&pages), "Search engines match your name, address and phone across the web; small differences split them.".into(), None)),
            _ => {}
        }
    }
    out
}

fn parse_links_brief(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("links", line(field(o, "links"), 40, "broken")), ("contact", line(field(o, "contact"), 40, "contact")), ("landing", line(field(o, "landing"), 40, "landing"))]))
}

fn estimate_links_brief(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Write a fix brief for your web person, grouped by page, with the exact changes")
}

async fn links_brief_run(p: Value, ctx: ActionCtx) -> StepResult {
    let links = ctx.output_of(s(&p, "links"))?;
    let contact = ctx.output_of(s(&p, "contact"))?;
    let landing = ctx.outputs.get(s(&p, "landing")).cloned();
    let latest = ctx.call("site.latestAudit", vec![]).await?;
    let site = opt(&latest, "url").unwrap_or_default().to_string();
    let mut items: Vec<(String, Value)> = vec![];
    for (page, list) in by_page(arr(&links, "broken")) {
        for l in list {
            let text = opt(&l, "text").map(String::from).unwrap_or_else(|| short_url(s(&l, "to"), Some(&site)));
            let sugg = opt(&l, "suggestion");
            items.push(brief_item(
                &page,
                match sugg {
                    Some(sg) => format!("Point the link “{text}” to {}", short_url(sg, Some(&site))),
                    None => format!("Remove the link “{text}”, or point it to a page that exists"),
                },
                short_url(&page, Some(&site)),
                format!("It goes to {}, which {}.", short_url(s(&l, "to"), Some(&site)), status_text(n(&l, "status"))),
                sugg.map(|sg| ("html", format!("<a href=\"{}\">{}</a>", escape_html(&short_url(sg, Some(&site))), escape_html(opt(&l, "text").unwrap_or("Link text"))))),
            ));
        }
    }
    items.extend(contact_items(arr(&contact, "issues"), &Official::read(&contact["official"]), &site));
    for u in landing.as_ref().map(|l| arr(l, "unresolved").to_vec()).unwrap_or_default() {
        items.push(brief_item(s(&u, "page"), format!("Change the broken link {} on your landing page “{}”", s(&u, "link"), s(&u, "title")), format!("climbOS > Pages > {}", s(&u, "title")), format!("It {}, and climbOS found no page to point it to.", status_text(n(&u, "status"))), None));
    }
    if items.is_empty() {
        return Ok(ActionResult::new(json!({ "items": 0 }), "Nothing to fix: no broken links, and your contact details are consistent."));
    }
    // Pages in the order they first appear, site-wide items last (a stable sort).
    let mut order: Vec<String> = vec![];
    for (pg, _) in &items {
        if !order.contains(pg) {
            order.push(pg.clone());
        }
    }
    order.sort_by_key(|x| x == "every page");
    let grouped: Vec<Value> = order.iter().flat_map(|pg| items.iter().filter(move |(p2, _)| p2 == pg).map(|(_, v)| v.clone())).collect();
    let pages = order.len();
    let brief = json!({
        "title": "Fix broken links and contact details",
        "summary": format!("{} on {}, grouped by page. Each one stops a ready customer hitting a dead end or the wrong number.", plural(grouped.len() as f64, "change", "changes"), plural(pages as f64, "page", "pages")),
        "items": grouped.iter().take(30).cloned().collect::<Vec<_>>(),
    });
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, "Fix broken links and contact details")).await?;
    Ok(ActionResult::new(json!({ "items": grouped.len() }), format!("Wrote a fix brief with {} on {}.", plural(grouped.len() as f64, "change", "changes"), plural(pages as f64, "page", "pages"))).briefs(vec![brief]))
}

// ---------------------------------------------------------------- site.local_schema

fn parse_local(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = official_fields(o);
        f.extend([
            ("type", line(field(o, "type"), 40, "LocalBusiness")),
            ("street", line(field(o, "street"), 160, "")),
            ("locality", line(field(o, "locality"), 80, "")),
            ("region", line(field(o, "region"), 80, "")),
            ("postcode", line(field(o, "postcode"), 20, "")),
            ("country", line(field(o, "country"), 2, "")),
            ("website", url(field(o, "website"))),
            ("hours", line(field(o, "hours"), 200, "")),
            ("areas", phrases(field(o, "areas"), 5, 80)),
        ]);
        obj(f)
    })
}

fn estimate_local(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 2.0, "Write your LocalBusiness structured data, titles for your home and contact pages, a name-address-phone check and a Google Business Profile checklist")
}

fn path_is_root(u: &str) -> bool {
    url::Url::parse(u).map(|x| x.path() == "/").unwrap_or(false)
}

/// A TitleInput for a crawled page (or the site when there's none).
fn title_input(pg: Option<&Value>, topic: Option<&str>, site: &str, business: &Value) -> Value {
    let h1 = topic.map(String::from).or_else(|| pg.and_then(|p| arr(p, "h1").first().and_then(Value::as_str).map(String::from)));
    json!({
        "url": pg.map(|p| s(p, "url").to_string()).unwrap_or_else(|| site.to_string()),
        "current": { "title": pg.and_then(|p| opt(p, "title")), "description": pg.and_then(|p| opt(p, "metaDescription")), "h1": h1 },
        "queries": [],
        "business": business,
    })
}

async fn local_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = audit_of(&ctx, "audit").await?;
    let business = ctx.call("site.business", vec![]).await?;
    let pages = arr(&a, "pages");
    let found = site_contacts(pages);
    let name = if s(&p, "name").is_empty() { s(&business, "name").to_string() } else { s(&p, "name").to_string() };
    let phone = phone_for(&ctx, s(&p, "phone"), &found)?;
    let (hours, unread) = opening_hours(opt(&p, "hours"));
    let ty = if BUSINESS_TYPES.contains(&s(&p, "type")) { s(&p, "type").to_string() } else { "LocalBusiness".into() };
    let site = opt(&p, "website").or_else(|| opt(&business, "website")).unwrap_or(s(&a, "url")).to_string();
    let address = jsonld::AddressParts { street_address: s(&p, "street").into(), address_locality: s(&p, "locality").into(), address_region: s(&p, "region").into(), postal_code: s(&p, "postcode").into(), address_country: s(&p, "country").to_uppercase() };
    let areas = strings(p.get("areas"));
    let email = Some(s(&p, "email").to_string()).filter(|x| !x.is_empty());
    let data = local_business_json_ld(&LocalBusinessInput { type_: &ty, name: &name, url: Some(&site), phone: phone.as_deref(), email: email.as_deref(), address: &address, hours: &hours, area_served: &areas });
    let data_v = data.to_value();
    let problems = validate_local_business(&data_v);
    if !problems.is_empty() {
        return Err(format!("The structured data isn't complete: {}. Add the missing details and run this again.", problems.join("; ")).into());
    }
    let joined_address = [s(&p, "street"), s(&p, "locality"), s(&p, "region"), s(&p, "postcode")].iter().filter(|x| !x.is_empty()).cloned().collect::<Vec<_>>().join(", ");
    let official = Official { name: name.clone(), phone: phone.clone(), email: email.clone(), address: Some(joined_address.clone()) };
    let home = pages.iter().find(|pg| path_is_root(s(pg, "url"))).or_else(|| pages.first());
    let contact_page = found.contact_page.as_deref().and_then(|cu| pages.iter().find(|pg| s(pg, "url") == cu));
    let already: Vec<String> = home.map(|h| strings(h.get("contact").and_then(|c| c.get("schemaTypes"))).into_iter().filter(|t| t != "Organization").collect()).unwrap_or_default();
    let mut items: Vec<Value> = vec![json!({
        "what": if already.is_empty() { "Add this structured data to your home page".to_string() } else { format!("Replace the {} structured data with this", already.join(", ")) },
        "where": format!("The <head> of {}", home.map(|h| short_url(s(h, "url"), None)).unwrap_or_else(|| "your home page".into())),
        "why": "It tells search engines your business type, address, phone and hours in a form they read reliably, which helps you appear in local results and on maps.",
        "language": "html",
        "snippet": json_ld_script(&data),
    })];
    let mut biz = business.clone();
    biz["name"] = json!(name);
    if !s(&p, "locality").is_empty() {
        biz["locations"] = json!([s(&p, "locality")]);
    }
    let (home_title, home_desc) = template_titles(&title_input(home, None, &site, &biz));
    let home_title_before = home.and_then(|h| opt(h, "title"));
    let home_desc_before = home.and_then(|h| opt(h, "metaDescription"));
    let home_snippet = [counted("Title before", home_title_before), counted("Title after", Some(&home_title)), counted("Description before", home_desc_before), counted("Description after", Some(&home_desc)), String::new(), format!("<title>{}</title>", escape_html(&home_title)), format!("<meta name=\"description\" content=\"{}\">", escape_html(&home_desc))].join("\n");
    items.push(json!({
        "what": "Use a title and description that say what you do and where",
        "where": home.map(|h| short_url(s(h, "url"), None)).unwrap_or_else(|| "Your home page".into()),
        "why": "This is what people read in search results before they choose who to click.",
        "language": "html",
        "snippet": home_snippet,
    }));
    let locality = s(&p, "locality");
    let contact_title = slice(&format!("Contact {name}{}", if locality.is_empty() { String::new() } else { format!(" in {locality}") }), TITLE_MAX);
    let contact_desc = slice(
        &format!(
            "Call {name}{}{}. Find our opening hours and how to get in touch.",
            phone.as_deref().map(|ph| format!(" on {ph}")).unwrap_or_default(),
            if joined_address.is_empty() { String::new() } else { format!(", or visit us at {joined_address}") }
        ),
        160,
    );
    let mut snip: Vec<String> = vec![
        contact_page.map(|c| counted("Title before", opt(c, "title"))).unwrap_or_default(),
        counted("Title after", Some(&contact_title)),
        counted("Description after", Some(&contact_desc)),
        String::new(),
        format!("<title>{}</title>", escape_html(&contact_title)),
        format!("<meta name=\"description\" content=\"{}\">", escape_html(&contact_desc)),
        if contact_page.is_some() { String::new() } else { format!("\n{}", contact_snippet(&official)) },
    ];
    snip.retain(|x| !x.is_empty());
    items.push(json!({
        "what": if contact_page.is_some() { "Give your contact page its own title and description" } else { "Add a contact page with your address, phone and opening hours" },
        "where": contact_page.map(|c| short_url(s(c, "url"), None)).unwrap_or_else(|| "A new page, linked from the menu and footer".into()),
        "why": "People searching for your phone number or directions land here.",
        "language": "html",
        "snippet": snip.join("\n"),
    }));
    let nap: Vec<Value> = contact_items(&contact_issues(&found, &official), &official, s(&a, "url")).into_iter().map(|(_, v)| v).collect();
    let nap_count = nap.len();
    items.extend(nap);
    if !unread.is_empty() {
        items.push(json!({ "what": format!("Add your opening hours to the structured data by hand: {}", unread.join("; ")), "where": "The openingHours line above", "why": "climbOS couldn't read these hours; write them like Mo-Fr 09:00-17:00." }));
    }
    let gbp = json!({
        "kind": "report",
        "title": "Google Business Profile: check these by hand",
        "summary": "climbOS can't read or change your Google Business Profile: Google offers no connection for it here. Open business.google.com and make each of these match exactly.",
        "items": [
            { "what": format!("Business name: {name}"), "where": "Business information > Name", "why": "Use your real name only, with no extra keywords, so it matches your site." },
            { "what": format!("Address: {}", if joined_address.is_empty() { "add your address" } else { &joined_address }), "where": "Business information > Location", "why": "Matching addresses on your site and listings help Google trust both." },
            { "what": format!("Phone: {}", phone.clone().unwrap_or_else(|| "add your main number".into())), "where": "Business information > Contact", "why": "The same number as your website." },
            { "what": format!("Website: {site}"), "where": "Business information > Contact", "why": "Send people to your own site." },
            { "what": format!("Category: {}", type_label(&ty)), "where": "Business information > Category", "why": "The primary category decides which searches you show up for." },
            { "what": if hours.is_empty() { "Opening hours: add them".to_string() } else { format!("Opening hours: {}", hours.join("; ")) }, "where": "Business information > Hours", "why": "Missing hours make people pick someone else." },
            { "what": "Add at least five recent photos and reply to every review", "where": "Photos and Reviews", "why": "Active profiles get more calls and direction requests." },
        ],
    });
    items.truncate(20);
    let brief = json!({ "title": "Local search basics for your website", "summary": format!("Structured data, titles and {}, ready to paste.", plural(nap_count as f64, "consistency fix", "consistency fixes")), "items": items });
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, "Local search basics for your website")).await?;
    Ok(ActionResult::new(
        json!({ "jsonLd": data_v, "napIssues": nap_count }),
        format!("Wrote valid {} structured data, titles for your home and contact pages, {} and a Google Business Profile checklist.", type_label(&ty), plural(nap_count as f64, "consistency fix", "consistency fixes")),
    )
    .briefs(vec![brief, gbp]))
}

// ---------------------------------------------------------------- site.speed_check and site.speed_brief

/// speedCandidates(): the home page, then sitemap pages that answer slowest.
pub fn speed_candidates(pages: &[Value], site_url: &str, max: usize) -> Vec<String> {
    let ok: Vec<&Value> = pages.iter().filter(|p| (200.0..300.0).contains(&n(p, "status")) && !b(p, "noindex") && n(p, "wordCount") > 0.0).collect();
    let home = ok.iter().find(|p| path_is_root(s(p, "finalUrl"))).map(|p| s(p, "finalUrl").to_string()).unwrap_or_else(|| site_url.to_string());
    let mut rest: Vec<&&Value> = ok.iter().filter(|p| s(p, "finalUrl") != home).collect();
    rest.sort_by(|a, c| (b(c, "inSitemap") as i32 - b(a, "inSitemap") as i32).cmp(&0).then(n(c, "responseMs").partial_cmp(&n(a, "responseMs")).unwrap_or(std::cmp::Ordering::Equal)));
    let mut out: Vec<String> = vec![];
    for u in std::iter::once(home).chain(rest.iter().map(|p| s(p, "finalUrl").to_string())) {
        if !out.contains(&u) {
            out.push(u);
        }
    }
    out.truncate(max);
    out
}

fn slower(a: &Value, c: &Value) -> std::cmp::Ordering {
    let perf = |v: &Value| v.get("performance").and_then(Value::as_f64).unwrap_or(101.0);
    let lcp = |v: &Value| v.get("lcpMs").and_then(Value::as_f64).unwrap_or(0.0);
    let d = perf(a) - perf(c);
    let d = if d != 0.0 { d } else { lcp(c) - lcp(a) };
    d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
}

fn parse_speed(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "audit")), ("candidates", count(field(o, "candidates"), 1.0, 8.0, 5.0)), ("pageUrl", url(field(o, "pageUrl"))), ("playbook", line(field(o, "playbook"), 80, "")), ("repeat", flag(field(o, "repeat"), false))]))
}

fn estimate_speed(p: &Value) -> Estimate {
    let page_url = opt(p, "pageUrl").filter(|x| !x.is_empty());
    let count = if page_url.is_some() || b(p, "repeat") { 1.0 } else { n(p, "candidates") };
    let text = match page_url {
        Some(u) => format!("Measure {} on phones with PageSpeed Insights", short_url(u, None)),
        None if b(p, "repeat") => "Measure the same page on phones again".into(),
        None => format!("Measure up to {} on phones with PageSpeed Insights and pick the slowest", plural(count, "page", "pages")),
    };
    Estimate::new(0.0, 0.0, (count / 2.0).ceil() * SPEED_SECONDS, text)
}

fn perf_text(v: &Value) -> String {
    v.get("performance").and_then(Value::as_f64).map(crate::tasks::social::text::num_str).unwrap_or_else(|| "no score".into())
}

async fn speed_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = audit_of(&ctx, s(&p, "from")).await?;
    let last = if s(&p, "playbook").is_empty() { Value::Null } else { ctx.call("site.lastRun", vec![json!(s(&p, "playbook"))]).await? };
    let before = last.get("outputs").and_then(|o| o.get("speed")).filter(|x| !x.is_null()).cloned();
    let previous = before.map(|bf| json!({ "url": bf["report"]["url"], "performance": bf["report"]["performance"], "lcpMs": bf["report"]["lcpMs"] }));
    let urls: Vec<String> = if let Some(u) = opt(&p, "pageUrl").filter(|x| !x.is_empty()) {
        vec![u.to_string()]
    } else if let Some(pv) = previous.as_ref().filter(|_| b(&p, "repeat")) {
        vec![s(pv, "url").to_string()]
    } else {
        speed_candidates(arr(&a, "pages"), s(&a, "url"), n(&p, "candidates") as usize)
    };
    // Two at a time in the TypeScript (mapLimit 2); in order here, each reported as it finishes.
    let mut reports: Vec<Option<Value>> = vec![];
    for (i, u) in urls.iter().enumerate() {
        let r = ctx.services.call("site.pageSpeed", vec![json!(u)], None).await.ok();
        ctx.progress(&format!("measured {} of {}", i + 1, urls.len()), Some((i + 1) as f64 / urls.len() as f64 * 100.0));
        reports.push(r);
    }
    let ok: Vec<Value> = reports.iter().flatten().cloned().collect();
    if ok.is_empty() {
        return Err("PageSpeed Insights didn't answer for any page. Google limits how often it runs; try again in a few minutes.".into());
    }
    let mut sorted = ok.clone();
    sorted.sort_by(slower);
    let report = sorted[0].clone();
    let measured: Vec<Value> = ok.iter().map(|r| json!({ "url": r["url"], "performance": r["performance"], "lcpMs": r["lcpMs"] })).collect();
    let same = previous.filter(|pv| pv["url"] == report["url"]);
    let change = same.as_ref().map(|sv| format!(" Last time: {} and {}.", perf_text(sv), seconds(sv.get("lcpMs").and_then(Value::as_f64)))).unwrap_or_default();
    let ru = short_url(s(&report, "url"), None);
    let lcp = seconds(report.get("lcpMs").and_then(Value::as_f64));
    let summary = if ok.len() > 1 {
        format!("Measured {}; the slowest on phones is {ru}: {} of 100, main content after {lcp}.{change}", plural(ok.len() as f64, "page", "pages"), perf_text(&report))
    } else {
        format!("{ru} scores {} of 100 on phones, main content after {lcp}.{change}", perf_text(&report))
    };
    Ok(ActionResult::new(json!({ "measured": measured, "failed": reports.len() - ok.len(), "report": report, "previous": same }), summary))
}

fn parse_speed_brief(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "speed"))]))
}

fn estimate_speed_brief(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Write a fix brief in order of time saved: images with exact files and sizes, blocking files, fonts and outside scripts")
}

async fn speed_brief_run(p: Value, ctx: ActionCtx) -> StepResult {
    let out = ctx.output_of(s(&p, "from"))?;
    let report = out["report"].clone();
    let brief = speed_brief(&report, out.get("previous").filter(|x| !x.is_null()));
    let count = arr(&brief, "items").len();
    if count == 0 {
        return Ok(ActionResult::new(json!({ "items": 0 }), format!("PageSpeed found nothing big to fix on {}.", short_url(s(&report, "url"), None))));
    }
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, s(&brief, "title"))).await?;
    let top = arr(&report, "findings").first();
    let tail = match top {
        Some(t) if t.get("savingsMs").and_then(Value::as_f64).is_some_and(|x| x != 0.0) => format!("; the first saves about {}", seconds(t["savingsMs"].as_f64())),
        Some(t) if t.get("savingsBytes").and_then(Value::as_f64).is_some_and(|x| x != 0.0) => format!("; the first saves about {}", bytes(t["savingsBytes"].as_f64())),
        _ => String::new(),
    };
    Ok(ActionResult::new(json!({ "items": count }), format!("Wrote a fix brief with {}{tail}.", plural(count as f64, "change", "changes"))).briefs(vec![brief]))
}

// ---------------------------------------------------------------- site.write_titles and site.landing_titles

/// Whether AI is still asked, and how many failed.
struct TitleState {
    ai_off: bool,
    failed: usize,
}

/// retitle(): AI when it passes the checks, else the plain version; stops asking once credits run out.
async fn retitle(ctx: &ActionCtx, input: Value, state: &mut TitleState) -> Result<(String, String, bool), StepError> {
    if !state.ai_off {
        let r = ctx.call("site.writeTitles", vec![input.clone()]).await?;
        if b(&r, "ok") {
            return Ok((s(&r, "title").into(), s(&r, "description").into(), true));
        }
        state.failed += 1;
        if b(&r, "credits") {
            state.ai_off = true;
        }
    }
    let (t, d) = template_titles(&input);
    Ok((t, d, false))
}

fn rewrite_snippet(r: &Value) -> String {
    let (bt, bd) = (opt(&r["before"], "title"), opt(&r["before"], "description"));
    let (at, ad) = (s(&r["after"], "title"), s(&r["after"], "description"));
    [counted("Title before", bt), counted("Title after", Some(at)), counted("Description before", bd), counted("Description after", Some(ad)), String::new(), format!("<title>{}</title>", escape_html(at)), format!("<meta name=\"description\" content=\"{}\">", escape_html(ad))].join("\n")
}

fn parse_write(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(field(o, "from"), 40, "queries")), ("max", count(field(o, "max"), 1.0, 20.0, 10.0))]))
}

fn estimate_write(p: &Value) -> Estimate {
    let m = n(p, "max");
    Estimate::new(m * TITLE_CREDITS, m * TITLE_CREDITS, (m / 3.0).ceil() * 8.0, format!("Write a new title (50 to 60 characters) and description for up to {} with AI", plural(m, "page", "pages")))
}

async fn write_run(p: Value, ctx: ActionCtx) -> StepResult {
    let out = ctx.output_of(s(&p, "from"))?;
    let targets = arr(&out, "targets").to_vec();
    if targets.is_empty() {
        return Ok(ActionResult::new(json!({ "rewrites": [] }), "No pages to retitle."));
    }
    let business = ctx.call("site.business", vec![]).await?;
    let mut state = TitleState { ai_off: false, failed: 0 };
    let max = n(&p, "max") as usize;
    let total = max.min(targets.len());
    let mut rewrites: Vec<Value> = vec![];
    // mapLimit(3): the first three are asked at once, before any answer can switch AI off.
    let chosen: Vec<Value> = targets.iter().take(max).cloned().collect();
    let mut results: Vec<Option<(String, String, bool)>> = vec![None; chosen.len()];
    for (i, t) in chosen.iter().enumerate() {
        let mut input = t.clone();
        input["business"] = business.clone();
        let mut st = TitleState { ai_off: if i < 3 { false } else { state.ai_off }, failed: 0 };
        let r = retitle(&ctx, input, &mut st).await?;
        state.ai_off |= st.ai_off;
        state.failed += st.failed;
        results[i] = Some(r);
        ctx.progress(&format!("wrote {} of {total}", i + 1), Some((i + 1) as f64 / total as f64 * 100.0));
    }
    for (t, r) in chosen.iter().zip(results) {
        let (title, desc, ai) = r.unwrap_or_default();
        rewrites.push(json!({
            "url": t["url"],
            "before": { "title": t["current"]["title"], "description": t["current"]["description"] },
            "after": { "title": title, "description": desc },
            "ai": ai,
            "queries": arr(t, "queries").iter().take(3).map(|q| q["query"].clone()).collect::<Vec<_>>(),
        }));
    }
    let site = s(&targets[0], "url").to_string();
    let source_sc = s(&out, "source") == "search_console";
    let notice = opt(&out, "notice").filter(|x| !x.is_empty());
    let items: Vec<Value> = rewrites
        .iter()
        .map(|r| {
            let qs = strings(r.get("queries"));
            json!({
                "what": format!("New title: {}", s(&r["after"], "title")),
                "where": short_url(s(r, "url"), Some(&site)),
                "why": if qs.is_empty() { "Written from the page's heading and your business profile.".to_string() } else { format!("People find this page searching for {}.", qs.iter().map(|q| format!("“{q}”")).collect::<Vec<_>>().join(", ")) },
                "language": "html",
                "snippet": rewrite_snippet(r),
            })
        })
        .collect();
    let brief = json!({
        "title": "New page titles and descriptions",
        "summary": format!("{} with a title that names what searchers look for{}. Paste each into the page's SEO settings.{}", plural(rewrites.len() as f64, "page", "pages"), if source_sc { ", from your Search Console searches of the last 28 days" } else { "" }, notice.map(|x| format!(" {x}")).unwrap_or_default()),
        "items": items,
    });
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, "New page titles and descriptions")).await?;
    let ai = rewrites.iter().filter(|r| b(r, "ai")).count();
    let summary = format!(
        "Wrote new titles and descriptions for {}{}.",
        plural(rewrites.len() as f64, "page", "pages"),
        if ai < rewrites.len() {
            format!(" ({ai} with AI, {} from a plain pattern because AI {})", rewrites.len() - ai, if state.ai_off { "ran out of reserved credits" } else { "didn't pass climbOS's checks or isn't set up" })
        } else {
            " with AI".into()
        }
    );
    Ok(ActionResult::new(json!({ "rewrites": rewrites }), summary).briefs(vec![brief]))
}

/// landingHeading(): the first heading-like text in a Puck document.
fn landing_heading(data: &Value) -> Option<String> {
    for block in arr(data, "content") {
        let props = &block["props"];
        let h = props.get("heading").filter(|x| !x.is_null()).or_else(|| props.get("title"));
        if let Some(t) = h.and_then(Value::as_str).map(crate::tasks::runs::schemas::trim).filter(|x| !x.is_empty()) {
            return Some(slice(t, 120));
        }
    }
    None
}

fn parse_landing_titles(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("max", count(field(o, "max"), 0.0, 10.0, 5.0)), ("enabled", flag(field(o, "enabled"), true))]))
}

fn estimate_landing_titles(p: &Value) -> Estimate {
    let m = n(p, "max");
    if b(p, "enabled") && m != 0.0 {
        Estimate::new(m * TITLE_CREDITS, m * TITLE_CREDITS, m * 4.0, format!("Retitle up to {} as drafts; live pages wait for your approval", plural(m, "climbOS landing page", "climbOS landing pages"))).approval(true)
    } else {
        Estimate::new(0.0, 0.0, 0.0, "Leave your climbOS landing pages' titles as they are")
    }
}

async fn landing_titles_run(p: Value, ctx: ActionCtx) -> StepResult {
    let max = n(&p, "max") as usize;
    if !b(&p, "enabled") || max == 0 {
        return Ok(ActionResult::new(json!({ "pages": 0, "approvals": 0 }), "Left your climbOS landing pages' titles as they are."));
    }
    let pages: Vec<Value> = ctx.call("site.landingPages", vec![]).await?.as_array().cloned().unwrap_or_default().into_iter().take(max).collect();
    if pages.is_empty() {
        return Ok(ActionResult::new(json!({ "pages": 0, "approvals": 0 }), "You have no climbOS landing pages to retitle."));
    }
    let business = ctx.call("site.business", vec![]).await?;
    let mut state = TitleState { ai_off: false, failed: 0 };
    let mut approvals = 0usize;
    for pg in &pages {
        let title = opt(pg, "seoTitle").unwrap_or(s(pg, "title"));
        let input = json!({ "url": pg["publicUrl"], "current": { "title": title, "description": pg["seoDescription"], "h1": landing_heading(&pg["data"]) }, "queries": [], "business": business });
        let (t, d, _) = retitle(&ctx, input, &mut state).await?;
        ctx.call("site.updateLandingPage", vec![pg["id"].clone(), json!({ "seoTitle": slice(&t, 70), "seoDescription": slice(&d, 200) }), pg["updatedAt"].clone()]).await?;
        ctx.record(NewItem::new("page_edit", s(pg, "id"), format!("New title for “{}”: {t}", s(pg, "title"))).link(format!("pages/{}/edit", s(pg, "id")))).await?;
        if s(pg, "status") == "published" {
            ctx.call("site.requestPublish", vec![pg["id"].clone()]).await?;
            approvals += 1;
        }
    }
    Ok(ActionResult::new(
        json!({ "pages": pages.len(), "approvals": approvals }),
        format!("Retitled {}{}.", plural(pages.len() as f64, "landing page", "landing pages"), if approvals > 0 { format!("; {} for your approval to publish", plural(approvals as f64, "live page waits", "live pages wait")) } else { " (drafts, not live yet)".into() }),
    ))
}

// ---------------------------------------------------------------- the catalog

// ---------------------------------------------------------------- site.issues_brief (fix-what-the-site-check-found)

fn parse_issues_brief(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(field(o, "from"), 40, "audit")),
            ("title", line(field(o, "title"), 120, "")),
            ("codes", phrases(field(o, "codes"), 12, 60)),
            ("pages", phrases(field(o, "pages"), 60, 300)),
            ("tasks", phrases(field(o, "tasks"), 6, 200)),
        ])
    })
}

/// The estimate without the planner's facts (the job has none): the TypeScript's text for no audit.
fn estimate_issues_brief(_p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 1.0, "Write a fix brief for your web person, page by page, with the exact change for each problem")
}

async fn issues_brief_run(p: Value, ctx: ActionCtx) -> StepResult {
    let a = audit_of(&ctx, s(&p, "from")).await?;
    let title = opt(&p, "title").filter(|t| !t.is_empty()).unwrap_or("Fix what the website check found").to_string();
    let codes = strings(p.get("codes"));
    let (items, open, fixed) = if codes.is_empty() { (self::issues::task_items(&strings(p.get("tasks")), &title), vec![], vec![]) } else { self::issues::issue_items(&a, &codes, &strings(p.get("pages"))) };
    let mut pages: Vec<&str> = vec![];
    for (pg, _) in &items {
        if !pages.contains(&pg.as_str()) {
            pages.push(pg);
        }
    }
    let gone = if fixed.is_empty() { String::new() } else { format!(" {} from the plan {} no longer found.", plural(fixed.len() as f64, "problem", "problems"), if fixed.len() == 1 { "is" } else { "are" }) };
    if items.is_empty() {
        return Ok(ActionResult::new(json!({ "items": 0, "pages": 0, "open": open, "fixed": fixed }), "Nothing to fix: the latest website check no longer finds these problems."));
    }
    let brief = json!({
        "title": title,
        "summary": format!("{} on {}, grouped by page, each with the exact change for your web person.", plural(items.len() as f64, "change", "changes"), plural(pages.len() as f64, "page", "pages")),
        "items": items.iter().take(self::issues::ISSUE_ITEMS_MAX).map(|(_, v)| v.clone()).collect::<Vec<_>>(),
    });
    ctx.record(NewItem::new("fix_brief", &ctx.run.id, &title)).await?;
    Ok(ActionResult::new(
        json!({ "items": items.len(), "pages": pages.len(), "open": open, "fixed": fixed }),
        format!("Wrote a fix brief with {} on {}.{gone}", plural(items.len() as f64, "change", "changes"), plural(pages.len() as f64, "page", "pages")),
    )
    .briefs(vec![brief]))
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "site.audit", parse: parse_audit, estimate: estimate_audit, run: |p, c| Box::pin(audit_run(p, c)) },
    ActionDef { key: "site.broken_links", parse: parse_broken, estimate: estimate_broken, run: |p, c| Box::pin(broken_run(p, c)) },
    ActionDef { key: "site.contact_check", parse: parse_contact, estimate: estimate_contact, run: |p, c| Box::pin(contact_run(p, c)) },
    ActionDef { key: "site.fix_landing_links", parse: parse_landing_fix, estimate: estimate_landing_fix, run: |p, c| Box::pin(landing_fix_run(p, c)) },
    ActionDef { key: "site.links_brief", parse: parse_links_brief, estimate: estimate_links_brief, run: |p, c| Box::pin(links_brief_run(p, c)) },
    ActionDef { key: "site.local_schema", parse: parse_local, estimate: estimate_local, run: |p, c| Box::pin(local_run(p, c)) },
    ActionDef { key: "site.speed_check", parse: parse_speed, estimate: estimate_speed, run: |p, c| Box::pin(speed_run(p, c)) },
    ActionDef { key: "site.speed_brief", parse: parse_speed_brief, estimate: estimate_speed_brief, run: |p, c| Box::pin(speed_brief_run(p, c)) },
    ActionDef { key: "site.write_titles", parse: parse_write, estimate: estimate_write, run: |p, c| Box::pin(write_run(p, c)) },
    ActionDef { key: "site.landing_titles", parse: parse_landing_titles, estimate: estimate_landing_titles, run: |p, c| Box::pin(landing_titles_run(p, c)) },
    ActionDef { key: "site.issues_brief", parse: parse_issues_brief, estimate: estimate_issues_brief, run: |p, c| Box::pin(issues_brief_run(p, c)) },
];
