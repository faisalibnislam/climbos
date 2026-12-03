//! packages/runs/src/actions/partners.ts: the owner confirms which businesses Find turned up should be partners;
//! climbOS saves them in Partners with a referral code each.

use serde_json::{json, Value};

use super::leads::{company_key, js_string};
use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, limits as L, obj, plural};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepResult};

fn confirm_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "find")), ("max", sc::count(o.get("max"), 1.0, L::PARTNERS, 8.0))]))
}

fn confirm_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, 0.0, format!("You pick up to {} partners from what Find turns up", sc::n(p, "max")))
}

/// The website as the option shows it: no scheme, no www., no trailing slash.
fn bare_site(w: &str) -> String {
    let re = regex::Regex::new(r"^https?://(www\.)?").unwrap();
    let s = re.replace(w, "").to_string();
    s.strip_suffix('/').map(String::from).unwrap_or(s)
}

fn confirm_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let max = sc::n(&p, "max");
        let candidates = sc::arr(&prev, "candidates");
        let shown: Vec<Value> = candidates.iter().take(L::PARTNERS.min((max * 2.0).max(max)) as usize).cloned().collect();
        if shown.is_empty() {
            return Ok(ActionResult::new(json!({ "candidates": [], "searches": prev["searches"], "notices": prev["notices"] }), "Find turned up no partner candidates."));
        }
        let options: Vec<Value> = shown
            .iter()
            .map(|c| {
                let co = &c["company"];
                let site = sc::opt(co, "website").map(bare_site);
                let detail: Vec<String> = [sc::opt(co, "category").map(String::from), sc::opt(co, "city").map(String::from), site].into_iter().flatten().filter(|x| !x.is_empty()).collect();
                json!({ "value": company_key(co), "label": co["name"], "detail": detail.join(" · ") })
            })
            .collect();
        let picked = ctx.ask(json!({
            "key": "partners",
            "kind": "multi",
            "label": "Which of these should be your partners?",
            "help": "climbOS adds each one to Partners with its own referral link, then drafts an intro email for you to approve.",
            "options": options,
            "max": p["max"],
            "required": true,
            "value": options.iter().take(max as usize).map(|o| o["value"].clone()).collect::<Vec<_>>(),
        }))?;
        let want: Vec<String> = picked.as_array().map(|a| a.iter().map(js_string).collect()).unwrap_or_default();
        let chosen: Vec<Value> = shown.into_iter().filter(|c| want.contains(&company_key(&c["company"]))).take(max as usize).collect();
        let n = chosen.len() as f64;
        Ok(ActionResult::new(json!({ "candidates": chosen, "searches": prev["searches"], "notices": prev["notices"] }), format!("You picked {}.", plural(n, "partner", "partners"))))
    })
}

fn create_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "confirm")), ("destination", sc::url(o.get("destination"))), ("prefix", sc::line(o.get("prefix"), 12, "ref"))]))
}

fn create_estimate(_: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE * 2.0, "Add them to Partners, each with a referral code")
}

fn create_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let candidates = sc::arr(&prev, "candidates").to_vec();
        if candidates.is_empty() {
            return Ok(ActionResult::new(json!({ "companyIds": [], "targets": [], "partnerIds": [] }), "No partners to add."));
        }
        let Some(destination) = p["destination"].as_str().map(String::from) else {
            return Err("Add your website in Business profile so referral links have somewhere to go.".into());
        };
        let saved = ctx.call("leads.addCompanies", vec![json!(candidates.iter().map(|c| c["company"].clone()).collect::<Vec<_>>())]).await?;
        let saved = saved.as_array().cloned().unwrap_or_default();
        let prefix: String = sc::s(&p, "prefix").to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).take(10).collect();
        let prefix = if prefix.is_empty() { "ref".to_string() } else { prefix };
        let mut targets: Vec<Value> = vec![];
        let mut partner_ids: Vec<Value> = vec![];
        for (i, c) in candidates.iter().enumerate() {
            let s = saved.get(i).cloned().unwrap_or(Value::Null);
            if s.is_null() {
                continue;
            }
            let co = &c["company"];
            let name = sc::s(co, "name");
            let sid = sc::s(&s, "id").to_string();
            if sc::b(&s, "created") {
                ctx.record(NewItem::new("company", &sid, name).link(format!("leads/companies/{sid}"))).await?;
            }
            let partner = ctx
                .call("partners.createPartner", vec![json!({ "name": name, "email": co.get("email").cloned().unwrap_or(Value::Null), "website": co.get("website").cloned().unwrap_or(Value::Null), "niche": co.get("category").cloned().unwrap_or(Value::Null), "location": co.get("city").cloned().unwrap_or(Value::Null) })])
                .await?;
            let pid = sc::s(&partner, "id").to_string();
            ctx.record(NewItem::new("partner", &pid, name).link("partners")).await?;
            let link = ctx.call("partners.createReferralLink", vec![json!({ "partnerId": pid, "destination": destination, "label": sc::slice(&format!("Referrals from {name}"), 120), "prefix": prefix })]).await?;
            ctx.record(NewItem::new("referral_link", sc::s(&link, "id"), format!("{name}: {}", sc::s(&link, "code"))).link("partners")).await?;
            partner_ids.push(json!(pid));
            targets.push(json!({ "companyId": sid, "extra": { "referral_link": link["url"], "partner": name } }));
        }
        let n = partner_ids.len() as f64;
        Ok(ActionResult::new(
            json!({ "companyIds": targets.iter().map(|t| t["companyId"].clone()).collect::<Vec<_>>(), "targets": targets, "partnerIds": partner_ids }),
            format!("Added {}, each with a referral code.", plural(n, "partner", "partners")),
        ))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "partners.confirm", parse: confirm_parse, estimate: confirm_estimate, run: confirm_run },
    ActionDef { key: "partners.create", parse: create_parse, estimate: create_estimate, run: create_run },
];
