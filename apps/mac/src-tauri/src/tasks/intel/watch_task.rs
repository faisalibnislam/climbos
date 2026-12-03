//! The weekly watch's writes (apps/worker/src/tasks/watch-signals.ts recordWatch and recordTools, facts.ts
//! recordTechFact, tech-gaps.ts recordTechGaps): one company's page snapshots, hiring, tools and signals in one
//! transaction.
//!
//! The job posts' needs (job_needs.rs writeJobNeeds) and the infrastructure reading (infra.rs recordInfra) are
//! written here too; the reading side and the task loop are in snapshot.rs.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::engine::load_targets;
use super::infra::{record_infra, InfraTarget, Reading};
use super::job_needs::{job_posts, rule_job_needs, write_job_needs, JobNeeds, NeedsTarget};
use super::signals::{insert_signals, mark_checked, IntentContext, SignalDraft};
use super::tools::{closed_gaps, diff_tools, stack_tech, tech_gap_signals, tool_signals, version_signals, DetectedTool, Outdated, StoredTool, RULESET_VERSION, VERSION_SURE};
use super::watch::{hiring_signal, match_jobs, new_city_signals, page_change_signal, problem_match_signals, HiringSummary, Job, PageSnapshot};
use super::{cmp16, cut, jn, jn_opt, strings};
use crate::db::DbError;
use crate::js_re;
use super::words::num_or_text as num;
use crate::tasks::db::Tx;

/// A company the watch reads (public.signal_watch_targets).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct WatchTarget {
    pub workspace_id: String,
    pub company_id: String,
    pub website: String,
    pub domain: Option<String>,
    pub hiring: Option<HiringSummary>,
}

impl WatchTarget {
    pub fn from_json(v: &Value) -> WatchTarget {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        WatchTarget { workspace_id: s("workspace_id"), company_id: s("company_id"), website: s("website"), domain: v["domain"].as_str().map(str::to_string), hiring: HiringSummary::from_json(&v["hiring"]) }
    }
}

/// A site's snapshot: the address read and its pages.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SiteSnapshot {
    pub url: String,
    pub pages: Vec<PageSnapshot>,
}

/// What else the watch read for a company (watch-signals.ts WatchExtra).
#[derive(Default)]
pub struct WatchExtra<'a> {
    /// The board's roles, when read (matched against the workspace's offer, never stored).
    pub jobs: Option<Vec<Job>>,
    /// The home page's tools; None when the home page wasn't read.
    pub tools: Option<Vec<DetectedTool>>,
    /// The infrastructure reading, when the home page answered.
    pub infra: Option<Reading>,
    pub intent: Option<&'a IntentContext>,
    /// Each post's needs, read before the transaction (prepare_job_needs); without them the rules run here.
    pub needs: Option<Vec<JobNeeds>>,
}

/// The hiring read: Some(None) is "read, no board", None is "not read this time" (keep last week's summary).
pub type HiringRead = Option<Option<HiringSummary>>;

