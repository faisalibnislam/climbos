//! Parity with @climbos/runs's pages and money areas (fixtures/runs-pages.json, written by
//! apps/mac/src/engine/runs-parity/pages.ts): recipes' params and steps, actions' params and estimates, the Puck
//! transforms and checks, the fix briefs, the order maths, and whole playbooks on the two fake worlds.

use serde_json::{json, Value};

use super::actions::money::math::{before_after, bundle_price, money, order_stats, pairs_of, reaching, read_orders, suggest_threshold, summarize_store};
use super::actions::pages::briefs::{field_advice, site_brief};
use super::actions::pages::puck::{apply_change, is_safe_href, main_href, page_buttons, parse_prices, parse_tiers, puck_problems, quote_name};
use super::parity_tests::{check_file, common};
use super::registry::{action_for, recipe_for};

/// Block ids transforms make at random read the same on both sides (pages.ts maskBlockIds).
pub fn mask_block_ids(v: &Value) -> Value {
    let re = regex::Regex::new(r"\b(Hero|Features|Testimonial|Pricing|Faq|CallToAction|Image|Text|Columns|LeadForm|Livoform)-[0-9a-f]{8}\b").unwrap();
    serde_json::from_str(&re.replace_all(&v.to_string(), "$1-********")).unwrap()
}

fn strs(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

#[test]
fn runs_pages_parity() {
    check_file("runs-pages.json", include_str!("../fixtures/runs-pages.json"), |name, i| {
        let s = |k: &str| i[k].as_str().unwrap_or_default();
        Some(match name {
            "scenario" => mask_block_ids(&common("scenario", i)?),
            "recipeParams" => match super::engine::parse_params(recipe_for(s("playbook")).unwrap(), &i["params"]) {
                Ok(p) => p,
                Err(e) => json!({ "error": e }),
            },
            "actionParams" => match (action_for(s("action")).unwrap().parse)(&i["params"]) {
                Ok(p) => p,
                Err(e) => json!({ "error": e }),
            },
            "puckProblems" => json!(puck_problems(i)),
            "applyChange" => mask_block_ids(&apply_change(&i["data"], &i["change"]).to_json()),
            "parseTiers" => json!(parse_tiers(i.as_str().unwrap_or_default(), 4)),
            "parsePrices" => json!(parse_prices(i.as_str().unwrap_or_default(), 8)),
            "isSafeHref" => json!(strs(i).iter().map(|h| is_safe_href(h.as_str().unwrap_or_default())).collect::<Vec<_>>()),
            "mainHref" => json!(main_href(i)),
            "pageButtons" => json!(page_buttons(i).into_iter().map(|(l, h)| json!({ "label": l, "href": h })).collect::<Vec<_>>()),
            "quoteName" => json!(strs(i).iter().map(|x| quote_name(x.as_str())).collect::<Vec<_>>()),
            "siteBrief" => site_brief(&strs(&i["pages"]), &i["change"]).unwrap_or(Value::Null),
            "fieldAdvice" => {
                let (keep, why) = field_advice(&i["field"], &i["change"]);
                json!({ "keep": keep, "why": why })
            }
            "orderStats" => order_stats(&read_orders(i)),
            "pairsOf" => pairs_of(&read_orders(i), 10),
            "reaching" => reaching(&read_orders(&i["orders"]), i["threshold"].as_f64().unwrap_or(0.0), i["currency"].as_str()),
            "beforeAfter" => before_after(&read_orders(&i["orders"]), s("day")),
            "suggestThreshold" => json!(strs(i).iter().map(|x| super::schemas::num(suggest_threshold(x.as_f64()))).collect::<Vec<_>>()),
            "bundlePrice" => {
                let (together, price, saving) = bundle_price(i["priceA"].as_f64().unwrap_or(0.0), i["priceB"].as_f64().unwrap_or(0.0), i["pct"].as_f64().unwrap_or(0.0));
                json!({ "together": together, "price": price, "saving": saving })
            }
            "money" => json!(strs(i).iter().map(|x| money(x[0].as_f64(), x[1].as_str())).collect::<Vec<_>>()),
            "summarizeStore" => summarize_store(&i["c"], &i["totals"]),
            other => return common(other, i),
        })
    });
}
