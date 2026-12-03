//! Parity of the site and Measure parts with @climbos/runs (fixtures/runs-site.json, written by
//! apps/mac/src/engine/runs-parity/site.ts): the helpers, every site recipe's steps and action's estimate, and the
//! five playbooks end to end on the two fake worlds.

use serde_json::{json, Value};

use super::actions::measure::{estimate_compare_at, lost_queries, loser_fix};
use super::actions::site::contact::{contact_issues, same_address, site_contacts, Official};
use super::actions::site::jsonld::{guess_business_type, json_ld_script, local_business_json_ld, opening_hours, parse_address, type_label, validate_local_business, AddressParts, LocalBusinessInput};
use super::actions::site::landing::{landing_links, replace_links};
use super::actions::site::links::{link_changes, short_url, status_text, suggest_replacement};
use super::actions::site::search::{compare_pages, pct, totals, windows};
use super::actions::site::speed::speed_brief;
use super::actions::site::titles::{check_titles, fit, template_titles};
use super::actions::site::{contact_items, speed_candidates};
use super::fakes::site::{sample_audit, speed_report};
use super::parity_tests::{check_file, common};
use super::schemas::{opt, s, strings};
use super::services::site::{parse_page_speed_report, pick_search_site};

fn pages(i: &Value) -> Vec<Value> {
    i.get("pages").and_then(Value::as_array).cloned().unwrap_or_else(|| sample_audit(&json!({}))["pages"].as_array().cloned().unwrap_or_default())
}

fn official(v: &Value) -> Official {
    Official::read(v)
}

fn ms(iso: &str) -> f64 {
    super::actions::site::parse_ms(iso)
}