/// Writes one company's snapshots, hiring, tools and signals. Returns the signals added.
pub async fn record_watch(q: &Tx, t: &WatchTarget, snap: Option<&SiteSnapshot>, hiring: &HiringRead, extra: &WatchExtra<'_>) -> Result<Vec<SignalDraft>, DbError> {
    let ids = [json!(t.company_id), json!(t.workspace_id)];
    let prev = q.query("select kind, hash, content from public.company_page_snapshots where company_id = $1 and workspace_id = $2", &ids).await?;
    let Some(company) = q.row("select hiring from public.companies where id = $1 and workspace_id = $2", &ids).await? else { return Ok(vec![]) };
    let before = HiringSummary::from_json(&company["hiring"]);
    let empty = HashSet::new();
    let off = extra.intent.map(|i| &i.off).unwrap_or(&empty);
    let mut signals: Vec<SignalDraft> = Vec::new();
    for page in snap.map(|s| &s.pages[..]).unwrap_or(&[]) {
        let p = prev.iter().find(|p| p["kind"].as_str() == Some(&page.kind)).map(|p| (p["hash"].as_str().unwrap_or_default(), p["content"].as_str().unwrap_or_default()));
        if let Some(s) = page_change_signal(p, page) {
            signals.push(s);
        }
        q.query(
            "insert into public.company_page_snapshots (company_id, workspace_id, kind, url, hash, content, checked_at, changed_at)
       values ($1, $2, $3, $4, $5, $6, now(), null)
       on conflict (company_id, kind) do update set url = excluded.url, hash = excluded.hash, content = excluded.content, checked_at = now(),
         changed_at = case when company_page_snapshots.hash <> excluded.hash then now() else company_page_snapshots.changed_at end",
            &[json!(t.company_id), json!(t.workspace_id), json!(page.kind), json!(cut(&page.url, 2000)), json!(page.hash), json!(page.content)],
        )
        .await?;
    }
    if let Some(read) = hiring {
        if let Some(s) = hiring_signal(before.as_ref(), read.as_ref()) {
            signals.push(s);
        }
    }
    if let Some(Some(h)) = hiring {
        signals.extend(new_city_signals(before.as_ref(), Some(h)));
        if let (Some(jobs), Some(intent)) = (extra.jobs.as_ref().filter(|j| !j.is_empty()), extra.intent.filter(|i| !i.terms.is_empty())) {
            signals.extend(problem_match_signals(&match_jobs(jobs, &intent.terms), Some(h)));
        }
    }
    if let Some(tools) = &extra.tools {
        let url = snap.map(|s| s.url.as_str()).unwrap_or(&t.website);
        signals.extend(record_tools(q, t, tools, Some(url)).await?);
    }
    // feat/ai-profiles hook: job posts into needs (public facts and hiring-need signals).
    let ruled;
    let needs: &[JobNeeds] = match (&extra.needs, hiring, extra.jobs.as_ref().filter(|j| !j.is_empty())) {
        (Some(n), _, _) => n,
        (None, Some(Some(h)), Some(jobs)) => {
            ruled = rule_job_needs(&job_posts(jobs, &h.provider, &h.board_url), None);
            &ruled
        }
        _ => &[],
    };
    let mut added = if needs.is_empty() { Vec::new() } else { write_job_needs(q, &NeedsTarget::of(t), needs, off, None).await? };
    if let Some(reading) = &extra.infra {
        let it = InfraTarget { workspace_id: &t.workspace_id, company_id: &t.company_id, domain: t.domain.as_deref(), website: &t.website };
        signals.extend(record_infra(q, &it, reading.clone()).await?);
    }
    added.extend(insert_signals(q, &t.workspace_id, Some(&t.company_id), None, &signals, off).await?);
    if extra.tools.is_some() {
        added.extend(record_tech_gaps(q, &t.workspace_id, &t.company_id, off).await?);
    }
    match hiring {
        Some(h) => {
            q.query(
                "update public.companies set hiring = $3::jsonb, signals_checked_at = now() where id = $1 and workspace_id = $2",
                &[json!(t.company_id), json!(t.workspace_id), h.as_ref().map(|h| json!(h.to_json().to_string())).unwrap_or(Value::Null)],
            )
            .await?;
        }
        None => {
            q.query("update public.companies set signals_checked_at = now() where id = $1 and workspace_id = $2", &ids).await?;
        }
    }
    Ok(added)
}

