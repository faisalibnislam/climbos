//! Parity with @climbos/runs's content, insights, ads and experiments areas (fixtures/runs-content.json, written by
//! apps/mac/src/engine/runs-parity/content.ts): their recipes' steps, actions' estimates, helpers, the copy checks and
//! whole playbooks on the two fake worlds.

use serde_json::{json, Value};

use super::actions::{ads, content, experiments, insights};
use super::parity_tests::{check_file, common};
use super::schemas::{self as sc, strings};

fn opt_str(v: &Value) -> Option<&str> {
    v.as_str()
}

#[test]
fn runs_content_parity() {
    check_file("runs-content.json", include_str!("../fixtures/runs-content.json"), |name, i| {
        Some(match name {
            "postSlots" => {
                let taken = strings(i.get("taken"));
                json!(content::post_slots(&content::SlotOpts {
                    count: sc::n(i, "count") as usize,
                    weeks: sc::n(i, "weeks") as usize,
                    weekday: sc::s(i, "weekday"),
                    hour: sc::n(i, "hour") as i64,
                    from: content::parse_ms(sc::s(i, "from")).unwrap(),
                    now: content::parse_ms(sc::s(i, "now")).unwrap(),
                    tz: opt_str(&i["tz"]),
                    taken: &taken,
                }))
            }
            "slotLabel" => json!(content::slot_label(sc::s(i, "iso"), opt_str(&i["tz"]))),
            "questionsIn" => json!(content::questions_in(&strings(i.get("texts")), i["max"].as_u64().unwrap_or(6) as usize)),
            "fitText" => json!(content::fit_text(sc::s(i, "text"), sc::n(i, "max"), opt_str(&i["link"]))),
            "templateCopy" => content::template_copy(i),
            "nameFor" => json!(insights::name_for(opt_str(&i["author"]), sc::s(i, "naming"))),
            "fixFor" => {
                let (fix, pb) = insights::fix_for(sc::s(i, "label"), &strings(i.get("quotes")));
                json!({ "fix": fix, "playbook": pb.map(|(key, title, href)| json!({ "key": key, "title": title, "href": href })) })
            }
            "money" => json!(ads::money(sc::n(i, "minor"), sc::s(i, "currency"))),
            "suggestCap" => sc::num(ads::suggest_cap(sc::n(i, "last30"), i["existing"].as_f64())),
            "currentOffer" => experiments::current_offer(i),
            "withOffer" => experiments::with_offer(&i["data"], sc::s(i, "headline"), sc::s(i, "subheadline")),
            "experimentPlan" => Value::Object(experiments::experiment_plan(if i.is_null() { None } else { Some(i) })),
            "platformBrief" => ads::platform_brief(&strings(i.get("platforms")), sc::n(i, "cap"), sc::s(i, "currency")).unwrap_or(Value::Null),
            "analyseFeedback" => {
                use super::services::content::analysis::{analyse_feedback, Input};
                let items: Vec<Input> = i.as_array().unwrap().iter().map(|x| Input { id: sc::s(x, "id").into(), text: sc::s(x, "text").into(), rating: x["rating"].as_f64(), created_at: sc::s(x, "createdAt").into(), source: sc::opt(x, "source").map(String::from) }).collect();
                let a = analyse_feedback(&items);
                json!({
                    "negative": a.negative,
                    "themes": a.themes.iter().map(|t| json!({ "key": t.key, "label": t.label, "count": t.count, "share": t.share, "score": t.score, "sentiment": t.sentiment, "negative": t.negative, "quotes": t.quotes.iter().map(|q| json!({ "id": q.id, "text": q.text, "sentiment": q.sentiment })).collect::<Vec<_>>() })).collect::<Vec<_>>(),
                    "items": a.items.iter().map(|x| json!({ "id": x.id, "sentiment": x.sentiment, "themes": x.themes })).collect::<Vec<_>>(),
                })
            }
            "checkCopy" => super::writers::copy::check_copy(&i["raw"], &i["input"]),
            other => return common(other, i),
        })
    });
}
