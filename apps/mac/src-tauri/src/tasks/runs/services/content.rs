//! RunServices for the content, ads, experiments and insights playbooks (apps/worker/src/playbook-services-content.ts):
//! the same tables and database functions the app uses (content_items and request_content_publish, feedback and
//! set_feedback_analysis, set_ad_spend_cap and set_my_notification_pref, landing_pages and request_page_publish,
//! experiments and request_experiment_start). Writes run as the person who started the run, so row-level security and
//! every function's own checks apply; reads of the run's own workspace use the service role with a workspace filter.
//!
//! Nothing here posts, spends or publishes: a post is a draft until its approval, a cap only limits spending, and a
//! page or experiment only asks for approval. The feedback analysis is @climbos/insights' analyseFeedback (themes
//! and sentiment, no AI), on the Livoform port's text and sentiment rules.

use serde_json::{json, Value};

use super::DbServices;
use crate::tasks::js;
use crate::tasks::runs::actions::content::{iso, parse_ms, questions_in, DAY_MS, SOCIAL_NETWORKS};
use crate::tasks::runs::actions::experiments::current_offer;
use crate::tasks::runs::schemas as sc;
use crate::tasks::runs::types::OnProgress;

/// Feedback the analysis reads: the last 12 months, newest first, like Customer insights (ANALYSIS_ROWS).
const ANALYSIS_ROWS: f64 = 5000.0;

// Rating first when there is one, else the stored sentiment.
const POSITIVE: &str = "(case when f.rating is not null and f.rating > 0 then f.rating >= 4 else coalesce(f.sentiment, 0) >= 0.05 end)";
const NEGATIVE: &str = "(case when f.rating is not null and f.rating > 0 then f.rating <= 2 else coalesce(f.sentiment, 0) <= -0.05 end)";

/// A timestamp as the database gives it ({"$date": …} or text), as ISO; null stays null.
pub fn ts(v: &Value) -> Value {
    let raw = match v {
        Value::Object(o) => o.get("$date").and_then(Value::as_str),
        Value::String(s) => Some(s.as_str()),
        _ => None,
    };
    match raw {
        Some(s) => json!(parse_ms(s).or_else(|| parse_ms(&s.replacen(' ', "T", 1).replace("+00", "Z"))).map(iso).unwrap_or_else(|| s.to_string())),
        None => Value::Null,
    }
}

fn number_or_null(v: Option<&Value>) -> Value {
    match v {
        None | Some(Value::Null) => Value::Null,
        Some(x) => sc::num(js::number(Some(x))),
    }
}

fn to_item(r: &Value) -> Value {
    json!({ "id": r["id"], "source": r["source"], "author": r["author"], "rating": number_or_null(r.get("rating")), "text": r["text"], "createdAt": ts(&r["created_at"]), "sentiment": number_or_null(r.get("sentiment")) })
}

/// feedbackQuery().
pub async fn feedback_query(s: &DbServices, f: &Value) -> Result<Vec<Value>, String> {
    let mut wh = vec!["f.workspace_id = $1".to_string()];
    let mut args = vec![json!(s.ws())];
    if let Some(ids) = f.get("ids").filter(|v| v.is_array()) {
        args.push(ids.clone());
        wh.push(format!("f.id = any(${}::uuid[])", args.len()));
    }
    if let Some(days) = f.get("days").and_then(Value::as_f64).filter(|d| *d != 0.0) {
        args.push(sc::num(days));
        wh.push(format!("f.created_at >= now() - make_interval(days => ${})", args.len()));
    }
    match sc::s(f, "kind") {
        "positive" => wh.push(POSITIVE.into()),
        "negative" => wh.push(NEGATIVE.into()),
        "reviews" => wh.push("f.source = 'review'".into()),
        _ => {}
    }
    args.push(sc::num(sc::n(f, "limit").clamp(1.0, ANALYSIS_ROWS).max(1.0)));
    let sql = format!("select f.id, f.source, f.author, f.rating, f.text, f.created_at, f.sentiment from public.feedback f where {} order by f.created_at desc, f.id limit ${}", wh.join(" and "), args.len());
    Ok(s.service_rows(&sql, &args).await?.iter().map(to_item).collect())
}

async fn feedback_stats(s: &DbServices) -> Result<Value, String> {
    let sql = format!(
        "select count(*)::integer as total, count(*) filter (where f.source = 'review')::integer as reviews,
         count(*) filter (where {POSITIVE})::integer as positive, count(*) filter (where {NEGATIVE})::integer as negative, max(f.created_at) as latest
       from public.feedback f where f.workspace_id = $1"
    );
    let r = s.service_rows(&sql, &[json!(s.ws())]).await?.into_iter().next().unwrap_or(Value::Null);
    Ok(json!({ "total": r["total"], "reviews": r["reviews"], "positive": r["positive"], "negative": r["negative"], "latest": ts(&r["latest"]) }))
}

