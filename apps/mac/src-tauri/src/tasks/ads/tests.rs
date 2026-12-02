//! Parity with @climbos/ads (fixtures/ads.json) and the three tasks on a temporary native cluster. No test reaches a
//! real ad account: every platform answer comes from a fake, and nothing launches without the approval rows.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::super::http::fake::FakeHttp;
use super::super::http::{HttpError, HttpResponse};
use super::super::testkit::{workspace, Kit};
use super::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/ads.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("no {name} in ads.json"))
}

fn ms(iso: &str) -> f64 {
    parse_ms(iso).unwrap()
}

fn plan_of(p: &Value) -> Plan {
    Plan {
        name: p["name"].as_str().unwrap().into(),
        objective: p["objective"].as_str().unwrap().into(),
        audience: p["audience"].clone(),
        creatives: p["creatives"].as_array().unwrap().clone(),
        landing_url: p["landingUrl"].as_str().unwrap().into(),
        url_tags: p["urlTags"].as_str().map(String::from),
        daily_budget_minor: p["dailyBudgetMinor"].as_f64().unwrap(),
        lifetime_cap_minor: p["lifetimeCapMinor"].as_f64().unwrap(),
        currency: p["currency"].as_str().unwrap().into(),
        start_ms: ms(p["startAt"].as_str().unwrap()),
        end_ms: ms(p["endAt"].as_str().unwrap()),
    }
}

#[test]
fn rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "planGuard") {
        let i = &c["in"];
        let campaigns: Vec<rules::GuardCampaign> = i["campaigns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| rules::GuardCampaign {
                id: g["id"].as_str().unwrap().into(),
                platform: g["platform"].as_str().unwrap().into(),
                lifetime_cap_minor: g["lifetimeCapMinor"].as_f64().unwrap(),
                daily_budget_minor: g["dailyBudgetMinor"].as_f64().unwrap(),
                spent_minor: g["spentMinor"].as_f64().unwrap(),
                currency: g["currency"].as_str().unwrap().into(),
                end_at: g["endAt"].as_str().map(ms),
            })
            .collect();
        let cap = i["monthlyCap"].as_object().map(|m| (m["minor"].as_f64().unwrap(), m["currency"].as_str().unwrap()));
        let got: Vec<Value> = rules::plan_guard(&campaigns, cap, i["monthSpentMinor"].as_f64().unwrap(), ms(i["now"].as_str().unwrap()))
            .into_iter()
            .map(|a| json!({ "id": a.id, "reason": a.reason, "message": a.message }))
            .collect();
        assert_eq!(Value::Array(got), c["out"], "planGuard {i}");
    }
    for c in cases(&f, "formatMoney") {
        assert_eq!(json!(rules::format_money(c["in"][0].as_f64().unwrap(), c["in"][1].as_str().unwrap())), c["out"], "formatMoney {}", c["in"]);
    }
    for c in cases(&f, "metaTargeting") {
        // Byte for byte (Meta gets it as JSON text in a form field) in the dry-run calls below.
        assert_eq!(rules::meta_targeting(&c["in"]).to_value(), c["out"], "metaTargeting {}", c["in"]);
    }
    for c in cases(&f, "metaObjective") {
        let got = match rules::meta_objective(c["in"][0].as_str().unwrap(), c["in"][1].as_str()) {
            Ok((o, g, p)) => {
                let mut v = json!({ "objective": o, "optimization_goal": g });
                if let Some(p) = p {
                    v["promoted_object"] = Value::Object(p.into_iter().map(|(k, v)| (k, json!(v))).collect());
                }
                v
            }
            Err(e) => json!({ "error": e }),
        };
        assert_eq!(got, c["out"], "metaObjective {}", c["in"]);
    }
    for c in cases(&f, "metaSpendCap") {
        let got = rules::meta_spend_cap(c["in"][0].as_f64().unwrap(), c["in"][1].as_str().unwrap()).map(rules::jnum).unwrap_or(Value::Null);
        assert_eq!(got, c["out"], "metaSpendCap {}", c["in"]);
    }
    for c in cases(&f, "metaInsightRows") {
        let got: Vec<Value> = rules::meta_insight_rows(c["in"]["rows"].as_array().unwrap(), c["in"]["currency"].as_str().unwrap()).iter().map(|d| d.to_json()).collect();
        assert_eq!(Value::Array(got), c["out"]);
    }
    for c in cases(&f, "googleInsightRows") {
        let got: Vec<Value> = rules::google_insight_rows(c["in"]["rows"].as_array().unwrap(), c["in"]["currency"].as_str().unwrap()).iter().map(|d| d.to_json()).collect();
        assert_eq!(Value::Array(got), c["out"]);
    }
    for c in cases(&f, "campaignDaysToFacts") {
        let days: Vec<rules::CampaignDay> = c["in"]["days"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| rules::CampaignDay {
                date: d["date"].as_str().unwrap().into(),
                campaign_id: d["campaignId"].as_str().unwrap().into(),
                spend_minor: d["spendMinor"].as_f64().unwrap(),
                impressions: d["impressions"].as_f64().unwrap(),
                clicks: d["clicks"].as_f64().unwrap(),
                conversions: d["conversions"].as_f64().unwrap(),
                revenue: d["revenue"].as_f64().unwrap(),
            })
            .collect();
        assert_eq!(Value::Array(rules::campaign_days_to_facts(&days, c["in"]["currency"].as_str().unwrap())), c["out"]);
    }
    for c in cases(&f, "redactString") {
        assert_eq!(json!(rules::redact_string(c["in"].as_str().unwrap())), c["out"], "redactString {}", c["in"]);
    }
    for c in cases(&f, "redactMetaToken") {
        assert_eq!(json!(rules::redact_meta_token(c["in"][0].as_str().unwrap(), c["in"][1].as_str())), c["out"], "redactMetaToken {}", c["in"]);
    }
}

