//! packages/runs/src/actions/pages-briefs.ts: fix briefs for the owner's own website. climbOS can read it but not edit
//! it, so each change becomes exact instructions for their web person, per page, with ready-to-paste copy and HTML,
//! built only from what climbOS read on the page (SitePageElements JSON) and what the owner entered.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use crate::tasks::runs::schemas::slice;

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn q(xs: &[String]) -> String {
    xs.iter().map(|x| format!("“{x}”")).collect::<Vec<_>>().join(", ")
}

fn st(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn strs(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().map(|x| st(x).to_string()).collect()).unwrap_or_default()
}

fn host_of(u: &str) -> String {
    match url::Url::parse(u) {
        Ok(x) => {
            let h = x.host_str().unwrap_or_default().to_string();
            h.strip_prefix("www.").map(String::from).unwrap_or(h)
        }
        Err(_) => "your website".into(),
    }
}

fn top(p: &Value) -> String {
    match p["h1"].as_str() {
        Some(h) if !h.is_empty() => format!("the top of {}, under the heading “{h}”", st(&p["url"])),
        _ => format!("the top of {}", st(&p["url"])),
    }
}

const BUTTON_CSS: &str = ".cos-btn{display:inline-block;padding:14px 22px;border-radius:10px;background:var(--brand,#1f2937);color:#fff;font:600 16px/1.2 system-ui,sans-serif;text-decoration:none}\n.cos-btn:hover{filter:brightness(1.1)}";

fn item(what: String, where_: String, why: String) -> Value {
    json!({ "what": what, "where": where_, "why": why })
}

fn code(what: String, where_: String, why: String, snippet: String) -> Value {
    json!({ "what": what, "where": where_, "why": why, "snippet": snippet, "language": "html" })
}

fn ok(p: &Value) -> bool {
    p["ok"] == json!(true)
}

fn unreadable(p: &Value) -> Value {
    let problem = p["problem"].as_str().unwrap_or("no answer");
    item("Make this change by hand".into(), st(&p["url"]).to_string(), format!("climbOS couldn't read this page ({problem}), so it can't say exactly what's there."))
}

fn arr(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn others(p: &Value, label: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    arr(&p["actions"])
        .iter()
        .map(|a| st(&a["text"]).to_string())
        .filter(|t| {
            let k = t.to_lowercase();
            if k == label.to_lowercase() || seen.contains(&k) {
                return false;
            }
            seen.insert(k);
            true
        })
        .take(8)
        .collect()
}

fn cta_items(pages: &[Value], c: &Value) -> Vec<Value> {
    let (label, href) = (st(&c["label"]), st(&c["href"]));
    let snippet = format!("<a class=\"cos-btn\" href=\"{}\">{}</a>\n<style>\n{BUTTON_CSS}\n</style>", esc(href), esc(label));
    pages
        .iter()
        .flat_map(|p| {
            if !ok(p) {
                return vec![unreadable(p)];
            }
            let rest = others(p, label);
            let why = if rest.is_empty() {
                "Visitors who reach the end of the page should not have to scroll back up to act.".to_string()
            } else {
                format!("This page asks visitors to do {} different things. One clear next step makes {} the easy choice.", rest.len() + 1, label.to_lowercase())
            };
            let mut items = vec![code(format!("Make “{label}” the one main button, at the top and again at the end"), format!("{}, and after the last section before the footer", top(p)), why, snippet.clone())];
            if !rest.is_empty() {
                items.push(item(format!("Turn the other buttons into plain links or move them to the footer: {}", q(&rest)), st(&p["url"]).to_string(), "Competing buttons pull people away from the action you want.".into()));
            }
            items
        })
        .collect()
}

fn tier_table(c: &Value) -> String {
    let highlight = c["highlight"].as_f64().unwrap_or(-1.0);
    let cards: Vec<String> = arr(&c["tiers"])
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let pick = i as f64 == highlight;
            let lis = arr(&t["includes"]).iter().map(|x| format!("      <li>{}</li>", esc(st(x)))).collect::<Vec<_>>().join("\n");
            format!(
                "  <div class=\"cos-tier{}\">\n    {}<h3>{}</h3>\n    <p class=\"cos-price\">{}<span>{}</span></p>\n    <ul>\n{lis}\n    </ul>\n    <a class=\"cos-btn\" href=\"#contact\">Choose {}</a>\n  </div>",
                if pick { " cos-pick" } else { "" },
                if pick { "<p class=\"cos-tag\">Most popular</p>\n    " } else { "" },
                esc(st(&t["name"])),
                esc(st(&t["price"])),
                esc(st(&t["period"])),
                esc(st(&t["name"]))
            )
        })
        .collect();
    format!(
        "<section class=\"cos-tiers\">\n{}\n</section>\n<style>\n.cos-tiers{{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));max-width:960px;margin:0 auto;font:16px/1.5 system-ui,sans-serif}}\n.cos-tier{{border:1px solid #e5e7eb;border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:8px}}\n.cos-pick{{border:2px solid var(--brand,#1f2937)}}\n.cos-tag{{font-size:13px;font-weight:600;margin:0}}\n.cos-price{{font-size:28px;font-weight:700;margin:0}}.cos-price span{{font-size:15px;font-weight:400}}\n.cos-tier ul{{margin:0;padding-left:18px;flex:1}}\n{BUTTON_CSS}\n</style>",
        cards.join("\n")
    )
}