/// Compares the home page's tools with the stored ones, saves the new state and returns the signals for what changed.
pub async fn record_tools(q: &Tx, t: &WatchTarget, tools: &[DetectedTool], url: Option<&str>) -> Result<Vec<SignalDraft>, DbError> {
    let ids = [json!(t.company_id), json!(t.workspace_id)];
    let stored: Vec<StoredTool> = q
        .query(
            "select name, grp, first_seen::text, last_seen::text, missing, removed_at::text, category, vendor, evidence, evidence_url, confidence, detected_by,
         grps, version, version_status, version_evidence, version_confidence
       from public.company_tools where company_id = $1 and workspace_id = $2 and detected_by in ('website', 'webappanalyzer')",
            &ids,
        )
        .await?
        .iter()
        .map(StoredTool::from_json)
        .collect();
    let check = q.row("select state from public.company_intent_checks where company_id = $1 and detector = 'tools'", &[json!(t.company_id)]).await?;
    // A new rule set (more fingerprints) sees tools the old one couldn't: this check is a baseline for starts.
    let baseline = check.as_ref().is_none_or(|c| c["state"]["rules"].as_str() != Some(RULESET_VERSION));
    // Tools DNS records or GitHub already showed: seen on the site for the first time, they aren't new to the company.
    let known: HashMap<String, String> = q
        .query(
            "select lower(name) as name, first_seen::text from public.company_tools where company_id = $1 and workspace_id = $2 and detected_by in ('dns', 'github') and removed_at is null",
            &ids,
        )
        .await?
        .iter()
        .map(|r| (r["name"].as_str().unwrap_or_default().to_string(), r["first_seen"].as_str().unwrap_or_default().to_string()))
        .collect();
    let at = crate::tasks::js::now_iso();
    let evidence_url = url.filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 2000));
    let change = diff_tools(&stored, tools, &at, baseline, evidence_url.as_deref(), &known);
    // Rows stored under an older spelling give way to climbOS's name.
    if !change.renamed.is_empty() {
        q.query(
            "delete from public.company_tools where company_id = $1 and workspace_id = $2 and name = any ($3::text[]) and detected_by in ('website', 'webappanalyzer')",
            &[json!(t.company_id), json!(t.workspace_id), json!(change.renamed)],
        )
        .await?;
    }
    let rows: Vec<Value> = change.rows.iter().map(row_json).collect();
    q.query(
        "insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, removed_at, category, vendor, evidence, evidence_url, confidence, detected_by,
       grps, version, version_status, version_evidence, version_confidence, version_seen_at)
     select $1, $2, x.name, x.grp, x.first_seen, x.last_seen, x.missing, x.removed_at, x.category, x.vendor, x.evidence, x.evidence_url, x.confidence, x.detected_by,
       x.grps, x.version, x.version_status, x.version_evidence, x.version_confidence, case when x.version is not null then now() end
     from jsonb_to_recordset($3::jsonb) as x(name text, grp text, first_seen timestamptz, last_seen timestamptz, missing smallint, removed_at timestamptz, category text, vendor text,
       evidence text, evidence_url text, confidence real, detected_by text, grps text[], version text, version_status text, version_evidence text, version_confidence real)
     on conflict (company_id, name) do update set grp = excluded.grp, first_seen = excluded.first_seen, last_seen = excluded.last_seen,
       missing = excluded.missing, removed_at = excluded.removed_at, category = excluded.category, vendor = excluded.vendor,
       evidence = excluded.evidence, evidence_url = excluded.evidence_url, confidence = excluded.confidence, detected_by = excluded.detected_by,
       grps = excluded.grps,
       version = coalesce(excluded.version, company_tools.version),
       version_status = case when excluded.version is not null then excluded.version_status else company_tools.version_status end,
       version_evidence = case when excluded.version is not null then excluded.version_evidence else company_tools.version_evidence end,
       version_confidence = case when excluded.version is not null then excluded.version_confidence else company_tools.version_confidence end,
       version_seen_at = case when excluded.version is not null then now() else company_tools.version_seen_at end
     where company_tools.detected_by in ('website', 'webappanalyzer') or excluded.removed_at is null",
        &[json!(t.company_id), json!(t.workspace_id), json!(Value::Array(rows).to_string())],
    )
    .await?;
    // companies.tech agrees with company_tools: tools seen now are listed, tools now gone aren't.
    q.query(
        "update public.companies c set tech = (
        select coalesce(jsonb_agg(e order by i), '[]'::jsonb) from jsonb_array_elements(c.tech) with ordinality as t0(e, i)
        where not exists (select 1 from public.company_tools t where t.company_id = c.id and lower(t.name) = lower(e ->> 'name') and t.removed_at is not null)
      ) || coalesce((
        select jsonb_agg(jsonb_build_object('name', x.name, 'category', x.category)) from jsonb_to_recordset($3::jsonb) as x(name text, category text)
        where not exists (select 1 from jsonb_array_elements(c.tech) e2 where lower(e2 ->> 'name') = lower(x.name))
      ), '[]'::jsonb),
      tech_read_at = now(), tech_pages = 1
     where c.id = $1 and c.workspace_id = $2 and jsonb_typeof(c.tech) = 'array'",
        &[json!(t.company_id), json!(t.workspace_id), json!(Value::Array(stack_tech(tools)).to_string())],
    )
    .await?;
    q.query("update public.companies set tech_read_at = now(), tech_pages = 1 where id = $1 and workspace_id = $2 and jsonb_typeof(tech) <> 'array'", &ids).await?;
    mark_checked(q, &t.workspace_id, &t.company_id, "tools", &json!({ "tools": tools.len(), "rules": RULESET_VERSION }), None).await?;
    // The scan also goes to the public facts store, once per change.
    record_tech_fact(q, t.domain.as_deref().or(Some(&t.website)), tools, evidence_url.as_deref()).await?;
    let mut out = tool_signals(&change, &at, url);
    out.extend(version_signals(&stored, &change.rows, &at, url));
    Ok(out)
}