async fn ads_overview(s: &DbServices) -> Result<Value, String> {
    let ws = json!(s.ws());
    let accounts = s
        .service_rows(
            "select a.id, a.platform::text as platform, a.name, a.currency, a.spend_synced_at, a.spend_sync_error,
         coalesce((select sum(s.spend_minor) from public.ad_account_daily_spend s where s.ad_account_id = a.id and s.date >= date_trunc('month', now())::date), 0) as month,
         coalesce((select sum(s.spend_minor) from public.ad_account_daily_spend s where s.ad_account_id = a.id and s.date >= current_date - 30), 0) as last30
       from public.ad_accounts a where a.workspace_id = $1 and a.status = 'active' order by a.created_at",
            std::slice::from_ref(&ws),
        )
        .await?;
    let cap = s.service_rows("select monthly_cap_minor, currency, spend_unknown_reason from public.ad_spend_caps where workspace_id = $1", std::slice::from_ref(&ws)).await?.into_iter().next();
    let live = s.service_rows("select currency, count(*)::integer as n, sum(daily_budget_minor) as daily from public.ad_campaign_drafts where workspace_id = $1 and status = 'live' group by currency", &[ws]).await?;
    let mut daily = serde_json::Map::new();
    for l in &live {
        daily.insert(sc::s(l, "currency").to_string(), sc::num(js::number(l.get("daily"))));
    }
    Ok(json!({
        "accounts": accounts.iter().map(|a| json!({
            "id": a["id"], "platform": a["platform"], "name": a["name"], "currency": a["currency"],
            "monthSpentMinor": sc::num(js::number(a.get("month"))), "last30Minor": sc::num(js::number(a.get("last30"))),
            "syncedAt": ts(&a["spend_synced_at"]), "syncError": a["spend_sync_error"],
        })).collect::<Vec<_>>(),
        "cap": cap.as_ref().map(|c| json!({ "minor": sc::num(js::number(c.get("monthly_cap_minor"))), "currency": c["currency"] })).unwrap_or(Value::Null),
        "live": { "count": live.iter().map(|l| js::number(l.get("n"))).sum::<f64>(), "dailyMinor": daily },
        "spendUnknown": cap.as_ref().map(|c| c["spend_unknown_reason"].clone()).unwrap_or(Value::Null),
    }))
}

/// landingPages(): the workspace's pages with their last 30 days, most visited first.
async fn landing_pages(s: &DbServices) -> Result<Vec<Value>, String> {
    let rows = s
        .service_rows(
            "select p.id, p.slug, p.title, p.status::text as status, p.data, p.seo_title, p.seo_description, p.theme_color,
         coalesce((select sum(v.views) from public.page_views v where v.page_id = p.id and v.day >= current_date - 30), 0)::integer as views,
         (select count(*) from public.page_submissions s where s.page_id = p.id and s.created_at >= now() - interval '30 days')::integer as responses
       from public.landing_pages p where p.workspace_id = $1 order by views desc, p.updated_at desc limit 50",
            &[json!(s.ws())],
        )
        .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "id": r["id"], "slug": r["slug"], "title": r["title"], "status": r["status"], "views": r["views"], "responses": r["responses"],
                "offer": current_offer(&r["data"]), "data": r["data"], "seoTitle": r["seo_title"], "seoDescription": r["seo_description"], "themeColor": r["theme_color"],
            })
        })
        .collect())
}

fn first_id(rows: Vec<Value>) -> Value {
    rows.into_iter().next().map(|r| r["id"].clone()).unwrap_or(Value::Null)
}