#[test]
fn dry_run_calls_match_the_typescript() {
    let f = fixture();
    tauri::async_runtime::block_on(async {
        for c in cases(&f, "dryRunCalls") {
            let i = &c["in"];
            let account = Account::from(&i["account"]);
            let rec = Arc::new(Recorder::default());
            let fake = Platform::for_account(&account, "dry-run", rec.clone(), "dry-run", None).unwrap();
            let r = async {
                if i["resume"] == json!(true) {
                    fake.enable(&i["ids"]).await
                } else {
                    let (_, ids) = fake.launch_paused(&plan_of(&i["plan"]), &account).await?;
                    fake.enable(&ids).await
                }
            }
            .await;
            let got = json!({ "calls": rec.calls(), "error": r.err().map(|e| e.message) });
            assert_eq!(got, c["out"], "dry run for {}", i["account"]["platform"]);
        }
    });
}

// ---------------------------------------------------------------- the tasks on a database

fn ok(v: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: v.to_string().into_bytes() })
}

const KEY: &str = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";

struct Seed {
    ws: String,
    account: String,
    campaign: String,
}

/// A workspace with a Meta ad account (GBP), a monthly cap, and one campaign approved by its owner.
async fn seed(kit: &Kit, slug: &str, connected: bool, cap: bool) -> Seed {
    let (ws, uid) = workspace(kit, slug).await;
    let conn = if connected {
        let key = crate::api::secrets::parse_key(KEY).unwrap();
        let sealed = crate::api::secrets::seal(&json!({ "access_token": "EAAtesttoken1234567890abcdef", "expires_at": "2099-01-01T00:00:00.000Z" }).to_string(), &key, None).unwrap();
        let r = kit
            .owner("insert into public.connections (workspace_id, provider, external_id, secret_ciphertext) values ($1::uuid, 'meta_ads', 'meta-1', $2) returning id::text", &[json!(ws), json!(sealed)])
            .await;
        json!(r[0]["id"])
    } else {
        Value::Null
    };
    let acct = kit
        .owner(
            "insert into public.ad_accounts (workspace_id, platform, external_account_id, name, currency, settings, connection_id)
             values ($1::uuid, 'meta', '1234567890', 'Acme ads', 'GBP', '{\"page_id\": \"777\"}', $2::uuid) returning id::text",
            &[json!(ws), conn],
        )
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    if cap {
        kit.owner("insert into public.ad_spend_caps (workspace_id, monthly_cap_minor, currency) values ($1::uuid, 500000, 'GBP')", &[json!(ws)]).await;
    }
    let campaign = kit
        .owner(
            "insert into public.ad_campaign_drafts (workspace_id, ad_account_id, name, objective, audience, creatives, landing_url, currency, daily_budget_minor, lifetime_cap_minor, start_at, end_at, created_by)
             values ($1::uuid, $2::uuid, 'Spring sale', 'traffic', '{\"countries\": [\"GB\"]}', '[{\"headlines\": [\"Run\"], \"descriptions\": [\"Fast\"], \"primaryTexts\": [\"Go\"]}]',
               'https://shop.example.test/', 'GBP', 2500, 20000, now() - interval '1 day', now() + interval '30 days', $3::uuid) returning id::text",
            &[json!(ws), json!(acct), json!(uid)],
        )
        .await[0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    approve(kit, &ws, &campaign).await;
    Seed { ws, account: acct, campaign }
}

async fn approve(kit: &Kit, ws: &str, campaign: &str) {
    kit.owner_script(&format!(
        "with a as (insert into public.approvals (workspace_id, kind, title, payload, payload_hash, status, decided_at)
           select d.workspace_id, 'ads.launch', 'Launch', jsonb_build_object('campaign_id', d.id, 'daily_budget_minor', d.daily_budget_minor, 'lifetime_cap_minor', d.lifetime_cap_minor),
                  public.ad_campaign_hash(d), 'approved', now()
           from public.ad_campaign_drafts d where d.id = '{campaign}' and d.workspace_id = '{ws}' returning id)
         update public.ad_campaign_drafts set approval_id = (select id from a), status = 'approved' where id = '{campaign}'"
    ))
    .await;
}

