//! packages/runs/src/recipes/journeys.ts: welcome-new-customers, win-back-lapsed-customers, ask-for-reviews-after-visit,
//! follow-up-unbooked-enquiries, remind-clients-to-rebook and guide-trial-users-to-first-win. Each one: (import the
//! owner's list) -> a draft journey with its emails written in the business's voice -> the people it's for, added in
//! the database with consent and suppressions applied -> one approval.

use serde_json::{json, Map, Value};

use crate::tasks::runs::actions::journeys::{counts_param, dates_param, file_param};
use crate::tasks::runs::schemas::{self as sc, clean_text, count, flag, line, obj, parse_object, url};
use crate::tasks::runs::types::{Recipe, StepSpec};

const DAY: f64 = 24.0;

fn email(wait: f64, subject: &str, body: &str, condition: &str, aim: &str) -> Value {
    json!({ "waitHours": sc::num(wait), "subject": subject, "body": body, "condition": condition, "aim": aim })
}

/// The options journeySteps takes.
struct Opts<'a> {
    key: &'a str,
    name: &'a str,
    kind: &'a str,
    purpose: &'a str,
    link: Value,
    link_label: &'a str,
    facts: Value,
    emails: Vec<Value>,
    stop_when_booked: bool,
    reuse: bool,
    audience: Value,
    counts: Value,
    file: Value,
    dates: Value,
    due_after_days: f64,
    older_than_days: f64,
    needs_dates: bool,
}

/// journeySteps(): the steps every journey recipe runs.
fn journey_steps(o: Opts) -> Vec<StepSpec> {
    let mut out = vec![];
    let has_file = !o.file.is_null();
    if has_file {
        out.push(StepSpec::new("import", "journeys.import", json!({ "file": o.file })));
    }
    out.push(StepSpec::new(
        "journey",
        "journeys.create",
        json!({ "playbook": o.key, "name": o.name, "kind": o.kind, "purpose": o.purpose, "linkUrl": o.link, "linkLabel": o.link_label, "facts": o.facts, "steps": o.emails, "stopWhenBooked": o.stop_when_booked, "reuse": o.reuse }),
    ));
    out.push(StepSpec::new(
        "enroll",
        "journeys.enroll",
        json!({
            "from": "journey",
            "audience": o.audience,
            "counts": o.counts,
            "fileFrom": if has_file { "import" } else { "" },
            "fileRows": if has_file { o.file["rows"].clone() } else { json!(0) },
            "dates": o.dates,
            "dueAfterDays": sc::num(o.due_after_days),
            "olderThanDays": sc::num(o.older_than_days),
            "needsDates": o.needs_dates,
        }),
    ));
    out.push(StepSpec::new("activate", "journeys.activate", json!({ "from": "journey" })));
    out
}

#[allow(clippy::too_many_arguments)]
fn opts<'a>(key: &'a str, p: &'a Value, kind: &'a str, purpose: &'a str, link: Value, link_label: &'a str, emails: Vec<Value>, audience: Value) -> Opts<'a> {
    Opts {
        key,
        name: sc::s(p, "name"),
        kind,
        purpose,
        link,
        link_label,
        facts: json!({}),
        emails,
        stop_when_booked: false,
        reuse: sc::b(p, "reuse"),
        audience,
        counts: p["counts"].clone(),
        file: p["file"].clone(),
        dates: json!({}),
        due_after_days: 0.0,
        older_than_days: 0.0,
        needs_dates: false,
    }
}

/// commonParams.
fn common(o: &Map<String, Value>, mut m: Map<String, Value>) -> Map<String, Value> {
    m.insert("reuse".into(), flag(o.get("reuse"), false));
    m.insert("file".into(), file_param(o.get("file")));
    m.insert("dates".into(), dates_param(o.get("dates")));
    m.insert("dateColumn".into(), line(o.get("dateColumn"), 80, ""));
    m.insert("counts".into(), counts_param(o.get("counts")));
    m
}