/// One company_tools row as recordTools writes it (lengths capped, a version's details only with a version).
fn row_json(r: &StoredTool) -> Value {
    let has_version = r.version.as_deref().is_some_and(|v| !v.is_empty());
    let mut grps = r.grps.clone().unwrap_or_else(|| vec![r.grp.clone()]);
    grps.truncate(15);
    json!({
        "name": cut(&r.name, 120),
        "grp": r.grp,
        "first_seen": r.first_seen,
        "last_seen": r.last_seen,
        "missing": jn(r.missing),
        "removed_at": r.removed_at,
        "category": r.category.as_deref().map(|c| cut(c, 60)),
        "vendor": r.vendor.as_deref().map(|c| cut(c, 80)),
        "evidence": r.evidence.as_deref().map(|c| cut(c, 300)),
        "evidence_url": r.evidence_url,
        "confidence": jn_opt(r.confidence),
        "detected_by": if r.detected_by.as_deref() == Some("webappanalyzer") { "webappanalyzer" } else { "website" },
        "grps": grps,
        "version": r.version.as_deref().map(|c| cut(c, 40)),
        "version_status": if has_version { json!(r.version_status) } else { Value::Null },
        "version_evidence": if has_version { json!(r.version_evidence.as_deref().map(|c| cut(c, 300))) } else { Value::Null },
        "version_confidence": if has_version { jn_opt(r.version_confidence) } else { Value::Null },
    })
}

/// The tech fact's value: the tools, sorted by name, without per-scan evidence (facts.ts techFactValue).
pub fn tech_fact_value(tools: &[DetectedTool]) -> Value {
    let mut seen = HashSet::new();
    let mut list: Vec<(String, Value)> = Vec::new();
    for t in tools {
        let k = t.name.to_lowercase();
        if seen.insert(k.clone()) {
            list.push((k, json!({ "name": t.name, "group": t.group, "category": t.category, "vendor": t.vendor })));
        }
    }
    list.sort_by(|a, b| cmp16(&a.0, &b.0));
    json!({ "tools": list.into_iter().map(|(_, v)| v).collect::<Vec<_>>() })
}

/// Upserts a public fact if it changed, inside the caller's transaction without risking it (facts.ts
/// recordFactQuietly): any error rolls back to a savepoint and counts as "skipped".
#[allow(clippy::too_many_arguments)]
pub async fn record_fact_quietly(q: &Tx, subject: &str, kind: &str, value: &Value, source: &str, evidence_url: Option<&str>, observed_at: Option<&str>, confidence: Option<f64>, verification: &str, key: &str) -> Result<String, DbError> {
    q.query("savepoint climbos_fact", &[]).await?;
    let url = evidence_url.filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 2000));
    let r = q
        .row(
            "select case when public.fact_subject($1) is null then 'skipped'
            else public.fact_record($1, $2, $3::jsonb, $4, $5, coalesce($6::timestamptz, now()), $7::real, $8, $9) end as outcome",
            &[json!(subject), json!(kind), json!(value.to_string()), json!(source), json!(url), json!(observed_at), jn_opt(confidence), json!(verification), json!(key)],
        )
        .await;
    match r {
        Ok(row) => {
            q.query("release savepoint climbos_fact", &[]).await?;
            Ok(row.and_then(|r| r["outcome"].as_str().map(str::to_string)).unwrap_or_else(|| "skipped".into()))
        }
        Err(_) => {
            q.query("rollback to savepoint climbos_fact", &[]).await?;
            q.query("release savepoint climbos_fact", &[]).await?;
            Ok("skipped".into())
        }
    }
}