async fn insights_analyse(s: &DbServices, days: f64) -> Result<Value, String> {
    let all = feedback_query(s, &json!({ "kind": "all", "limit": ANALYSIS_ROWS, "days": 365 })).await?;
    if all.is_empty() {
        return Ok(json!({ "analysed": 0, "negative": 0, "themes": [], "questions": [] }));
    }
    let input: Vec<analysis::Input> = all.iter().map(|f| analysis::Input { id: sc::s(f, "id").into(), text: sc::s(f, "text").into(), rating: f["rating"].as_f64(), created_at: sc::s(f, "createdAt").into(), source: sc::opt(f, "source").map(String::from) }).collect();
    // Store the whole year's analysis the way Customer insights does, so its page matches.
    let year = analysis::analyse_feedback(&input);
    let rows: Vec<Value> = year.items.iter().map(|i| json!({ "id": i.id, "sentiment": sc::num(i.sentiment), "themes": i.themes })).collect();
    if !rows.is_empty() {
        s.user_rows("select public.set_feedback_analysis($1, $2::jsonb)", &[json!(s.ws()), json!(Value::Array(rows).to_string())]).await?;
    }
    let since = chrono::Utc::now().timestamp_millis() as f64 - days * DAY_MS;
    let recent: Vec<analysis::Input> = input.into_iter().filter(|f| parse_ms(&f.created_at).is_some_and(|t| t >= since)).collect();
    let a = analysis::analyse_feedback(&recent);
    let themes: Vec<Value> = a
        .themes
        .iter()
        .map(|t| {
            let mut quotes = t.quotes.clone();
            quotes.sort_by(|x, y| x.sentiment.partial_cmp(&y.sentiment).unwrap_or(std::cmp::Ordering::Equal));
            json!({
                "key": t.key, "label": t.label, "count": t.count, "negative": t.negative, "share": sc::num(t.share), "sentiment": sc::num(t.sentiment),
                "quotes": quotes.iter().map(|q| json!({ "id": q.id, "text": q.text })).collect::<Vec<_>>(),
            })
        })
        .collect();
    let texts: Vec<String> = recent.iter().map(|f| f.text.clone()).collect();
    Ok(json!({ "analysed": recent.len(), "negative": a.negative, "themes": themes, "questions": questions_in(&texts, 10) }))
}