fn audience(sources: &[&str], within: Option<&Value>, complaints: bool, booked: bool) -> Value {
    let mut a = json!({ "sources": sources });
    if let Some(w) = within {
        a["withinDays"] = w.clone();
    }
    if complaints {
        a["excludeComplaints"] = json!(true);
    }
    if booked {
        a["excludeBooked"] = json!(true);
    }
    a
}

// ---------------------------------------------------------------- welcome-new-customers

fn welcome_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Welcome new customers")),
                ("link", url(o.get("link"))),
                ("withinDays", count(o.get("withinDays"), 1.0, 90.0, 14.0)),
                ("secondAfterDays", count(o.get("secondAfterDays"), 1.0, 30.0, 3.0)),
                ("thirdAfterDays", count(o.get("thirdAfterDays"), 1.0, 30.0, 4.0)),
            ]),
        )
    })
}

pub fn welcome_emails(p: &Value) -> Vec<Value> {
    vec![
        email(0.0, "Thank you from {{business}}", "Hi {{firstName}},\n\nThank you for choosing {{business}}. We're glad to have you with us.\n\nIf anything is on its way to you, we'll be in touch about it. Everything else is here: {{link}}\n\nIf you have a question, just reply to this email. A real person reads every one.\n\n{{business}}", "always", "Thank the customer and tell them what happens next."),
        email(sc::n(p, "secondAfterDays") * DAY, "A tip to get more from {{business}}", "Hi {{firstName}},\n\nA quick tip to get more from what you chose: tell us what you'd like next, and we'll point you to what suits you. You'll find ideas here: {{link}}\n\nIf anything isn't quite right, reply and we'll help.\n\n{{business}}", "always", "Give one practical tip that helps them get more from what they bought, based on what the business offers."),
        email(sc::n(p, "thirdAfterDays") * DAY, "Any questions so far?", "Hi {{firstName}},\n\nWe wanted to check in. Is there anything you'd like to ask, or anything we could do better?\n\nJust reply to this email. We read every message and answer ourselves.\n\n{{business}}", "always", "Invite them to reply with any questions."),
    ]
}

fn welcome_steps(p: &Value) -> Vec<StepSpec> {
    journey_steps(opts(
        "welcome-new-customers",
        p,
        "welcome",
        "a short welcome series for new customers: thank them, help them get value from what they bought, and invite questions.",
        p["link"].clone(),
        "the business's website or shop",
        welcome_emails(p),
        audience(&["customers"], Some(&p["withinDays"]), false, false),
    ))
}

// ---------------------------------------------------------------- win-back-lapsed-customers

fn win_back_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Win back lapsed customers")),
                ("link", url(o.get("link"))),
                ("offer", line(o.get("offer"), 200, "")),
                ("secondAfterDays", count(o.get("secondAfterDays"), 3.0, 60.0, 14.0)),
                ("lapsedDays", count(o.get("lapsedDays"), 30.0, 1095.0, 120.0)),
            ]),
        )
    })
}

/// winBackEmails(p, business) from @climbos/messaging's win_back template.
pub fn win_back_emails(p: &Value, _business: &str) -> Vec<Value> {
    let first_body = "Hi {{firstName}},\n\nWe haven't seen you in a while, and we wanted to say hello. Here's what's new at {{business}}: {{link}}\n\nIf we got something wrong last time, reply and tell us. We'd like to fix it.\n\n{{business}}";
    let second_body = "Hi {{firstName}},\n\nWe don't want to fill your inbox with emails you don't read. If you'd rather not hear from us, use the unsubscribe link below and we'll stop. If you'd like to stay, there's nothing to do. You can always find us at {{link}}\n\n{{business}}";
    let mut offer = clean_text(p.get("offer"), 200);
    if offer.ends_with('.') {
        offer.pop();
    }
    let body = if offer.is_empty() { first_body.to_string() } else { format!("{}\n\nAs a thank you for coming back: {offer}.\n\n{{{{business}}}}", first_body.strip_suffix("\n\n{{business}}").unwrap_or(first_body)) };
    let aim = format!("Say hello, mention what's new, and {}.", if offer.is_empty() { "give them a reason to come back without inventing an offer" } else { "give the owner's offer exactly as written" });
    vec![
        email(0.0, "It's been a while", &body, "always", &aim),
        email(sc::n(p, "secondAfterDays") * DAY, "Should we keep in touch?", second_body, "always", "Ask kindly whether they'd like to keep hearing from the business, with no pressure."),
    ]
}