/// The tech scan's result as a public fact (alongside company_tools).
pub async fn record_tech_fact(q: &Tx, site: Option<&str>, tools: &[DetectedTool], url: Option<&str>) -> Result<String, DbError> {
    let Some(site) = site.filter(|s| !s.is_empty()) else { return Ok("skipped".into()) };
    let confidence = tools.iter().filter_map(|t| t.confidence).reduce(f64::min);
    record_fact_quietly(q, site, "tech", &tech_fact_value(tools), "website", url, None, confidence, "verified", "").await
}

/// Records the company's gap signals (those not yet recorded) and expires the closed ones. Returns the signals added.
pub async fn record_tech_gaps(q: &Tx, ws: &str, company_id: &str, off: &HashSet<String>) -> Result<Vec<SignalDraft>, DbError> {
    let ids = [json!(company_id), json!(ws)];
    let Some(c) = q.row("select tech_read_at::text, tech_pages, tech_groups, website from public.companies where id = $1 and workspace_id = $2", &ids).await? else { return Ok(vec![]) };
    let Some(read_at) = c["tech_read_at"].as_str().map(str::to_string) else { return Ok(vec![]) };
    let groups = strings(&c["tech_groups"]);
    let closed = closed_gaps(&groups);
    let outdated: Vec<Outdated> = q
        .query(
            "select name, version, version_status, version_evidence, version_confidence from public.company_tools
       where company_id = $1 and workspace_id = $2 and removed_at is null and version is not null
         and version_status in ('outdated', 'eol') and coalesce(version_confidence, 0) >= $3",
            &[json!(company_id), json!(ws), json!(VERSION_SURE)],
        )
        .await?
        .iter()
        .map(|o| Outdated {
            name: o["name"].as_str().unwrap_or_default().into(),
            version: o["version"].as_str().unwrap_or_default().into(),
            status: o["version_status"].as_str().unwrap_or_default().into(),
            why: None,
            evidence: o["version_evidence"].as_str().map(str::to_string),
            confidence: num(&o["version_confidence"]),
        })
        .collect();
    // A gap that has closed, or an outdated version no longer seen, stops counting.
    q.query("select set_config('climbos.signal_note', 'The site shows it now', true)", &[]).await?;
    let seen: Vec<Value> = outdated.iter().map(|o| json!({ "name": o.name, "version": o.version })).collect();
    q.query(
        "update public.company_signals s set status = 'expired'
     where s.company_id = $1 and s.workspace_id = $2 and s.kind = 'tool_change' and s.status = 'active' and s.detail ->> 'change' = 'gap'
       and ((s.detail ->> 'gap' = any ($3::text[]))
         or (s.detail ->> 'gap' = 'outdated' and not exists (
              select 1 from jsonb_to_recordset($4::jsonb) as o(name text, version text) where o.name = s.detail ->> 'tool' and o.version = s.detail ->> 'version')))",
        &[json!(company_id), json!(ws), json!(closed), json!(Value::Array(seen).to_string())],
    )
    .await?;
    q.query("select set_config('climbos.signal_note', '', true)", &[]).await?;
    if off.contains("tool_change") {
        return Ok(vec![]);
    }
    let offers = load_targets(q, ws).await?.offers;
    if offers.is_empty() {
        return Ok(vec![]);
    }
    let drafts = tech_gap_signals(Some(&read_at), num(&c["tech_pages"]), c["website"].as_str(), &groups, &outdated, &offers);
    insert_signals(q, ws, Some(company_id), None, &drafts, off).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::tasks::intel::signals::load_intent_context;
    use crate::tasks::intel::watch::{hash_basis, hash_text, summarise_jobs, AtsBoard};
    use crate::tasks::testkit::{workspace, Kit};

    fn tool(name: &str, group: &str, source: &str) -> DetectedTool {
        DetectedTool { name: name.into(), group: group.into(), source: source.into(), confidence: Some(0.8), ..Default::default() }
    }

    fn page(kind: &str, url: &str, text: &str) -> PageSnapshot {
        PageSnapshot { kind: kind.into(), url: url.into(), hash: hash_text(&hash_basis(kind, text)), content: text.into() }
    }

    #[test]
    fn records_one_companys_watch_once() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _user) = workspace(&kit, "watch").await;
            kit.owner("insert into public.workspace_offers (workspace_id, name, problems, signals) values ($1::uuid, 'Website care', '{site maintenance}', '{GA4 setup}')", &[json!(ws)]).await;
            kit.owner("insert into public.intent_settings (workspace_id, keywords) values ($1::uuid, '{payroll}') on conflict (workspace_id) do update set keywords = excluded.keywords", &[json!(ws)]).await;
            let last_week = json!({ "provider": "greenhouse", "board_url": "https://boards.greenhouse.io/acme", "open_roles": 1, "more": false, "departments": [], "titles": ["Engineer"], "locations": [], "cities": ["London"], "checked_at": "2026-11-20T04:29:00.000Z" });
            let co = kit
                .owner(
                    "insert into public.companies (workspace_id, name, website, domain, hiring, tech) values ($1::uuid, 'Acme', 'https://acme.test', 'acme.test', $2::jsonb, '[{\"name\":\"Drift\",\"category\":\"Live chat\"}]'::jsonb) returning id::text",
                    &[json!(ws), json!(last_week.to_string())],
                )
                .await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            let old_home = page("home", "https://acme.test/", "Welcome to Acme. We make payroll simple for small teams.");
            kit.owner(
                "insert into public.company_page_snapshots (company_id, workspace_id, kind, url, hash, content, checked_at) values ($1::uuid, $2::uuid, 'home', $3, $4, $5, now() - interval '7 days')",
                &[json!(co), json!(ws), json!(old_home.url), json!(old_home.hash), json!(old_home.content)],
            )
            .await;
            // Last week's tools: Drift (now gone for the second time) and the check under today's rules (not a baseline).
            kit.owner(
                "insert into public.company_tools (company_id, workspace_id, name, grp, first_seen, last_seen, missing, detected_by) values ($1::uuid, $2::uuid, 'Drift', 'chat', now() - interval '90 days', now() - interval '14 days', 1, 'website')
                 on conflict (company_id, name) do update set grp = excluded.grp, first_seen = excluded.first_seen, last_seen = excluded.last_seen, missing = 1, removed_at = null, detected_by = 'website'",
                &[json!(co), json!(ws)],
            )
            .await;
            kit.owner(
                "insert into public.company_intent_checks (company_id, workspace_id, detector, checked_at, state) values ($1::uuid, $2::uuid, 'tools', now() - interval '7 days', $3::jsonb)",
                &[json!(co), json!(ws), json!(json!({ "tools": 1, "rules": RULESET_VERSION }).to_string())],
            )
            .await;

            let target = WatchTarget { workspace_id: ws.clone(), company_id: co.clone(), website: "https://acme.test".into(), domain: Some("acme.test".into()), hiring: None };
            let snap = SiteSnapshot {
                url: "https://acme.test/".into(),
                pages: vec![
                    page("home", "https://acme.test/", "Welcome to Acme. We make payroll and pensions simple for small teams across Europe."),
                    page("pricing", "https://acme.test/pricing", "Plans from 10 a month"),
                ],
            };
            let jobs = vec![
                Job { title: "Payroll Specialist".into(), department: Some("Finance".into()), location: Some("Berlin".into()), ..Default::default() },
                Job { title: "Engineer".into(), location: Some("London".into()), ..Default::default() },
                Job { title: "Engineer II".into(), location: Some("Paris".into()), ..Default::default() },
                Job { title: "Sales".into(), location: Some("London".into()), ..Default::default() },
            ];
            let board = AtsBoard { provider: "greenhouse".into(), token: "acme".into(), url: "https://boards.greenhouse.io/acme".into(), ..Default::default() };
            let hiring = summarise_jobs(&jobs, &board, "2026-11-27T04:29:00.000Z", false, None);
            let tools = vec![tool("Intercom", "chat", "climbos"), tool("Meta Pixel", "ads", "webappanalyzer"), tool("jQuery", "other", "webappanalyzer")];

            let run = || async {
                let mut q = kit.db().as_service().await.unwrap();
                let intent = load_intent_context(&q, &ws).await.unwrap();
                let extra = WatchExtra { jobs: Some(jobs.clone()), tools: Some(tools.clone()), intent: Some(&intent), needs: Some(vec![]), ..Default::default() };
                let added = record_watch(&q, &target, Some(&snap), &Some(Some(hiring.clone())), &extra).await.unwrap();
                q.commit().await.unwrap();
                added
            };
            let added = run().await;
            let mut keys: Vec<String> = added.iter().map(|s| format!("{}:{}", s.kind, s.dedupe_key.clone().unwrap_or_default())).collect();
            keys.sort();
            let day = &crate::tasks::js::now_iso()[..10];
            let mut want = vec![
                "website_change:page:home:".to_string() + &snap.pages[0].hash[..16],
                "hiring:hiring:greenhouse:2026-11-27:4".into(),
                "expansion:jobs_city:berlin".into(),
                "expansion:jobs_city:paris".into(),
                "hiring:hiring_match:payroll:payroll specialist".into(),
                "tool_change:tool:replace:drift:intercom".into(),
                format!("advertising:ads:meta pixel:{day}"),
                "tool_change:tech:gap:analytics".into(),
            ];
            want.sort();
            assert_eq!(keys, want);

            let c = &kit.owner("select hiring, tech, tech_read_at is not null as read, tech_pages, signals_checked_at is not null as checked, tech_groups from public.companies where id = $1::uuid", &[json!(co)]).await[0];
            assert_eq!(c["hiring"]["open_roles"], json!(4));
            assert_eq!(c["hiring"]["cities"], json!(["London", "Berlin", "Paris"]));
            assert_eq!(c["tech"], json!([{ "name": "Intercom", "category": "Live chat" }, { "name": "Meta Pixel", "category": "Advertising" }, { "name": "jQuery", "category": "Other" }]));
            assert_eq!((c["read"].clone(), c["checked"].clone(), c["tech_pages"].clone()), (json!(true), json!(true), json!(1)));
            let rows = kit.owner("select name, missing, removed_at is not null as removed, detected_by, evidence_url from public.company_tools where company_id = $1::uuid order by name", &[json!(co)]).await;
            assert_eq!(rows.len(), 4);
            assert_eq!(rows[0]["name"], json!("Drift"));
            assert_eq!((rows[0]["missing"].clone(), rows[0]["removed"].clone()), (json!(2), json!(true)));
            assert_eq!(rows[2]["detected_by"], json!("webappanalyzer"));
            assert_eq!(rows[1]["evidence_url"], json!("https://acme.test/"));
            let snaps = kit.owner("select kind, changed_at is not null as changed from public.company_page_snapshots where company_id = $1::uuid order by kind", &[json!(co)]).await;
            assert_eq!(snaps, vec![json!({ "kind": "home", "changed": true }), json!({ "kind": "pricing", "changed": false })]);
            let fact = kit.owner("select value from public.public_facts where kind = 'tech'", &[]).await;
            assert_eq!(fact.len(), 1);
            assert_eq!(fact[0]["value"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect::<Vec<_>>(), vec!["Intercom", "jQuery", "Meta Pixel"]);
            let check = kit.owner("select state from public.company_intent_checks where company_id = $1::uuid and detector = 'tools'", &[json!(co)]).await;
            assert_eq!(check[0]["state"], json!({ "tools": 3, "rules": RULESET_VERSION }));

            // The same reading again: nothing is news twice.
            assert!(run().await.is_empty());
            let n = kit.owner("select count(*)::int as n from public.company_signals where company_id = $1::uuid", &[json!(co)]).await;
            assert_eq!(n[0]["n"], json!(8));

            // A page that wasn't read and no board this time: the company is still marked checked, hiring kept.
            let mut q = kit.db().as_service().await.unwrap();
            let none = record_watch(&q, &target, None, &None, &WatchExtra::default()).await.unwrap();
            q.commit().await.unwrap();
            assert!(none.is_empty());
            let c = &kit.owner("select hiring ->> 'open_roles' as n from public.companies where id = $1::uuid", &[json!(co)]).await[0];
            assert_eq!(c["n"], json!("4"));
        });
    }
}