fn tier_items(pages: &[Value], c: &Value) -> Vec<Value> {
    let snippet = tier_table(c);
    let tiers = arr(&c["tiers"]);
    let hl = c["highlight"].as_f64().unwrap_or(-1.0);
    let picked = if hl >= 0.0 { tiers.get(hl as usize) } else { None };
    let picked_name = st(&picked.or(tiers.first()).cloned().unwrap_or(Value::Null)["name"]).to_string();
    pages
        .iter()
        .take(2)
        .map(|p| {
            if !ok(p) {
                return unreadable(p);
            }
            let prices = strs(&p["prices"]);
            let list = tiers.iter().map(|t| format!("{} {}{}", st(&t["name"]), st(&t["price"]), st(&t["period"]))).collect::<Vec<_>>().join(", ");
            code(
                format!("Show your {} packages side by side: {list}", tiers.len()),
                format!("{}, after the section that describes what you do{}", st(&p["url"]), if prices.is_empty() { String::new() } else { format!(" (it now shows {}; replace those)", q(&prices[..prices.len().min(4)])) }),
                format!("Clear packages let buyers choose quickly. “{picked_name}” is highlighted as the one most clients should pick."),
                snippet.clone(),
            )
        })
        .collect()
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// fieldAdvice(): whether a form field can go, and why.
pub fn field_advice(f: &Value, c: &Value) -> (bool, String) {
    let s = format!("{} {}", st(&f["name"]), st(&f["label"])).to_lowercase();
    let ty = st(&f["type"]);
    let (keep_name, keep_phone, keep_message) = (c["keepName"] == json!(true), c["keepPhone"] == json!(true), c["keepMessage"] == json!(true));
    macro_rules! m {
        ($src:expr) => {{
            static R: OnceLock<Regex> = OnceLock::new();
            re(&R, $src).is_match(&s)
        }};
    }
    let r = |k: bool, w: &str| (k, w.to_string());
    if ty == "email" || m!("e-?mail") {
        return r(true, "You need it to reply.");
    }
    if m!("phone|mobile|tel") || ty == "tel" {
        return if keep_phone { r(true, "You said you call people back.") } else { r(false, "You reply by email, so a phone number is one more reason to stop.") };
    }
    if m!("message|enquiry|inquiry|comment|question|details|how can we help") || ty == "textarea" {
        return if keep_message { r(true, "People say what they need in their own words.") } else { r(false, "You said you don't need a message to reply.") };
    }
    if m!("first.?name|last.?name|surname") {
        return r(keep_name, if keep_name { "Use one “Name” field instead of first and last name." } else { "You said you don't need a name to reply." });
    }
    if m!("name") {
        return if keep_name { r(true, "So you can greet them.") } else { r(false, "You said you don't need a name to reply.") };
    }
    if m!("consent|agree|privacy|terms|gdpr|captcha|recaptcha|hcaptcha|turnstile") || ty == "checkbox" {
        return r(true, "Consent and spam checks stay.");
    }
    if m!("company|business|organi[sz]ation") {
        return r(false, "You can find this out when you reply.");
    }
    if m!("budget|price|spend") {
        return r(false, "Ask about budget when you talk; asking up front puts people off.");
    }
    if m!("hear|referr|source|find us") {
        return r(false, "Useful to you, not to them. Ask once they're a customer.");
    }
    if m!("address|street|postcode|zip|city|town") {
        return r(false, "Only needed when you visit or deliver. Ask later.");
    }
    if m!("subject|topic") {
        return r(false, "Most people leave it blank or repeat their message.");
    }
    if m!("website|url|job|title|role|position|size|employees|industry") {
        return r(false, "Nice to know, not needed to reply.");
    }
    if m!("date|time|when") || ty == "date" {
        return r(true, "Keep it if people book a time on this form.");
    }
    if ty == "file" {
        return r(false, "Uploads put people off; ask for files when you reply.");
    }
    r(false, "Not needed to reply. Ask it later if you still want to know.")
}

fn form_snippet(c: &Value) -> String {
    let mut fields: Vec<&str> = vec![];
    if c["keepName"] == json!(true) {
        fields.push("  <label>Name<input name=\"name\" autocomplete=\"name\" required></label>");
    }
    fields.push("  <label>Email<input type=\"email\" name=\"email\" autocomplete=\"email\" required></label>");
    if c["keepPhone"] == json!(true) {
        fields.push("  <label>Phone <small>(we only use it to reply)</small><input type=\"tel\" name=\"phone\" autocomplete=\"tel\"></label>");
    }
    if c["keepMessage"] == json!(true) {
        fields.push("  <label>How can we help?<textarea name=\"message\" rows=\"4\"></textarea></label>");
    }
    fields.push("  <button type=\"submit\">Send</button>");
    let reply = st(&c["replyTime"]);
    let thanks = if reply.is_empty() { String::new() } else { format!("\n<!-- After sending, show: Thanks, we'll reply {}. -->", esc(reply)) };
    format!("<!-- Keep your form's action, hidden fields and spam check as they are. -->\n<form>\n{}\n</form>{thanks}", fields.join("\n"))
}

fn form_items(pages: &[Value], c: &Value) -> Vec<Value> {
    let has_fields = |f: &Value| !arr(&f["fields"]).is_empty();
    let with: Vec<&Value> = pages.iter().filter(|p| !ok(p) || arr(&p["forms"]).iter().any(has_fields)).collect();
    let reply = st(&c["replyTime"]);
    with.iter()
        .flat_map(|p| {
            if !ok(p) {
                return vec![unreadable(p)];
            }
            arr(&p["forms"])
                .iter()
                .filter(|f| has_fields(f))
                .take(2)
                .flat_map(|f| {
                    let fields = arr(&f["fields"]);
                    let advice: Vec<(&Value, bool, String)> = fields.iter().map(|x| {
                        let (k, w) = field_advice(x, c);
                        (x, k, w)
                    }).collect();
                    let label = |x: &Value| {
                        let l = st(&x["label"]);
                        if l.is_empty() { st(&x["name"]).to_string() } else { l.to_string() }
                    };
                    let drop: Vec<&(&Value, bool, String)> = advice.iter().filter(|a| !a.1).collect();
                    let keep = advice.iter().filter(|a| a.1).count();
                    let mut items = vec![];
                    if !drop.is_empty() {
                        let submit = f["submit"].as_str().filter(|s| !s.is_empty());
                        items.push(code(
                            format!("Shorten the form from {} fields to {keep}: remove {}", fields.len(), q(&drop.iter().map(|a| label(a.0)).collect::<Vec<_>>())),
                            format!("{}, the form{}", st(&p["url"]), submit.map(|s| format!(" with the “{s}” button")).unwrap_or_default()),
                            drop.iter().map(|a| format!("{}: {}", label(a.0), a.2)).collect::<Vec<_>>().join(" "),
                            form_snippet(c),
                        ));
                    }
                    if !reply.is_empty() {
                        items.push(item(
                            format!("After sending, say when people will hear back: “Thanks, we'll reply {reply}.”"),
                            format!("{}, the message shown after the form is sent", st(&p["url"])),
                            "Knowing when they'll hear back stops people sending the same enquiry elsewhere.".into(),
                        ));
                    }
                    items
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

fn price_items(pages: &[Value], c: &Value) -> Vec<Value> {
    let oks: Vec<&Value> = pages.iter().filter(|p| ok(p)).collect();
    let mut out: Vec<Value> = pages.iter().filter(|p| !ok(p)).map(unreadable).collect();
    for it in arr(&c["items"]) {
        let name = st(&it["name"]);
        let k = name.to_lowercase();
        let page = oks.iter().find(|p| [&p["title"], &p["h1"], &p["url"]].iter().any(|t| t.as_str().is_some_and(|t| t.to_lowercase().contains(&k)))).or(oks.first());
        let Some(page) = page else { break };
        let price = st(&it["price"]);
        let note = st(&it["note"]);
        let prices = strs(&page["prices"]);
        static FROM: OnceLock<Regex> = OnceLock::new();
        let shown = re(&FROM, r"(?i)^From[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]+").replace(price, "From ").to_string();
        out.push(code(
            format!("Show “{price}” next to {name}{}", if note.is_empty() { String::new() } else { format!(", with what's included: {note}") }),
            format!("{}, beside the description of {name}{}", st(&page["url"]), if prices.is_empty() { String::new() } else { format!(" (the page now shows {})", q(&prices[..prices.len().min(3)])) }),
            "A starting price filters for people who can buy from you, and stops others assuming the worst.".into(),
            format!(
                "<p class=\"cos-from\">{}{}</p>\n<style>.cos-from{{font:600 18px/1.4 system-ui,sans-serif;margin:8px 0}}.cos-from span{{font-weight:400;font-size:15px}}</style>",
                esc(&shown),
                if note.is_empty() { String::new() } else { format!(" <span>{}</span>", esc(note)) }
            ),
        ));
    }
    out
}

fn quote_snippet(c: &Value) -> String {
    let figs: Vec<String> = arr(&c["quotes"])
        .iter()
        .map(|x| {
            let role = st(&x["role"]);
            format!("<figure class=\"cos-quote\">\n  <blockquote>“{}”</blockquote>\n  <figcaption>{}{}</figcaption>\n</figure>", esc(st(&x["text"])), esc(st(&x["name"])), if role.is_empty() { String::new() } else { format!(", {}", esc(role)) })
        })
        .collect();
    format!("{}\n<style>.cos-quote{{margin:16px 0;padding:16px 20px;border-left:3px solid var(--brand,#1f2937);border-radius:0 12px 12px 0;background:#f8f8f7;font:16px/1.5 system-ui,sans-serif}}.cos-quote blockquote{{margin:0 0 8px}}.cos-quote figcaption{{font-size:14px;color:#555}}</style>", figs.join("\n"))
}

fn quote_items(pages: &[Value], c: &Value) -> Vec<Value> {
    let quotes = arr(&c["quotes"]);
    if c["permission"] != json!(true) || quotes.is_empty() {
        return vec![];
    }
    let oks: Vec<&Value> = pages.iter().filter(|p| ok(p)).collect();
    let deciding: Vec<&Value> = oks.iter().copied().filter(|p| !arr(&p["forms"]).is_empty() || !arr(&p["prices"]).is_empty() || !arr(&p["actions"]).is_empty()).collect();
    let targets: Vec<&Value> = if deciding.is_empty() { oks.clone() } else { deciding }.into_iter().take(3).collect();
    let snippet = quote_snippet(c);
    let mut out: Vec<Value> = pages.iter().filter(|p| !ok(p)).map(unreadable).collect();
    for p in targets {
        let prices = strs(&p["prices"]);
        let where_ = if !arr(&p["forms"]).is_empty() {
            "just above the form".to_string()
        } else if !prices.is_empty() {
            format!("next to the prices ({})", q(&prices[..prices.len().min(2)]))
        } else if let Some(a) = arr(&p["actions"]).first() {
            format!("beside the “{}” button", st(&a["text"]))
        } else {
            "near the top".to_string()
        };
        let has_quotes = p["quotes"].as_f64().unwrap_or(0.0) != 0.0;
        out.push(code(
            format!("Add {}", if quotes.len() == 1 { "this customer quote".to_string() } else { format!("these {} customer quotes", quotes.len()) }),
            format!("{}, {where_}", st(&p["url"])),
            format!("This is where people decide. {}", if has_quotes { "The page has quotes elsewhere; move the strongest here." } else { "The page has no customer quotes yet." }),
            snippet.clone(),
        ));
    }
    out
}

/// siteBrief(): the fix brief for the owner's site, or None when there's nothing to change on the pages read.
pub fn site_brief(pages: &[Value], c: &Value) -> Option<Value> {
    if pages.is_empty() {
        return None;
    }
    let kind = st(&c["kind"]);
    let items = match kind {
        "cta" => cta_items(pages, c),
        "tiers" => tier_items(pages, c),
        "form" => form_items(pages, c),
        "price" => price_items(pages, c),
        _ => quote_items(pages, c),
    };
    if items.is_empty() {
        return None;
    }
    let (title, summary) = match kind {
        "cta" => ("One clear next step", "Each page asks visitors to do one thing, at the top and again at the end."),
        "tiers" => ("Show your packages", "Your packages side by side, so buyers can choose without asking for a quote."),
        "form" => ("A shorter enquiry form", "The form asks only what you need to reply, and says when people will hear back."),
        "price" => ("Show a starting price", "Starting prices next to each offering, so the right people get in touch."),
        _ => ("Customer quotes where people decide", "Real quotes from customers (with their permission) next to the price or the button."),
    };
    let host = host_of(st(&pages[0]["url"]));
    Some(json!({ "title": slice(&format!("{title} on {host}"), 120), "summary": summary, "items": items.into_iter().take(12).collect::<Vec<_>>() }))
}