async fn campaign_row(kit: &Kit, id: &str) -> Value {
    kit.owner(
        "select status::text, platform_campaign_id, platform_ids, last_error, launch_token is not null as claimed, launch_hold, last_dry_run is not null as dry, spent_minor, pause_reason from public.ad_campaign_drafts where id = $1::uuid",
        &[json!(id)],
    )
    .await
    .remove(0)
}

/// A Meta Graph API that answers every create with a new id and records the forms.
fn meta_fake(fail_on: Option<&'static str>) -> Arc<FakeHttp> {
    let n = Arc::new(Mutex::new(0));
    FakeHttp::new(move |r| {
        let mut k = n.lock().unwrap();
        *k += 1;
        if let Some(edge) = fail_on {
            if r.url.contains(edge) {
                return Ok(HttpResponse { status: 400, headers: vec![], body: json!({ "error": { "message": "Invalid parameter EAAtesttoken1234567890abcdef", "code": 100 } }).to_string().into_bytes() });
            }
        }
        if r.url.contains("/insights") {
            return ok(json!({ "data": [{ "date_start": js::iso(now_ms())[..10], "campaign_id": "c-1", "spend": "12.34", "impressions": "100", "clicks": "5" }] }));
        }
        ok(json!({ "id": format!("m{}", *k), "success": true }))
    })
}

fn form_of(body: &[u8]) -> Vec<(String, String)> {
    url::form_urlencoded::parse(body).into_owned().collect()
}