fn win_back_steps(p: &Value) -> Vec<StepSpec> {
    let mut o = opts(
        "win-back-lapsed-customers",
        p,
        "win_back",
        "a friendly note to past customers who haven't ordered in a while, with what's new and a small reason to come back.",
        p["link"].clone(),
        "the business's shop or website",
        win_back_emails(p, "{{business}}"),
        audience(&["lapsed"], None, false, false),
    );
    let offer = sc::s(p, "offer");
    o.facts = if offer.is_empty() { json!({}) } else { json!({ "offer": offer }) };
    o.dates = p["dates"].clone();
    let dated = p["dates"].as_object().is_some_and(|d| !d.is_empty());
    o.older_than_days = if !p["file"].is_null() && dated { sc::n(p, "lapsedDays") } else { 0.0 };
    journey_steps(o)
}

// ---------------------------------------------------------------- ask-for-reviews-after-visit

fn review_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Ask for a review")),
                ("reviewUrl", url(o.get("reviewUrl"))),
                ("withinDays", count(o.get("withinDays"), 1.0, 180.0, 30.0)),
                ("firstAfterDays", count(o.get("firstAfterDays"), 0.0, 30.0, 1.0)),
                ("reminderAfterDays", count(o.get("reminderAfterDays"), 1.0, 30.0, 4.0)),
            ]),
        )
    })
}

/// reviewEmails(p) from @climbos/messaging's review_request template.
pub fn review_emails(p: &Value) -> Vec<Value> {
    vec![
        email(
            sc::n(p, "firstAfterDays") * DAY,
            "How did we do?",
            "Hi {{firstName}},\n\nThanks for choosing {{business}}. If you have a minute, would you leave us a review? It helps other people find us: {{link}}\n\nIf something wasn't right, you can also reply to this email. It comes straight to us, and we'll do our best to put it right.\n\n{{business}}",
            "always",
            "Thank them for their visit or order and ask for a review with the direct link. Ask everyone, happy or not; offer a private reply as an extra.",
        ),
        email(
            sc::n(p, "reminderAfterDays") * DAY,
            "One quick favour",
            "Hi {{firstName}},\n\nIn case you missed our last note: a short review of {{business}} would mean a lot to us: {{link}}\n\nAnd if you'd rather tell us something privately, just reply. We read every message.\n\n{{business}}",
            "not_opened",
            "One gentle reminder, only if they didn't open the first email.",
        ),
    ]
}

fn review_steps(p: &Value) -> Vec<StepSpec> {
    journey_steps(opts(
        "ask-for-reviews-after-visit",
        p,
        "review_request",
        "a short request for a review after a visit or delivery, sent to every customer (never only the happy ones), with a direct link to the review page.",
        p["reviewUrl"].clone(),
        "the business's review page",
        review_emails(p),
        audience(&["customers"], Some(&p["withinDays"]), true, false),
    ))
}

// ---------------------------------------------------------------- follow-up-unbooked-enquiries

fn follow_up_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Follow up enquiries")),
                ("link", url(o.get("link"))),
                ("answer", line(o.get("answer"), 300, "")),
                ("withinDays", count(o.get("withinDays"), 1.0, 180.0, 30.0)),
                ("secondAfterDays", count(o.get("secondAfterDays"), 1.0, 30.0, 3.0)),
            ]),
        )
    })
}