pub async fn call(s: &DbServices, area: &str, verb: &str, args: Vec<Value>, _progress: Option<OnProgress>) -> Result<Value, String> {
    let a0 = args.first().cloned().unwrap_or(Value::Null);
    let a1 = args.get(1).cloned().unwrap_or(Value::Null);
    let ws = json!(s.ws());
    let user = json!(s.run.user_id);
    match (area, verb) {
        ("content", "channels") => {
            let rows = s.service_rows("select provider, status::text as status from public.connections where workspace_id = $1 and provider like 'social\\_%'", &[ws]).await?;
            let mut out: Vec<(String, &str)> = vec![];
            for r in &rows {
                let n = sc::s(r, "provider").get(7..).unwrap_or_default().to_string();
                let status = sc::s(r, "status");
                if !SOCIAL_NETWORKS.contains(&n.as_str()) || status == "revoked" {
                    continue;
                }
                match out.iter_mut().find(|(k, _)| *k == n) {
                    Some(e) if status == "connected" => e.1 = "connected",
                    Some(_) => {}
                    None => out.push((n, if status == "connected" { "connected" } else { "error" })),
                }
            }
            Ok(json!(out.into_iter().map(|(network, status)| json!({ "network": network, "status": status })).collect::<Vec<_>>()))
        }
        ("content", "timeZone") => Ok(s.service_rows("select time_zone from public.user_settings where user_id = $1", &[user]).await?.into_iter().next().map(|r| r["time_zone"].clone()).unwrap_or(Value::Null)),
        ("content", "taken") => {
            let rows = s.service_rows("select scheduled_at as at from public.content_items where workspace_id = $1 and status in ('idea', 'draft', 'scheduled') and scheduled_at >= $2 and scheduled_at < $3", &[ws, a0, a1]).await?;
            Ok(json!(rows.iter().map(|r| ts(&r["at"])).collect::<Vec<_>>()))
        }
        ("content", "create") => {
            let rows = s
                .user_rows(
                    "insert into public.content_items (workspace_id, title, body, kind, channels, channel_text, status, scheduled_at, created_by)
               values ($1, $2, $3, $4::public.content_kind, $5::text[], $6::jsonb, 'draft', $7, $8) returning id",
                    &[ws, json!(sc::slice(sc::s(&a0, "title"), 200)), json!(sc::slice(sc::s(&a0, "body"), 20000)), a0["kind"].clone(), a0["channels"].clone(), json!(a0["channelText"].to_string()), a0["scheduledAt"].clone(), user],
                )
                .await?;
            Ok(json!({ "id": first_id(rows) }))
        }
        ("content", "requestPublish") => Ok(json!({ "approvalId": first_id(s.user_rows("select public.request_content_publish($1) as id", &[a0]).await?) })),
        ("insights", "stats") => feedback_stats(s).await,
        ("insights", "feedback") => Ok(json!(feedback_query(s, &a0).await?)),
        ("insights", "analyse") => insights_analyse(s, a0.as_f64().unwrap_or(90.0)).await,
        ("ads", "overview") => ads_overview(s).await,
        ("ads", "setCap") => {
            let mut tx = s.user_tx().await?;
            let prev = tx.row("select monthly_cap_minor as minor, currency from public.ad_spend_caps where workspace_id = $1", std::slice::from_ref(&ws)).await.map_err(|e| e.message)?;
            tx.query("select public.set_ad_spend_cap($1, $2, $3)", &[ws, a0, a1]).await.map_err(|e| e.message)?;
            tx.commit().await.map_err(|e| e.message)?;
            Ok(json!({ "previous": prev.map(|p| json!({ "minor": sc::num(js::number(p.get("minor"))), "currency": p["currency"] })).unwrap_or(Value::Null) }))
        }
        ("ads", "alerts") => {
            let r = s.service_rows("select public.notification_wanted($1, 'ads.paused', 'email') as email, public.notification_wanted($1, 'ads.paused', 'push') as push", &[user]).await?.into_iter().next().unwrap_or(Value::Null);
            Ok(json!({ "email": r["email"] == true, "push": r["push"] == true }))
        }
        ("ads", "setAlerts") => {
            let mut tx = s.user_tx().await?;
            tx.query("select public.set_my_notification_pref('ads', 'email', $1)", &[a0["email"].clone()]).await.map_err(|e| e.message)?;
            tx.query("select public.set_my_notification_pref('ads', 'push', $1)", &[a0["push"].clone()]).await.map_err(|e| e.message)?;
            tx.commit().await.map_err(|e| e.message)?;
            Ok(Value::Null)
        }
        ("experiments", "pages") => Ok(json!(landing_pages(s).await?.iter().map(|p| json!({ "id": p["id"], "slug": p["slug"], "title": p["title"], "status": p["status"], "views": p["views"], "responses": p["responses"], "offer": p["offer"] })).collect::<Vec<_>>())),
        ("experiments", "page") => Ok(landing_pages(s).await?.into_iter().find(|p| p["id"] == a0).unwrap_or(Value::Null)),
        ("experiments", "pagePrefix") => {
            let slug = s.service_rows("select slug from public.workspaces where id = $1", &[ws]).await?.into_iter().next().map(|r| sc::s(&r, "slug").to_string()).unwrap_or_default();
            Ok(json!(format!("/p/{slug}")))
        }
        ("experiments", "createPage") => {
            let mut tx = s.user_tx().await?;
            let base = sc::slice(sc::s(&a0, "slug"), 56).trim_end_matches('-').to_string();
            let base = if base.is_empty() { "offer".to_string() } else { base };
            let taken: Vec<String> = tx.query("select slug from public.landing_pages where workspace_id = $1 and slug like $2", &[ws.clone(), json!(format!("{base}%"))]).await.map_err(|e| e.message)?.iter().map(|r| sc::s(r, "slug").to_string()).collect();
            let mut slug = base.clone();
            let mut n = 2;
            while taken.contains(&slug) && n < 100 {
                slug = format!("{base}-{n}");
                n += 1;
            }
            let theme = sc::s(&a0, "themeColor");
            let theme_ok = theme.len() == 7 && theme.starts_with('#') && theme[1..].chars().all(|c| c.is_ascii_hexdigit());
            let rows = tx
                .query(
                    "insert into public.landing_pages (workspace_id, slug, title, data, seo_title, seo_description, theme_color, created_by)
               values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8) returning id",
                    &[
                        ws,
                        json!(slug),
                        json!(sc::slice(sc::s(&a0, "title"), 120)),
                        json!(a0["data"].to_string()),
                        sc::opt(&a0, "seoTitle").map(|t| json!(sc::slice(t, 70))).unwrap_or(Value::Null),
                        sc::opt(&a0, "seoDescription").map(|t| json!(sc::slice(t, 200))).unwrap_or(Value::Null),
                        json!(if theme_ok { theme } else { "#2f3c29" }),
                        user,
                    ],
                )
                .await
                .map_err(|e| e.message)?;
            tx.commit().await.map_err(|e| e.message)?;
            Ok(json!({ "id": first_id(rows), "slug": slug }))
        }
        ("experiments", "requestPagePublish") => Ok(json!({ "approvalId": first_id(s.user_rows("select public.request_page_publish($1) as id", &[a0]).await?) })),
        ("experiments", "createExperiment") => {
            let rows = s
                .user_rows(
                    "insert into public.experiments (workspace_id, name, hypothesis, channel, metric_name, metric_kind, metric_direction, unit_name, variations,
                 baseline_value, mde, daily_units, planned_units_per_variation, planned_days, decision_rule, created_by)
               values ($1, $2, $3, 'website', $4, 'proportion', 'increase', $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13) returning id",
                    &[
                        ws,
                        a0["name"].clone(),
                        a0["hypothesis"].clone(),
                        a0["metricName"].clone(),
                        a0["unitName"].clone(),
                        json!(a0["variations"].to_string()),
                        a0["baselineValue"].clone(),
                        a0["mde"].clone(),
                        a0["dailyUnits"].clone(),
                        a0["plannedUnitsPerVariation"].clone(),
                        a0["plannedDays"].clone(),
                        a0["decisionRule"].clone(),
                        user,
                    ],
                )
                .await?;
            Ok(json!({ "id": first_id(rows) }))
        }
        ("experiments", "requestStart") => Ok(json!({ "approvalId": first_id(s.user_rows("select public.request_experiment_start($1) as id", &[a0]).await?) })),
        _ => Err(super::unknown(area, verb)),
    }
}