#[test]
fn launch_dry_runs_without_credentials_and_goes_live_with_them() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        // No connection: a dry run records the calls and leaves the campaign approved.
        let s = seed(&kit, "ads-dry", false, true).await;
        let (ctx, log) = kit.ctx("ads_launch", FakeHttp::status(500), &[]);
        let deps = Deps { now_ms: None, ..Deps::from_ctx(&ctx) };
        run_launch(&ctx, &deps, &json!({})).await.unwrap();
        let row = campaign_row(&kit, &s.campaign).await;
        assert_eq!((row["status"].as_str(), row["dry"].as_bool()), (Some("approved"), Some(true)), "{row}");
        let dry = kit.owner("select last_dry_run, last_error from public.ad_campaign_drafts where id = $1::uuid", &[json!(s.campaign)]).await.remove(0);
        let calls = &dry["last_dry_run"]["calls"];
        assert_eq!(calls.as_array().map(Vec::len), Some(7), "campaign, ad set, creative, ad, then three switched on: {dry}");
        assert_eq!(dry["last_dry_run"]["note"], json!("Dry run: No connected ad account (only details typed in). Nothing was sent."));
        assert_eq!(calls[0]["url"], json!("https://graph.facebook.com/v27.0/act_1234567890/campaigns"));
        assert!(calls[0]["body"].get("access_token").is_none());
        assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info ads_launch: ads launch dry run")), "{:?}", log.lock().unwrap());
        // A second run doesn't record it again.
        let (ctx, _) = kit.ctx("ads_launch", FakeHttp::status(500), &[]);
        run_launch(&ctx, &deps, &json!({})).await.unwrap();

        // With a sealed Meta token: claimed, made paused, ids recorded, switched on, live.
        let s = seed(&kit, "ads-live", true, true).await;
        let http = meta_fake(None);
        let (ctx, log) = kit.ctx("ads_launch", http.clone(), &[("CONNECTIONS_KEY", KEY), ("META_APP_SECRET", "app-secret")]);
        run_launch(&ctx, &Deps::from_ctx(&ctx), &json!({ "campaign_id": s.campaign })).await.unwrap();
        let row = campaign_row(&kit, &s.campaign).await;
        assert_eq!(row["status"], json!("live"), "{row} {:?}", log.lock().unwrap());
        assert_eq!(row["claimed"], json!(false));
        let pid = row["platform_campaign_id"].as_str().unwrap().to_string();
        assert_eq!(row["platform_ids"]["campaignId"], json!(pid));
        assert_eq!(row["platform_ids"]["partial"], Value::Null);
        assert!(row["platform_ids"]["plan_hash"].as_str().is_some_and(|h| h.len() == 64));
        let reqs = http.requests();
        let forms: Vec<Vec<(String, String)>> = reqs.iter().map(|r| form_of(&r.body)).collect();
        let field = |i: usize, k: &str| forms[i].iter().find(|(kk, _)| kk == k).map(|(_, v)| v.clone());
        assert_eq!(field(0, "status").as_deref(), Some("PAUSED"));
        assert_eq!(field(0, "access_token").as_deref(), Some("EAAtesttoken1234567890abcdef"));
        let proof = hex::encode(super::super::crypto::hmac_sha256(b"app-secret", b"EAAtesttoken1234567890abcdef"));
        assert!(reqs[0].url.ends_with(&format!("?appsecret_proof={proof}")), "{}", reqs[0].url);
        // Switched on last: ads, ad set, campaign.
        let last: Vec<Option<String>> = (reqs.len() - 3..reqs.len()).map(|i| field(i, "status")).collect();
        assert_eq!(last, vec![Some("ACTIVE".into()); 3]);
        assert!(reqs[reqs.len() - 1].url.contains(&format!("/{pid}?")));
        assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info ads_launch: ads campaign live")));
        // Nothing runs twice: a live campaign isn't due.
        let before = http.requests().len();
        run_launch(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        assert_eq!(http.requests().len(), before);
    });
}

#[test]
fn launch_holds_a_half_made_campaign_and_skips_without_approval() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        // The ad set fails after the campaign was made: ids recorded, the campaign paused there, held for a person.
        let s = seed(&kit, "ads-half", true, true).await;
        let http = meta_fake(Some("/adsets"));
        let (ctx, _) = kit.ctx("ads_launch", http.clone(), &[("CONNECTIONS_KEY", KEY)]);
        run_launch(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        let row = campaign_row(&kit, &s.campaign).await;
        let hold = row["launch_hold"].as_str().unwrap_or_default().to_string();
        assert!(hold.starts_with("climbOS couldn't finish creating this campaign on Meta (Invalid parameter [redacted])."), "{row}");
        assert!(hold.contains("It paused campaign m1 on Meta."), "{hold}");
        assert_eq!(row["platform_campaign_id"], json!("m1"));
        assert_eq!(row["platform_ids"]["partial"]["campaignId"], json!("m1"));
        let last = http.requests().pop().unwrap();
        assert!(last.url.ends_with("/m1") && form_of(&last.body).contains(&("status".into(), "PAUSED".into())));

        // The approval no longer matches (the budget rose after it): nothing is sent.
        let s = seed(&kit, "ads-unapproved", true, true).await;
        kit.owner("update public.approvals set payload = jsonb_set(payload, '{daily_budget_minor}', '1000') where workspace_id = $1::uuid", &[json!(s.ws)]).await;
        let http = meta_fake(None);
        let (ctx, log) = kit.ctx("ads_launch", http.clone(), &[("CONNECTIONS_KEY", KEY)]);
        run_launch(&ctx, &Deps::from_ctx(&ctx), &json!({ "campaign_id": s.campaign })).await.unwrap();
        assert!(http.requests().is_empty());
        assert!(log.lock().unwrap().iter().any(|l| l.contains("approval no longer matches; not launching")), "{:?}", log.lock().unwrap());
        let _ = s.account;
    });
}