pub fn follow_up_emails(p: &Value) -> Vec<Value> {
    let raw = sc::s(p, "answer");
    let mut answer = clean_text(p.get("answer"), 300);
    if answer.ends_with('.') {
        answer.pop();
    }
    answer.push('.');
    let has = !raw.is_empty();
    vec![
        email(
            0.0,
            "Thanks for getting in touch",
            &format!(
                "Hi {{{{firstName}}}},\n\nThanks again for getting in touch with {{{{business}}}}.{}\n\nWhen you're ready, you can book here: {{{{link}}}}\n\nIf you have any other questions, just reply. We're happy to help.\n\n{{{{business}}}}",
                if has { format!(" A question we hear a lot: {answer}") } else { String::new() }
            ),
            "always",
            &format!("Thank them for their enquiry{} and give the booking link.", if has { ", answer the question people ask most using the owner's answer," } else { "" }),
        ),
        email(
            sc::n(p, "secondAfterDays") * DAY,
            "Still thinking it over?",
            "Hi {{firstName}},\n\nA quick follow-up in case our last email got buried. Booking takes a minute: {{link}}\n\nIf now isn't the right time, that's fine. You don't need to do anything.\n\n{{business}}",
            "always",
            "A short, low-pressure reminder with a simple way to book.",
        ),
    ]
}

fn follow_up_steps(p: &Value) -> Vec<StepSpec> {
    let mut o = opts(
        "follow-up-unbooked-enquiries",
        p,
        "custom",
        "a polite follow-up to people who enquired but haven't booked: thank them, answer what holds people back, and make booking easy.",
        p["link"].clone(),
        "the business's booking page",
        follow_up_emails(p),
        audience(&["enquiries"], Some(&p["withinDays"]), false, true),
    );
    let answer = sc::s(p, "answer");
    o.facts = if answer.is_empty() { json!({}) } else { json!({ "common_answer": answer }) };
    o.stop_when_booked = true;
    o.file = Value::Null;
    journey_steps(o)
}

// ---------------------------------------------------------------- remind-clients-to-rebook

fn rebook_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Time to book again")),
                ("link", url(o.get("link"))),
                ("everyDays", count(o.get("everyDays"), 7.0, 365.0, 42.0)),
                ("reminderAfterDays", count(o.get("reminderAfterDays"), 2.0, 30.0, 7.0)),
            ]),
        )
    })
}

pub fn rebook_emails(p: &Value) -> Vec<Value> {
    vec![
        email(0.0, "Time for your next visit?", "Hi {{firstName}},\n\nIt's about time for your next visit to {{business}}, so we wanted to make it easy. You can book here: {{link}}\n\nIf you've already booked, thank you, and please ignore this email.\n\n{{business}}", "always", "Remind a regular client that it's about time to book again, with the booking link."),
        email(sc::n(p, "reminderAfterDays") * DAY, "A gentle reminder to book", "Hi {{firstName}},\n\nJust a reminder in case our last email got buried. Your next visit is a couple of clicks away: {{link}}\n\n{{business}}", "not_opened", "One short reminder, only if they didn't open the first email."),
    ]
}

fn rebook_steps(p: &Value) -> Vec<StepSpec> {
    let mut o = opts(
        "remind-clients-to-rebook",
        p,
        "custom",
        "a reminder for regular clients of a local service business, sent when it's time for their next visit, with a direct booking link.",
        p["link"].clone(),
        "the business's booking page",
        rebook_emails(p),
        json!({ "sources": [], "excludeBooked": true }),
    );
    o.facts = json!({ "usual_gap": format!("about every {} days", crate::tasks::social::text::num_str(sc::n(p, "everyDays"))) });
    o.stop_when_booked = true;
    o.reuse = false;
    o.counts = Value::Null;
    o.dates = p["dates"].clone();
    o.due_after_days = sc::n(p, "everyDays");
    o.needs_dates = true;
    journey_steps(o)
}