/// @climbos/insights analyseFeedback (feedback.ts and themes.ts themesOf/prepare/scoreKeys/pickQuotes), the parts a
/// run reads: the negative count, the themes with their quotes, and each item's theme keys.
pub mod analysis {
    use std::cmp::Ordering;

    use crate::tasks::js::locale_compare;
    use crate::tasks::livoform::insights::{candidates, feedback_sentiment, key_compare, label_of, normalise, overlaps, rating_score, round, score_words, sentences, squash, words};
    use crate::tasks::runs::actions::content::parse_ms;
    use crate::tasks::runs::schemas::{len16, slice, trim};

    pub struct Input {
        pub id: String,
        pub text: String,
        pub rating: Option<f64>,
        pub created_at: String,
        pub source: Option<String>,
    }

    struct Sentence {
        raw: String,
        keys: Vec<(String, Vec<String>)>,
        score: f64,
        has_hits: bool,
    }

    struct Doc {
        id: String,
        created_at: String,
        sentiment: f64,
        label: &'static str,
        rating: Option<f64>,
        sentences: Vec<Sentence>,
        tf: Vec<(String, usize)>,
    }

    impl Doc {
        fn has(&self, key: &str) -> bool {
            self.tf.iter().any(|(k, _)| k == key)
        }
    }

    #[derive(Clone)]
    pub struct Quote {
        pub id: String,
        pub text: String,
        pub sentiment: f64,
        created_at: String,
    }

    pub struct Theme {
        pub key: String,
        pub label: String,
        pub count: usize,
        pub share: f64,
        pub score: f64,
        pub sentiment: f64,
        pub negative: usize,
        pub quotes: Vec<Quote>,
    }

    pub struct Item {
        pub id: String,
        pub sentiment: f64,
        pub themes: Vec<String>,
    }

    pub struct Analysis {
        pub negative: usize,
        pub themes: Vec<Theme>,
        pub items: Vec<Item>,
    }

    fn push_all(list: &mut Vec<(String, Vec<String>)>, k: String, v: Vec<String>) {
        match list.iter_mut().find(|(x, _)| *x == k) {
            Some((_, l)) => l.extend(v),
            None => list.push((k, v)),
        }
    }

    /// themes.ts `prepare`.
    fn prepare(item: &Input) -> Doc {
        let (value, label, _) = feedback_sentiment(&item.text, item.rating);
        let mut tf: Vec<(String, usize)> = vec![];
        let sents = sentences(&item.text)
            .into_iter()
            .map(|raw| {
                let tokens = words(&normalise(&raw));
                let mut keys: Vec<(String, Vec<String>)> = vec![];
                for clause in raw.split([',', ':', '(', ')', '[', ']', '"', '\u{201C}', '\u{201D}']) {
                    for (k, v) in candidates(&words(&normalise(clause))) {
                        push_all(&mut keys, k, v);
                    }
                }
                let (score, hits) = score_words(&tokens);
                for (k, v) in &keys {
                    match tf.iter_mut().find(|(x, _)| x == k) {
                        Some((_, c)) => *c += v.len(),
                        None => tf.push((k.clone(), v.len())),
                    }
                }
                Sentence { raw, keys, score, has_hits: !hits.is_empty() }
            })
            .collect();
        let rating = item.rating.filter(|r| r.is_finite()).map(rating_score);
        Doc { id: item.id.clone(), created_at: item.created_at.clone(), sentiment: value, label, rating, sentences: sents, tf }
    }

    struct Scored {
        key: String,
        df: usize,
        score: f64,
        label: String,
    }