#[test]
fn sync_records_spend_and_facts_and_guard_pauses() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let s = seed(&kit, "ads-sync", true, true).await;
        let http = meta_fake(None);
        let (ctx, _) = kit.ctx("ads_launch", http.clone(), &[("CONNECTIONS_KEY", KEY)]);
        run_launch(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        let pid = campaign_row(&kit, &s.campaign).await["platform_campaign_id"].as_str().unwrap().to_string();
        // Insights report the campaign as "c-1"; make that the campaign's id on the platform.
        kit.owner("update public.ad_campaign_drafts set platform_campaign_id = 'c-1' where id = $1::uuid", &[json!(s.campaign)]).await;
        let _ = pid;

        let (ctx, log) = kit.ctx("ads_sync", http.clone(), &[("CONNECTIONS_KEY", KEY)]);
        run_sync(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        let spend = kit.owner("select count(*)::int as days, sum(spend_minor)::int as total from public.ad_account_daily_spend where ad_account_id = $1::uuid", &[json!(s.account)]).await;
        assert_eq!(spend[0], json!({ "days": 7, "total": 1234 }), "{:?}", log.lock().unwrap());
        assert_eq!(campaign_row(&kit, &s.campaign).await["spent_minor"], json!(1234));
        let facts = kit.owner("select metric, dimension, value::text from public.daily_facts where workspace_id = $1::uuid and source = 'meta_ads' order by metric, dimension", &[json!(s.ws)]).await;
        assert_eq!(facts.len(), 6, "{facts:?}");
        assert!(facts.contains(&json!({ "metric": "ad_spend", "dimension": "", "value": "12.34" })));
        assert!(facts.contains(&json!({ "metric": "impressions", "dimension": "campaign:c-1", "value": "100" })));
        let gets: Vec<_> = http.requests().into_iter().filter(|r| r.method == "GET").collect();
        assert_eq!(gets.len(), 2, "recent days, then the managed campaigns' lifetime");
        assert!(gets[1].url.contains("filtering="));

        // The guard: spent near its cap, so the next day could pass it: paused there and recorded.
        kit.owner("update public.ad_campaign_drafts set spent_minor = 19000 where id = $1::uuid", &[json!(s.campaign)]).await;
        let (ctx, log) = kit.ctx("ads_guard", http.clone(), &[("CONNECTIONS_KEY", KEY)]);
        run_guard(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        let row = campaign_row(&kit, &s.campaign).await;
        assert_eq!(row["status"], json!("paused"), "{row} {:?}", log.lock().unwrap());
        assert_eq!(row["pause_reason"], json!("Spent £190.00 of its £200.00 cap; another day could go over."));
        let last = http.requests().pop().unwrap();
        assert!(last.url.ends_with("/c-1") && form_of(&last.body).contains(&("status".into(), "PAUSED".into())));

        // No monthly cap and no platform campaign yet: a requested pause is recorded without a platform call.
        let s2 = seed(&kit, "ads-guard-req", false, false).await;
        kit.owner("update public.ad_campaign_drafts set pause_requested_at = now() where id = $1::uuid", &[json!(s2.campaign)]).await;
        let before = http.requests().len();
        run_guard(&ctx, &Deps::from_ctx(&ctx), &json!({})).await.unwrap();
        assert_eq!(http.requests().len(), before);
        let row = campaign_row(&kit, &s2.campaign).await;
        assert_eq!(row["pause_reason"], json!("Paused on request."), "{row}");
    });
}