// ---------------------------------------------------------------- guide-trial-users-to-first-win

fn trial_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        common(
            o,
            obj(vec![
                ("name", line(o.get("name"), 120, "Trial: first win")),
                ("firstWin", line(o.get("firstWin"), 120, "")),
                ("link", url(o.get("link"))),
                ("secondAfterDays", count(o.get("secondAfterDays"), 1.0, 14.0, 2.0)),
                ("thirdAfterDays", count(o.get("thirdAfterDays"), 1.0, 14.0, 3.0)),
            ]),
        )
    })
}

pub fn trial_emails(p: &Value) -> Vec<Value> {
    let mut win = clean_text(p.get("firstWin"), 120);
    if win.ends_with('.') {
        win.pop();
    }
    if win.is_empty() {
        win = "the one step that shows what we can do for you".into();
    }
    // win[0].toLowerCase() + win.slice(1): the first UTF-16 unit.
    let units: Vec<u16> = win.encode_utf16().collect();
    let first = String::from_utf16_lossy(&units[..1]).to_lowercase();
    let lower = format!("{first}{}", String::from_utf16_lossy(&units[1..]));
    let to = lower.strip_prefix("to ").unwrap_or(&lower).to_string();
    vec![
        email(
            0.0,
            "Your first step with {{business}}",
            &format!("Hi {{{{firstName}}}},\n\nThanks for trying {{{{business}}}}. The quickest way to see what it can do for you is one thing: {lower}.\n\nYou can do it here: {{{{link}}}}\n\nIf you get stuck, reply to this email and we'll help.\n\n{{{{business}}}}"),
            "always",
            "Welcome the trial user and lead them to the one action that shows the product's value, with the link to that screen.",
        ),
        email(
            sc::n(p, "secondAfterDays") * DAY,
            "Have you tried this yet?",
            &format!("Hi {{{{firstName}}}},\n\nA quick nudge: the one step that shows what {{{{business}}}} can do for you is to {to}. It's here: {{{{link}}}}\n\nIf you've already done it, well done, and please ignore this email.\n\n{{{{business}}}}"),
            "always",
            "A short nudge toward the same one action, pointing to the same screen.",
        ),
        email(
            sc::n(p, "thirdAfterDays") * DAY,
            "Can we help?",
            "Hi {{firstName}},\n\nIs anything stopping you from getting started? Reply and tell us what you're trying to do, and we'll point you the right way.\n\nThe place to start is still here: {{link}}\n\n{{business}}",
            "always",
            "Offer help and invite a reply about what's in the way.",
        ),
    ]
}

fn trial_steps(p: &Value) -> Vec<StepSpec> {
    let mut o = opts(
        "guide-trial-users-to-first-win",
        p,
        "welcome",
        "an onboarding series for new trial users of a software product that leads each person to one action that shows the product's value.",
        p["link"].clone(),
        "the screen in the product where they take that action",
        trial_emails(p),
        json!({ "sources": [] }),
    );
    let win = sc::s(p, "firstWin");
    o.facts = if win.is_empty() { json!({}) } else { json!({ "first_win": win }) };
    o.reuse = false;
    o.counts = Value::Null;
    journey_steps(o)
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "welcome-new-customers", parse: welcome_parse, steps: welcome_steps, checklist: false },
    Recipe { key: "win-back-lapsed-customers", parse: win_back_parse, steps: win_back_steps, checklist: false },
    Recipe { key: "ask-for-reviews-after-visit", parse: review_parse, steps: review_steps, checklist: false },
    Recipe { key: "follow-up-unbooked-enquiries", parse: follow_up_parse, steps: follow_up_steps, checklist: false },
    Recipe { key: "remind-clients-to-rebook", parse: rebook_parse, steps: rebook_steps, checklist: false },
    Recipe { key: "guide-trial-users-to-first-win", parse: trial_parse, steps: trial_steps, checklist: false },
];