#[test]
fn runs_site_parity() {
    check_file("runs-site.json", include_str!("../fixtures/runs-site.json"), |name, i| {
        Some(match name {
            "estimateCompareAt" => estimate_compare_at(&(super::registry::action_for("measure.compare_pages").unwrap().parse)(&i["params"]).unwrap(), ms(s(i, "now"))).to_json(),
            "suggestReplacement" => json!(suggest_replacement(s(i, "to"), opt(i, "text"), &pages(i))),
            "linkChanges" => {
                let (f, st, a) = link_changes(i["previous"].as_array().unwrap(), i["now"].as_array().unwrap());
                json!({ "fixed": f, "still": st, "added": a })
            }
            "shortUrl" => json!(short_url(s(i, "u"), opt(i, "origin"))),
            "statusText" => json!(status_text(i.as_f64().unwrap())),
            "siteContacts" => site_contacts(&pages(i)).to_json(),
            "contactIssues" => json!(contact_issues(&site_contacts(&pages(i)), &official(&i["official"]))),
            "contactItems" => {
                let o = official(&i["official"]);
                json!(contact_items(&contact_issues(&site_contacts(&pages(i)), &o), &o, s(i, "origin")).into_iter().map(|(page, mut v)| {
                    v["page"] = json!(page);
                    v
                }).collect::<Vec<_>>())
            }
            "sameAddress" => json!(same_address(s(i, "official"), s(i, "shown"))),
            "parseAddress" => parse_address(i.as_str()).to_json(),
            "openingHours" => {
                let (h, u) = opening_hours(i.as_str());
                json!({ "hours": h, "unread": u })
            }
            "guessBusinessType" => json!(guess_business_type(i.as_str())),
            "typeLabel" => json!(type_label(i.as_str().unwrap())),
            "jsonLd" => {
                let a = &i["address"];
                let address = AddressParts { street_address: s(a, "streetAddress").into(), address_locality: s(a, "addressLocality").into(), address_region: s(a, "addressRegion").into(), postal_code: s(a, "postalCode").into(), address_country: s(a, "addressCountry").into() };
                let (hours, areas) = (strings(i.get("hours")), strings(i.get("areaServed")));
                let data = local_business_json_ld(&LocalBusinessInput { type_: s(i, "type"), name: s(i, "name"), url: opt(i, "url"), phone: opt(i, "phone"), email: opt(i, "email"), address: &address, hours: &hours, area_served: &areas });
                json!({ "data": data.to_value(), "script": json_ld_script(&data), "problems": validate_local_business(&data.to_value()) })
            }
            "validateLocalBusiness" => json!(validate_local_business(i)),
            "landingLinks" => json!(landing_links(i).into_iter().map(|(p, v)| json!({ "prop": p, "value": v })).collect::<Vec<_>>()),
            "replaceLinks" => {
                let swap: Vec<(String, String)> = i["swap"].as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect();
                let (data, changed) = replace_links(&i["data"], &swap);
                json!({ "data": data, "changed": changed })
            }
            "windows" => windows(ms(s(i, "now")), i["days"].as_f64().unwrap_or(28.0)),
            "comparePages" => json!(compare_pages(i["current"].as_array().unwrap(), i["previous"].as_array().unwrap(), i["minClicks"].as_f64().unwrap_or(1.0))),
            "totals" => totals(i.as_array().unwrap()).to_json(),
            "pct" => json!(i.as_array().unwrap().iter().map(|x| pct(x.as_f64().unwrap())).collect::<Vec<_>>()),
            "lostQueries" => json!(lost_queries(i["now"].as_array().unwrap(), i["before"].as_array().unwrap(), i["max"].as_u64().unwrap_or(5) as usize)),
            "loserFix" => loser_fix(&i["loser"], &i["audit"]),
            "checkTitles" => match check_titles(s(&i["raw"], "title"), s(&i["raw"], "description"), &i["input"]) {
                Ok((t, d)) => json!({ "ok": true, "title": t, "description": d }),
                Err(r) => json!({ "ok": false, "reasons": r }),
            },
            "templateTitles" => {
                let (t, d) = template_titles(i);
                json!({ "title": t, "description": d })
            }
            "fit" => json!(fit(s(i, "s"), i["max"].as_u64().unwrap() as usize)),
            "speedCandidates" => json!(speed_candidates(&pages(i), s(i, "site"), i["max"].as_u64().unwrap() as usize)),
            "speedBrief" => speed_brief(&i["report"], i.get("previous").filter(|p| !p.is_null())),
            "speedReport" => speed_report(s(i, "url"), i["performance"].as_f64().unwrap(), i["lcpMs"].as_f64().unwrap()),
            "parsePageSpeedReport" => parse_page_speed_report(&i["body"], s(i, "url")),
            "pickSearchSite" => json!(pick_search_site(&i["settings"], opt(i, "website"))),
            other => return common(other, i),
        })
    });
}

/// A site playbook through the job on a temporary cluster: state, items and briefs stored, the run done.
#[test]
fn a_site_playbook_runs_through_the_job() {
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::testkit::{workspace, Kit};
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "runs-site-job").await;
        // The job runs on the real clock: an audit from today is reused.
        let (svc, fake) = super::tests::fake_services(json!({ "site": { "audits": [{ "sample": { "finishedAt": crate::tasks::js::now_iso() } }] } }));
        let (ctx, _) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
        let (run, _, payload) = super::tests::queue_run(&kit, &ws, &user, "fix-slowest-mobile-page", json!({ "candidates": 2 })).await;
        super::playbook_run_with(&ctx, &payload, Some(svc)).await.unwrap();
        let r = super::tests::run_row(&kit, &run).await;
        assert_eq!(r["status"], "done");
        assert_eq!(r["state"]["steps"][1]["summary"], "Measured 2 pages; the slowest on phones is /services/teeth-whitening: 38 of 100, main content after 7.2 s.");
        assert_eq!(r["state"]["briefs"][0]["title"], "Speed up /services/teeth-whitening on phones");
        let items = kit.owner("select kind, label from public.playbook_run_items where run_id = $1::uuid", &[json!(run)]).await;
        assert_eq!(items, vec![json!({ "kind": "fix_brief", "label": "Speed up /services/teeth-whitening on phones" })]);
        assert_eq!(fake.world().get("site")["log"], json!(["speed:https://brightsmile.example/", "speed:https://brightsmile.example/services/teeth-whitening"]));
    });
}