    fn score_keys(docs: &[Doc]) -> Vec<Scored> {
        let n = docs.len() as f64;
        let mut df: Vec<(String, usize, usize)> = vec![];
        let mut surfaces: Vec<(String, Vec<(String, usize)>)> = vec![];
        for d in docs {
            for (k, c) in &d.tf {
                match df.iter_mut().find(|(x, _, _)| x == k) {
                    Some(e) => {
                        e.1 += 1;
                        e.2 += c;
                    }
                    None => df.push((k.clone(), 1, *c)),
                }
            }
            for s in &d.sentences {
                for (k, list) in &s.keys {
                    let idx = match surfaces.iter().position(|(x, _)| x == k) {
                        Some(i) => i,
                        None => {
                            surfaces.push((k.clone(), vec![]));
                            surfaces.len() - 1
                        }
                    };
                    for w in list {
                        let forms = &mut surfaces[idx].1;
                        match forms.iter_mut().find(|(x, _)| x == w) {
                            Some(e) => e.1 += 1,
                            None => forms.push((w.clone(), 1)),
                        }
                    }
                }
            }
        }
        df.into_iter()
            .map(|(key, d, tf_sum)| {
                let idf = ((1.0 + n) / (1.0 + d as f64)).ln() + 1.0;
                let mut forms = surfaces.iter().find(|(x, _)| *x == key).map(|(_, f)| f.clone()).unwrap_or_default();
                forms.sort_by_key(|f| std::cmp::Reverse(f.1));
                let label = forms.first().map(|f| f.0.clone()).unwrap_or_else(|| key.clone());
                let weight = 1.0 + 0.25 * (key.split(' ').count() as f64 - 1.0);
                Scored { score: round(tf_sum as f64 * idf * weight, 4), key, df: d, label }
            })
            .collect()
    }

    fn mention_sentiment(d: &Doc, key: &str) -> f64 {
        let hit: Vec<&Sentence> = d.sentences.iter().filter(|s| s.keys.iter().any(|(k, _)| k == key)).collect();
        if hit.is_empty() {
            return d.sentiment;
        }
        if !hit.iter().any(|s| s.has_hits) {
            return d.rating.unwrap_or(0.0);
        }
        squash(hit.iter().map(|s| s.score).sum())
    }

    fn clip(s: &str, max: usize) -> String {
        if len16(s) <= max {
            s.to_string()
        } else {
            format!("{}…", slice(s, max - 1).trim_end_matches(crate::tasks::runs::schemas::is_js_space))
        }
    }

    fn by_time(a: &Quote, b: &Quote) -> Ordering {
        let (ta, tb) = (parse_ms(&a.created_at).unwrap_or(f64::NAN), parse_ms(&b.created_at).unwrap_or(f64::NAN));
        let d = tb - ta;
        if d > 0.0 {
            Ordering::Greater
        } else if d < 0.0 {
            Ordering::Less
        } else {
            locale_compare(&a.id, &b.id)
        }
    }

    fn pick_quotes(docs: &[&Doc], key: &str, count: usize, max_len: usize) -> Vec<Quote> {
        let mut all: Vec<Quote> = docs
            .iter()
            .filter_map(|d| d.sentences.iter().find(|s| s.keys.iter().any(|(k, _)| k == key)).map(|s| Quote { id: d.id.clone(), text: clip(&s.raw, max_len), sentiment: mention_sentiment(d, key), created_at: d.created_at.clone() }))
            .collect();
        all.sort_by(by_time);
        let mut picked: Vec<usize> = vec![];
        let mut neg: Option<usize> = None;
        let mut pos: Option<usize> = None;
        for (i, q) in all.iter().enumerate() {
            if q.sentiment <= -0.05 && neg.is_none_or(|m| q.sentiment < all[m].sentiment) {
                neg = Some(i);
            }
            if q.sentiment >= 0.05 && pos.is_none_or(|m| q.sentiment > all[m].sentiment) {
                pos = Some(i);
            }
        }
        let mut take = |i: Option<usize>| {
            if let Some(i) = i {
                if picked.len() < count && !picked.contains(&i) {
                    picked.push(i);
                }
            }
        };
        take(neg);
        take(pos);
        for i in 0..all.len() {
            take(Some(i));
        }
        let mut out: Vec<Quote> = picked.into_iter().map(|i| all[i].clone()).collect();
        out.sort_by(by_time);
        out
    }

    /// analyseFeedback(items) with the default options (12 themes, 2 mentions, 3 quotes of 280 characters).
    pub fn analyse_feedback(items: &[Input]) -> Analysis {
        let docs: Vec<Doc> = items.iter().filter(|i| !trim(&i.text).is_empty() && parse_ms(&i.created_at).is_some()).map(prepare).collect();
        let scored: Vec<Scored> = score_keys(&docs).into_iter().filter(|s| s.df >= 2).collect();
        let mut ranked: Vec<&Scored> = scored.iter().filter(|k| !scored.iter().any(|l| len16(&l.key) > len16(&k.key) && overlaps(&l.key, &k.key) && l.df as f64 >= 0.8 * k.df as f64)).collect();
        ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal).then(b.df.cmp(&a.df)).then_with(|| key_compare(&a.key, &b.key)));
        let mut chosen: Vec<&Scored> = vec![];
        for c in ranked {
            if chosen.len() >= 12 {
                break;
            }
            if chosen.iter().any(|x| overlaps(&x.key, &c.key)) {
                continue;
            }
            chosen.push(c);
        }
        let themes: Vec<Theme> = chosen
            .iter()
            .map(|s| {
                let members: Vec<&Doc> = docs.iter().filter(|d| d.has(&s.key)).collect();
                let scores: Vec<f64> = members.iter().map(|d| mention_sentiment(d, &s.key)).collect();
                Theme {
                    key: s.key.clone(),
                    label: s.label.clone(),
                    count: members.len(),
                    share: if docs.is_empty() { 0.0 } else { round(members.len() as f64 / docs.len() as f64, 4) },
                    score: s.score,
                    sentiment: if scores.is_empty() { 0.0 } else { round(scores.iter().sum::<f64>() / scores.len() as f64, 4) },
                    negative: scores.iter().filter(|x| label_of(**x) == "negative").count(),
                    quotes: pick_quotes(&members, &s.key, 3, 280),
                }
            })
            .collect();
        let items = docs.iter().map(|d| Item { id: d.id.clone(), sentiment: d.sentiment, themes: themes.iter().filter(|t| d.has(&t.key)).take(5).map(|t| t.key.clone()).collect() }).collect();
        Analysis { negative: docs.iter().filter(|d| d.label == "negative").count(), themes, items }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{json, Value};

    use super::super::testing::{services, FakeAi};
    use super::call;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::testkit::{workspace, Kit};

    #[test]
    fn content_insights_ads_and_experiments_on_the_database() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "runs-content").await;
            kit.owner("insert into public.team_members (user_id, role) values ($1::uuid, 'owner') on conflict do nothing", &[json!(user)]).await;
            kit.owner("insert into public.workspace_members (workspace_id, user_id, role) values ($1::uuid, $2::uuid, 'owner') on conflict do nothing", &[json!(ws), json!(user)]).await;
            let (ctx, _) = kit.ctx("playbook_run", FakeHttp::status(404), &[]);
            let s = services(&ctx, &ws, &user, "00000000-0000-4000-8000-000000000001", Arc::new(FakeAi(Box::new(|_, _| json!({ "ok": false, "reason": "no AI" })))), None);
            let c = |area: &'static str, verb: &'static str, args: Vec<Value>| {
                let s = s.clone();
                async move { call(&s, area, verb, args, None).await }
            };
            for (provider, status) in [("social_linkedin", "connected"), ("social_x", "revoked"), ("social_facebook", "error"), ("gmail", "connected")] {
                kit.owner("insert into public.connections (workspace_id, provider, status, external_id) values ($1::uuid, $2, $3::public.connection_status, $2)", &[json!(ws), json!(provider), json!(status)]).await;
            }
            kit.owner("insert into public.user_settings (user_id, time_zone) values ($1::uuid, 'America/Chicago') on conflict (user_id) do update set time_zone = excluded.time_zone", &[json!(user)]).await;
            for (text, rating, days) in [("The waiting room was full and the waiting went on for an hour.", 2, 3), ("Long waiting again, nobody told us anything. Do you open on Saturdays?", 1, 5), ("Lovely staff and quick appointment.", 5, 400)] {
                kit.owner("insert into public.feedback (workspace_id, source, author, rating, text, created_at) values ($1::uuid, 'review', 'Ann Lee', $2, $3, now() - make_interval(days => $4))", &[json!(ws), json!(rating), json!(text), json!(days)]).await;
            }

            // Content: connected accounts, the zone, a draft and its approval; nothing is posted.
            let channels = c("content", "channels", vec![]).await.unwrap();
            let mut got: Vec<(String, String)> = channels.as_array().unwrap().iter().map(|x| (x["network"].as_str().unwrap().into(), x["status"].as_str().unwrap().into())).collect();
            got.sort();
            assert_eq!(got, vec![("facebook".to_string(), "error".to_string()), ("linkedin".into(), "connected".into())]);
            assert_eq!(c("content", "timeZone", vec![]).await.unwrap(), json!("America/Chicago"));
            let at = crate::tasks::js::iso(chrono::Utc::now().timestamp_millis() as f64 + 3.0 * 86_400_000.0);
            let made = c("content", "create", vec![json!({ "title": "About whitening", "body": "Plain answer.", "kind": "social", "channels": ["linkedin"], "channelText": {}, "scheduledAt": at })]).await.unwrap();
            let post = made["id"].as_str().unwrap().to_string();
            let from = crate::tasks::js::now_iso();
            let to = crate::tasks::js::iso(chrono::Utc::now().timestamp_millis() as f64 + 30.0 * 86_400_000.0);
            assert_eq!(c("content", "taken", vec![json!(from), json!(to)]).await.unwrap().as_array().unwrap().len(), 1);
            let approval = c("content", "requestPublish", vec![json!(post)]).await.unwrap();
            assert!(approval["approvalId"].is_string());
            let row = kit.owner("select status::text as status, published_at from public.content_items where id = $1::uuid", &[json!(post)]).await.remove(0);
            assert_ne!(row["status"], "published");

            // Insights: the year's feedback, stats, and the analysis stored the way Customer insights does.
            let neg = c("insights", "feedback", vec![json!({ "kind": "negative", "limit": 10, "days": 365 })]).await.unwrap();
            assert_eq!(neg.as_array().unwrap().len(), 2);
            assert_eq!(neg[0]["rating"], json!(2));
            let stats = c("insights", "stats", vec![]).await.unwrap();
            assert_eq!((stats["total"].clone(), stats["reviews"].clone(), stats["negative"].clone()), (json!(3), json!(3), json!(2)));
            let a = c("insights", "analyse", vec![json!(90)]).await.unwrap();
            assert_eq!(a["analysed"], json!(2));
            assert_eq!(a["themes"][0]["key"], "waiting");
            assert_eq!(a["questions"], json!(["Do you open on Saturdays?"]));
            let themed = kit.owner("select count(*)::integer as n from public.feedback where workspace_id = $1::uuid and 'waiting' = any(themes)", &[json!(ws)]).await;
            assert_eq!(themed[0]["n"], json!(2));

            // Ads: the owner sets the cap (no spend anywhere), then the alerts.
            let o = c("ads", "overview", vec![]).await.unwrap();
            assert_eq!(o["cap"], Value::Null);
            assert_eq!(c("ads", "setCap", vec![json!(45000), json!("GBP")]).await.unwrap(), json!({ "previous": null }));
            assert_eq!(c("ads", "setCap", vec![json!(30000), json!("GBP")]).await.unwrap(), json!({ "previous": { "minor": 45000, "currency": "GBP" } }));
            assert_eq!(c("ads", "overview", vec![]).await.unwrap()["cap"], json!({ "minor": 30000, "currency": "GBP" }));
            c("ads", "setAlerts", vec![json!({ "email": true, "push": true })]).await.unwrap();
            assert_eq!(c("ads", "alerts", vec![]).await.unwrap(), json!({ "email": true, "push": true }));

            // Experiments: pages (a taken slug gets a number), the offer read back, approvals asked.
            assert_eq!(c("experiments", "pagePrefix", vec![]).await.unwrap(), json!("/p/runs-content"));
            let data = json!({ "root": { "props": {} }, "content": [{ "type": "Hero", "props": { "subheadline": "Book a visit", "primaryLabel": "Get a quote" } }] });
            let p1 = c("experiments", "createPage", vec![json!({ "slug": "home", "title": "Home", "data": data, "themeColor": "#1f5f8b", "seoTitle": "Home", "seoDescription": null })]).await.unwrap();
            let p2 = c("experiments", "createPage", vec![json!({ "slug": "home", "title": "Home (offer test)", "data": data, "themeColor": "bad", "seoTitle": null, "seoDescription": null })]).await.unwrap();
            assert_eq!((p1["slug"].clone(), p2["slug"].clone()), (json!("home"), json!("home-2")));
            let page = c("experiments", "page", vec![p1["id"].clone()]).await.unwrap();
            assert_eq!(page["offer"], json!("Book a visit · Get a quote"));
            assert_eq!(c("experiments", "pages", vec![]).await.unwrap().as_array().unwrap().len(), 2);
            assert!(c("experiments", "requestPagePublish", vec![p2["id"].clone()]).await.unwrap()["approvalId"].is_string());
            let e = c(
                "experiments",
                "createExperiment",
                vec![json!({ "name": "Offer test: Free", "hypothesis": "Leading with free gets more enquiries.", "metricName": "enquiries", "unitName": "visitors", "variations": [{ "key": "control", "name": "Current", "weight": 0.5 }, { "key": "offer", "name": "Offer", "weight": 0.5 }], "baselineValue": null, "mde": null, "dailyUnits": null, "plannedUnitsPerVariation": null, "plannedDays": null, "decisionRule": "Run for at least 14 days." })],
            )
            .await
            .unwrap();
            assert!(c("experiments", "requestStart", vec![e["id"].clone()]).await.unwrap()["approvalId"].is_string());
            let live = kit.owner("select count(*)::integer as n from public.landing_pages where workspace_id = $1::uuid and status = 'published'", &[json!(ws)]).await;
            assert_eq!(live[0]["n"], json!(0));
        });
    }
}
