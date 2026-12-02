//! Companies grouped by topic, and look-alikes (apps/worker/src/tasks/topics.ts), on the Mac that runs the
//! background jobs:
//!
//!   1. embed: companies whose text changed get an e5 vector, a page at a time, kept as int8 in
//!      company_embeddings; companies left with too little text lose theirs.
//!   2. group: a full rebuild (first time, weekly, after 20% growth, or Regroup now) centres the vectors per
//!      language, finds each company's nearest neighbours (models/knn.rs), joins them by average linkage, names
//!      each group by its terms (and Qwen when "topic_labels" is on), links it to an intent industry and keeps group
//!      ids that barely changed. Between rebuilds, new companies join the nearest group within its radius.
//!   3. look-alikes: with "Similar to your customers" on and 2+ example customers, every company's closest
//!      customer is stored and fit scores are refreshed where the points changed.
//!
//! Kinds: `topic_refresh` (hourly cron) and `topic_rebuild` (a job request: Regroup now). Without this Mac's e5
//! (switch "topic_groups") nothing happens and topic_state.note says why.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock, RwLock};

use serde_json::{json, Value};

use super::engine::{company_profile_sql, load_targets, load_topics, lookalike_sql};
use super::fit::{lookalike_points, read_lookalike, score_stored_company};
use super::topic_groups::*;
use super::topics::topic_passage;
use super::{cut, jn, round, strings, text_of, thousands};
use crate::api::BoxFuture;
use crate::tasks::db::num;
use crate::tasks::request::{run_request, Progress, ReqError};
use crate::tasks::{TaskCtx, TaskError, TaskFuture};

const PAGE: i64 = 1000;
const EMBED_BATCH: usize = 64;
const LABELS_PER_RUN: usize = 40;
const RESCORE_PAGE: usize = 250;
const WRITE_CHUNK: usize = 1000;
/// Small workspaces use the plain exact search (knnExact's float rounding); bigger ones the shell's.
const EXACT_KNN_MAX: usize = 200;

// ---------------------------------------------------------------- this Mac's models

/// This Mac's models for grouping (worker-deps.ts topics): e5 with switch "topic_groups", Qwen names with
/// "topic_labels". None when off, paused or not installed.
pub trait TopicModels: Send + Sync {
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>>;
    /// Qwen's checked name for a group.
    fn label(&self, terms: Vec<String>, examples: Vec<String>) -> BoxFuture<Option<String>>;
}

static PORT: RwLock<Option<Arc<dyn TopicModels>>> = RwLock::new(None);

/// Tests set their own; None goes back to this Mac's models.
pub fn set_topic_models(port: Option<Arc<dyn TopicModels>>) {
    *PORT.write().unwrap_or_else(|e| e.into_inner()) = port;
}

/// None without the models manager (the TypeScript's missing `deps.embed`).
fn topic_models() -> Option<Arc<dyn TopicModels>> {
    if let Some(p) = PORT.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return Some(p);
    }
    static APP: OnceLock<Arc<dyn TopicModels>> = OnceLock::new();
    crate::native_models::manager()?;
    Some(APP.get_or_init(|| Arc::new(AppModels)).clone())
}

struct AppModels;

async fn ready(switch: &str) -> Option<Arc<crate::models::manager::service::Service>> {
    let svc = crate::native_models::manager()?.d.service.clone();
    if !svc.switches().await.get(switch).copied().unwrap_or(false) || svc.paused_because().is_some() {
        return None;
    }
    Some(svc)
}

impl TopicModels for AppModels {
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
        Box::pin(async move {
            if texts.is_empty() {
                return None;
            }
            let svc = ready("topic_groups").await?;
            let m = svc.entry("e5-small").filter(|m| svc.installed(m))?;
            let file = |p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(&m, f));
            let params = json!({ "onnx": file("model.onnx")?, "tokenizer": file("tokenizer.json")?, "texts": texts });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.embed", &params, &|_| {})).await.ok()?.ok()?;
            serde_json::from_value(out.get("vectors")?.clone()).ok()
        })
    }

    fn label(&self, terms: Vec<String>, examples: Vec<String>) -> BoxFuture<Option<String>> {
        Box::pin(async move {
            if terms.is_empty() {
                return None;
            }
            let svc = ready("topic_labels").await?;
            let tier = svc.tier();
            let m = svc.for_tier_entries(&tier).into_iter().find(|m| m.kind == "llm" && svc.installed(m))?;
            let gguf = m.files.iter().find(|f| f.path == "model.gguf").map(|f| svc.path(&m, f))?;
            let params = json!({ "gguf": gguf, "prompt": group_label_prompt(&terms, &examples), "schema": group_label_schema(), "maxTokens": 40 });
            let out = tokio::task::spawn_blocking(move || crate::models::handle("models.generate_json", &params, &|_| {})).await.ok()?.ok()?;
            check_group_label(&out.get("json")?["label"], &terms)
        })
    }
}

// ---------------------------------------------------------------- reading

fn db_err(e: crate::db::DbError) -> TaskError {
    TaskError(e.message)
}

fn hex(v: &[i8]) -> String {
    v.iter().map(|b| format!("{:02x}", *b as u8)).collect()
}

struct CompanyText {
    id: String,
    name: String,
    text: Option<String>,
    hash: Option<String>,
}

async fn company_page(ctx: &TaskCtx, ws: &str, after: Option<&str>) -> Result<Vec<CompanyText>, TaskError> {
    let rows = ctx
        .db
        .service_rows(
            "select c.id, c.name, c.category, c.facts -> 'industry' ->> 'value' as industry,
         coalesce(c.profile #>> '{fields,summary,items,0,value}', c.enrichment -> 'summary' ->> 'value') as summary,
         nullif(concat_ws('. ', (select string_agg(x ->> 'value', ', ') from jsonb_array_elements(case when jsonb_typeof(c.profile #> '{fields,sells,items}') = 'array' then c.profile #> '{fields,sells,items}' end) x),
           c.enrichment -> 'site_text' ->> 'value'), '') as site_text, e.text_hash
       from public.companies c left join public.company_embeddings e on e.company_id = c.id
       where c.workspace_id = $1 and ($2::uuid is null or c.id > $2::uuid)
       order by c.id limit $3",
            &[json!(ws), json!(after), json!(PAGE)],
        )
        .await?;
    let s = |r: &Value, k: &str| r[k].as_str().map(str::to_string);
    Ok(rows
        .iter()
        .map(|r| CompanyText {
            id: text_of(&r["id"]).unwrap_or_default(),
            name: s(r, "name").unwrap_or_default(),
            text: company_topic_text(&TopicSource { category: s(r, "category"), industry: s(r, "industry"), summary: s(r, "summary"), site_text: s(r, "site_text") }),
            hash: s(r, "text_hash"),
        })
        .collect())
}

async fn set_note(ctx: &TaskCtx, ws: &str, note: Option<&str>) -> Result<(), TaskError> {
    ctx.db
        .service_rows(
            "insert into public.topic_state (workspace_id, note, updated_at) values ($1, $2, now())
       on conflict (workspace_id) do update set note = excluded.note, updated_at = now()",
            &[json!(ws), json!(note)],
        )
        .await?;
    Ok(())
}

#[derive(Debug, Default)]
pub struct EmbedResult {
    pub embedded: u64,
    pub removed: u64,
    pub checked: u64,
    pub stopped_early: Option<String>,
}

/// Step 1: embed new and changed companies, a page at a time, until done or out of time.
pub async fn embed_companies(ctx: &TaskCtx, models: &dyn TopicModels, ws: &str, deadline: f64, progress: &Progress) -> Result<EmbedResult, TaskError> {
    let mut out = EmbedResult::default();
    let mut after: Option<String> = None;
    loop {
        if ctx.stopping() {
            out.stopped_early = Some("The app is closing.".into());
            return Ok(out);
        }
        let page = company_page(ctx, ws, after.as_deref()).await?;
        let Some(last) = page.last() else { break };
        after = Some(last.id.clone());
        out.checked += page.len() as u64;
        let mut pending: Vec<(&str, &str, String)> = Vec::new();
        let mut gone: Vec<&str> = Vec::new();
        for c in &page {
            let Some(text) = &c.text else {
                if c.hash.is_some() {
                    gone.push(&c.id);
                }
                continue;
            };
            let hash = topic_text_hash(text);
            if Some(&hash) != c.hash.as_ref() {
                pending.push((&c.id, text, hash));
            }
        }
        if !gone.is_empty() {
            let mut q = ctx.db.as_service().await?;
            q.query("delete from public.company_embeddings where workspace_id = $1 and company_id = any($2::uuid[])", &[json!(ws), json!(gone)]).await?;
            q.query("delete from public.company_topics where workspace_id = $1 and company_id = any($2::uuid[])", &[json!(ws), json!(gone)]).await?;
            q.commit().await?;
            out.removed += gone.len() as u64;
        }
        for batch in pending.chunks(EMBED_BATCH) {
            if super::now_ms() > deadline {
                out.stopped_early = Some("Out of time for this run; the rest follow in the next.".into());
                return Ok(out);
            }
            if ctx.stopping() {
                out.stopped_early = Some("The app is closing.".into());
                return Ok(out);
            }
            let Some(vectors) = models.embed(batch.iter().map(|b| topic_query(b.1)).collect()).await.filter(|v| v.len() == batch.len()) else {
                out.stopped_early = Some("The local model is off, not installed, or waiting (battery or memory).".into());
                return Ok(out);
            };
            let rows: Vec<Value> = batch.iter().zip(&vectors).map(|(b, v)| json!({ "id": b.0, "h": b.2, "l": text_language(b.1), "v": hex(&quantize(v)) })).collect();
            ctx.db
                .service_rows(
                    "insert into public.company_embeddings (company_id, workspace_id, text_hash, lang, vector, embedded_at)
             select x.id, $1, x.h, x.l, decode(x.v, 'hex'), now()
             from jsonb_to_recordset($2::jsonb) as x(id uuid, h text, l text, v text)
             join public.companies c on c.id = x.id and c.workspace_id = $1
             on conflict (company_id) do update set text_hash = excluded.text_hash, lang = excluded.lang, vector = excluded.vector, embedded_at = excluded.embedded_at",
                    &[json!(ws), json!(Value::Array(rows).to_string())],
                )
                .await?;
            out.embedded += batch.len() as u64;
            progress.report("Reading what each company does", Some(&format!("{} companies read by the local model", thousands(out.embedded as f64))), None);
        }
        if (page.len() as i64) < PAGE {
            break;
        }
    }
    Ok(out)
}

struct Loaded {
    ids: Vec<String>,
    langs: Vec<String>,
    data: Vec<i8>,
}

/// Every vector in the workspace, in company id order.
async fn load_vectors(ctx: &TaskCtx, ws: &str) -> Result<Loaded, TaskError> {
    let mut l = Loaded { ids: vec![], langs: vec![], data: vec![] };
    let mut after: Option<String> = None;
    loop {
        let rows = ctx
            .db
            .service_rows(
                "select company_id, lang, vector from public.company_embeddings where workspace_id = $1 and ($2::uuid is null or company_id > $2::uuid) order by company_id limit 10000",
                &[json!(ws), json!(after)],
            )
            .await?;
        for r in &rows {
            let Some(v) = from_bytea(&r["vector"]).filter(|v| v.len() == TOPIC_DIMS) else { continue };
            l.ids.push(text_of(&r["company_id"]).unwrap_or_default());
            l.langs.push(r["lang"].as_str().unwrap_or("").to_string());
            l.data.extend_from_slice(&v);
        }
        if rows.len() < 10000 {
            break;
        }
        after = rows.last().and_then(|r| text_of(&r["company_id"]));
    }
    Ok(l)
}

struct State {
    built_at: Option<f64>,
    built_companies: f64,
    means: Value,
}

async fn load_state(ctx: &TaskCtx, ws: &str) -> Result<Option<State>, TaskError> {
    let row = ctx.db.service_row("select built_at::text as built_at, built_companies, means from public.topic_state where workspace_id = $1", &[json!(ws)]).await?;
    Ok(row.map(|r| State { built_at: r["built_at"].as_str().and_then(super::date_parse), built_companies: num(&r, "built_companies"), means: r["means"].clone() }))
}

struct WriteState<'a> {
    built: usize,
    grouped: usize,
    clusters: usize,
    means: &'a CentreMeans,
    note: Option<&'a str>,
    params: Option<Value>,
}

async fn write_state(ctx: &TaskCtx, ws: &str, s: WriteState<'_>) -> Result<(), TaskError> {
    ctx.db
        .service_rows(
            "insert into public.topic_state (workspace_id, built_at, built_companies, grouped, clusters, means, params, note, updated_at)
       values ($1, now(), $2, $3, $4, $5::jsonb, coalesce($6::jsonb, '{}'), $7, now())
       on conflict (workspace_id) do update set built_at = now(), built_companies = excluded.built_companies, grouped = excluded.grouped,
         clusters = excluded.clusters, means = excluded.means, params = topic_state.params || excluded.params, note = excluded.note, updated_at = now()",
            &[json!(ws), json!(s.built), json!(s.grouped), json!(s.clusters), json!(means_to_json(s.means).to_string()), s.params.map(|p| json!(p.to_string())).unwrap_or(Value::Null), json!(s.note)],
        )
        .await?;
    Ok(())
}

/// Each row's nearest neighbours: the exact plain search for small workspaces, the shell's for the rest.
fn neighbours(data: &[i8], n: usize) -> Knn {
    if n <= EXACT_KNN_MAX {
        return knn_exact(data, TOPIC_DIMS, K);
    }
    let (idx, score) = crate::models::knn::knn(data, TOPIC_DIMS, K, crate::models::knn::default_threads());
    Knn { k: K, idx, score }
}

#[derive(Debug, Default)]
pub struct Rebuilt {
    pub companies: usize,
    pub groups: usize,
    pub grouped: usize,
    pub ms: serde_json::Map<String, Value>,
}

/// Step 2: the full grouping.
pub async fn rebuild_groups(ctx: &TaskCtx, models: &dyn TopicModels, ws: &str, progress: &Progress) -> Result<Rebuilt, TaskError> {
    let mut ms = serde_json::Map::new();
    let mut t = super::now_ms();
    let mut lap = |k: &str, ms: &mut serde_json::Map<String, Value>| {
        let now = super::now_ms();
        ms.insert(k.into(), jn(now - t));
        t = now;
    };
    progress.report("Grouping companies by topic", Some("loading what each company does"), None);
    let v = load_vectors(ctx, ws).await?;
    let n = v.ids.len();
    lap("load", &mut ms);
    let means = centre_means(&v.data, TOPIC_DIMS, &v.langs);
    let centred = centre_by(&v.data, TOPIC_DIMS, &v.langs, &means);
    lap("centre", &mut ms);
    if n < MIN_CLUSTER_SIZE {
        let note = if n > 0 { "Too few companies with enough website text to group yet." } else { "No company has enough website text to group yet." };
        write_state(ctx, ws, WriteState { built: n, grouped: 0, clusters: 0, means: &means, note: Some(note), params: None }).await?;
        let mut q = ctx.db.as_service().await?;
        q.query("delete from public.company_topics where workspace_id = $1", &[json!(ws)]).await?;
        q.query("delete from public.topic_clusters where workspace_id = $1", &[json!(ws)]).await?;
        q.commit().await?;
        return Ok(Rebuilt { companies: n, ms, ..Default::default() });
    }
    progress.report("Grouping companies by topic", Some(&format!("finding each of {} companies' nearest neighbours", thousands(n as f64))), None);
    let knn = {
        let c = centred.clone();
        tokio::task::spawn_blocking(move || neighbours(&c, n)).await.map_err(|e| TaskError(e.to_string()))?
    };
    lap("knn", &mut ms);
    if ctx.stopping() {
        return Err(TaskError("The app is closing.".into()));
    }
    progress.report("Grouping companies by topic", Some("joining similar companies"), None);
    let min_size = min_cluster_size_for(n);
    let (labels, groups, fit) = {
        let c = centred.clone();
        tokio::task::spawn_blocking(move || {
            let (labels, clusters) = cluster_vectors(&c, TOPIC_DIMS, &knn, min_size);
            let (groups, fit) = describe_groups(&c, TOPIC_DIMS, &labels, clusters);
            (labels, groups, fit)
        })
        .await
        .map_err(|e| TaskError(e.to_string()))?
    };
    lap("cluster", &mut ms);

    // Names: the words each group's companies share, counted a page of companies at a time.
    progress.report("Naming the groups", Some(&format!("{} groups", groups.len())), None);
    let row: HashMap<&str, usize> = v.ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
    let mut counter = TermCounter::new(groups.len());
    let typical_ids: HashSet<&str> = groups.iter().flat_map(|g| g.typical.iter().take(5).map(|r| v.ids[*r].as_str())).collect();
    let mut typical_text: HashMap<String, (String, String)> = HashMap::new();
    let mut after: Option<String> = None;
    loop {
        let page = company_page(ctx, ws, after.as_deref()).await?;
        for c in &page {
            let Some(&i) = row.get(c.id.as_str()) else { continue };
            let text = c.text.clone().unwrap_or_default();
            if labels[i] >= 0 {
                counter.add(labels[i], &topic_tokens(&text));
            }
            if typical_ids.contains(c.id.as_str()) {
                typical_text.insert(c.id.clone(), (c.name.clone(), text));
            }
        }
        if (page.len() as i64) < PAGE {
            break;
        }
        after = page.last().map(|c| c.id.clone());
    }
    let terms = counter.terms(8);
    lap("terms", &mut ms);

    // Links to intent industries: rules on the terms, then e5 on each group's raw (uncentred) centroid.
    let topics = {
        let mut q = ctx.db.as_service().await?;
        let t = load_topics(&q, ws).await.map_err(db_err)?;
        q.commit().await?;
        t
    };
    let industries: Vec<_> = topics.iter().filter(|x| x.kind == "industry").collect();
    let topic_vectors: Vec<(String, Vec<f64>)> = if industries.is_empty() {
        vec![]
    } else {
        match models.embed(industries.iter().map(|t| topic_passage(t)).collect()).await {
            Some(vecs) if vecs.len() == industries.len() => industries.iter().zip(vecs).map(|(t, v)| (t.id.clone(), v)).collect(),
            _ => vec![],
        }
    };

    // Keep ids (and Qwen's names) of groups that barely changed.
    let (old_groups, named) = {
        let mut q = ctx.db.as_service().await?;
        let members = q.query("select cluster_id, company_id from public.company_topics where workspace_id = $1 and cluster_id is not null", &[json!(ws)]).await?;
        let named = q.query("select id, label, label_source, terms from public.topic_clusters where workspace_id = $1", &[json!(ws)]).await?;
        q.commit().await?;
        let mut order: Vec<String> = Vec::new();
        let mut by: HashMap<String, HashSet<String>> = HashMap::new();
        for m in &members {
            let (c, id) = (text_of(&m["cluster_id"]).unwrap_or_default(), text_of(&m["company_id"]).unwrap_or_default());
            by.entry(c.clone())
                .or_insert_with(|| {
                    order.push(c.clone());
                    HashSet::new()
                })
                .insert(id);
        }
        let groups: Vec<(String, HashSet<String>)> = order.into_iter().map(|c| (c.clone(), by.remove(&c).unwrap_or_default())).collect();
        let named: HashMap<String, Value> = named.into_iter().map(|r| (text_of(&r["id"]).unwrap_or_default(), r)).collect();
        (groups, named)
    };
    let fresh: Vec<Vec<String>> = groups.iter().map(|g| g.members.iter().map(|r| v.ids[*r].clone()).collect()).collect();
    let kept = keep_group_ids(&old_groups, &fresh);
    let mut asked = 0;
    let mut rows: Vec<Value> = Vec::new();
    let mut row_ids: Vec<String> = Vec::new();
    for (g, grp) in groups.iter().enumerate() {
        let id = kept[g].clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let t3 = &terms[g];
        let mut label = label_from_terms(t3);
        let mut source = "terms";
        let before = kept[g].as_ref().and_then(|k| named.get(k));
        let first3 = |t: &[String]| t[..t.len().min(3)].join("|");
        let same_terms = before.is_some_and(|b| first3(&strings(&b["terms"])) == first3(t3));
        if before.is_some_and(|b| b["label_source"] == "qwen") && same_terms {
            label = before.and_then(|b| b["label"].as_str()).unwrap_or("").to_string();
            source = "qwen";
        } else if asked < LABELS_PER_RUN && !t3.is_empty() {
            asked += 1;
            let examples: Vec<String> = grp.typical.iter().take(5).filter_map(|r| typical_text.get(&v.ids[*r]).map(|x| x.1.clone())).filter(|x| !x.is_empty()).collect();
            if let Some(named) = models.label(t3.clone(), examples).await {
                label = named;
                source = "qwen";
            }
        }
        let raw: Vec<f64> = centroid_of(&v.data, TOPIC_DIMS, &grp.members).iter().map(|x| *x as f64 / 127.0).collect();
        let link = link_group_to_topic(t3, Some(&raw), &topics, &topic_vectors);
        rows.push(json!({
            "id": id,
            "label": cut(&label, 80),
            "src": source,
            "terms": t3.iter().take(12).collect::<Vec<_>>(),
            "size": grp.members.len(),
            "examples": grp.typical.iter().take(5).map(|r| json!({ "id": v.ids[*r], "name": typical_text.get(&v.ids[*r]).map(|x| x.0.clone()).unwrap_or_default() })).collect::<Vec<_>>(),
            "c": hex(&grp.centroid),
            "radius": jn(grp.radius),
            "topic": link.as_ref().map(|l| l.0.clone()),
            "link": link.as_ref().map(|l| l.1),
        }));
        row_ids.push(id);
    }
    lap("label", &mut ms);

    let grouped = labels.iter().filter(|l| **l >= 0).count();
    progress.report("Saving the groups", Some(&format!("{} groups, {} companies", groups.len(), thousands(grouped as f64))), None);
    {
        let mut q = ctx.db.as_service().await?;
        q.query(
            "insert into public.topic_clusters (id, workspace_id, label, label_source, terms, size, examples, centroid, radius, intent_topic_id, topic_link, built_at, updated_at)
       select x.id, $1, x.label, x.src, x.terms, x.size, x.examples, decode(x.c, 'hex'), x.radius, x.topic, x.link, now(), now()
       from jsonb_to_recordset($2::jsonb) as x(id uuid, label text, src text, terms text[], size integer, examples jsonb, c text, radius real, topic uuid, link text)
       on conflict (id) do update set label = excluded.label, label_source = excluded.label_source, terms = excluded.terms, size = excluded.size,
         examples = excluded.examples, centroid = excluded.centroid, radius = excluded.radius, intent_topic_id = excluded.intent_topic_id,
         topic_link = excluded.topic_link, built_at = now(), updated_at = now()",
            &[json!(ws), json!(Value::Array(rows).to_string())],
        )
        .await?;
        q.query("delete from public.topic_clusters where workspace_id = $1 and not (id = any($2::uuid[]))", &[json!(ws), json!(row_ids)]).await?;
        q.query("delete from public.company_topics t where t.workspace_id = $1 and not exists (select 1 from public.company_embeddings e where e.company_id = t.company_id)", &[json!(ws)]).await?;
        q.commit().await?;
    }
    // Each company's group, in chunks; rows that didn't change aren't rewritten (fewer changes to sync).
    for start in (0..n).step_by(WRITE_CHUNK) {
        let chunk: Vec<Value> = (start..n.min(start + WRITE_CHUNK))
            .map(|r| {
                let l = labels[r];
                if l >= 0 {
                    json!({ "id": v.ids[r], "g": row_ids[l as usize], "f": jn(round(fit[r] as f64 * 1000.0) / 1000.0) })
                } else {
                    json!({ "id": v.ids[r], "g": null, "f": null })
                }
            })
            .collect();
        ctx.db
            .service_rows(
                "insert into public.company_topics (company_id, workspace_id, cluster_id, fit, assigned, updated_at)
         select x.id, $1, x.g, x.f, 'rebuild', now() from jsonb_to_recordset($2::jsonb) as x(id uuid, g uuid, f real)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set cluster_id = excluded.cluster_id, fit = excluded.fit, assigned = 'rebuild', updated_at = now()
         where company_topics.cluster_id is distinct from excluded.cluster_id or company_topics.assigned <> 'rebuild'
           or abs(coalesce(company_topics.fit, 0) - coalesce(excluded.fit, 0)) > 0.02",
                &[json!(ws), json!(Value::Array(chunk).to_string())],
            )
            .await?;
    }
    let params = json!({ "method": "average", "threshold": jn(THRESHOLD), "minClusterSize": min_size, "k": K, "ms": Value::Object(ms.clone()) });
    write_state(ctx, ws, WriteState { built: n, grouped, clusters: groups.len(), means: &means, note: None, params: Some(params) }).await?;
    lap("save", &mut ms);
    Ok(Rebuilt { companies: n, groups: groups.len(), grouped, ms })
}

/// Between rebuilds: companies with new vectors join the nearest group within its radius (or none).
pub async fn assign_new(ctx: &TaskCtx, ws: &str, means: &CentreMeans) -> Result<u64, TaskError> {
    let clusters = ctx.db.service_rows("select id, centroid, radius from public.topic_clusters where workspace_id = $1 and centroid is not null", &[json!(ws)]).await?;
    let groups: Vec<(String, (Vec<i8>, f64))> = clusters
        .iter()
        .filter_map(|c| {
            let centroid = from_bytea(&c["centroid"]).filter(|x| x.len() == TOPIC_DIMS)?;
            Some((text_of(&c["id"])?, (centroid, c["radius"].as_f64().unwrap_or(1.0))))
        })
        .collect();
    let shapes: Vec<(Vec<i8>, f64)> = groups.iter().map(|g| g.1.clone()).collect();
    let mut assigned = 0u64;
    loop {
        let rows = ctx
            .db
            .service_rows(
                "select e.company_id, e.lang, e.vector from public.company_embeddings e
         left join public.company_topics t on t.company_id = e.company_id
         left join public.topic_state s on s.workspace_id = e.workspace_id
         where e.workspace_id = $1 and (t.company_id is null or t.updated_at < e.embedded_at)
           and (s.built_at is null or e.embedded_at > s.built_at or t.company_id is null)
         order by e.company_id limit 2000",
                &[json!(ws)],
            )
            .await?;
        if rows.is_empty() {
            break;
        }
        let out: Vec<Value> = rows
            .iter()
            .map(|r| {
                let near = from_bytea(&r["vector"]).filter(|x| x.len() == TOPIC_DIMS).and_then(|raw| {
                    let c = centre_by(&raw, TOPIC_DIMS, &[r["lang"].as_str().unwrap_or("").to_string()], means);
                    nearest_group(&c, &shapes)
                });
                match near {
                    Some((g, s)) => json!({ "id": r["company_id"], "g": groups[g].0, "f": jn(round(s * 1000.0) / 1000.0) }),
                    None => json!({ "id": r["company_id"], "g": null, "f": null }),
                }
            })
            .collect();
        ctx.db
            .service_rows(
                "insert into public.company_topics (company_id, workspace_id, cluster_id, fit, assigned, updated_at)
         select x.id, $1, x.g, x.f, 'nearest', now() from jsonb_to_recordset($2::jsonb) as x(id uuid, g uuid, f real)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set cluster_id = excluded.cluster_id, fit = excluded.fit, assigned = 'nearest', updated_at = now()",
                &[json!(ws), json!(Value::Array(out.clone()).to_string())],
            )
            .await?;
        assigned += out.len() as u64;
        if rows.len() < 2000 {
            break;
        }
    }
    if assigned > 0 {
        ctx.db
            .service_rows("update public.topic_clusters k set size = (select count(*) from public.company_topics t where t.cluster_id = k.id), updated_at = now() where k.workspace_id = $1", &[json!(ws)])
            .await?;
    }
    Ok(assigned)
}

#[derive(Debug, Default)]
pub struct Looked {
    pub scored: u64,
    pub rescored: u64,
    pub note: Option<String>,
}

/// Step 3: every company's closest example customer, and fit scores where the look-alike points changed.
pub async fn refresh_lookalikes(ctx: &TaskCtx, ws: &str) -> Result<Looked, TaskError> {
    let (on, seeds, st) = {
        let mut q = ctx.db.as_service().await?;
        let on = q.row("select lookalike_on as on from public.lead_settings where workspace_id = $1", &[json!(ws)]).await?.and_then(|r| r["on"].as_bool()).unwrap_or(false);
        let mut seeds = q.row("select public.lookalike_seeds($1)::text[] as s", &[json!(ws)]).await?.map(|r| strings(&r["s"])).unwrap_or_default();
        seeds.sort_by(|a, b| super::cmp16(a, b));
        let st = q
            .row(
                "select s.means, s.params, s.lookalike_at::text as lookalike_at, s.built_at::text as built_at,
           (select max(embedded_at) from public.company_embeddings where workspace_id = $1)::text as newest,
           (select count(*)::integer from public.company_topics where workspace_id = $1 and lookalike is not null) as set
         from public.topic_state s where s.workspace_id = $1",
                &[json!(ws)],
            )
            .await?;
        q.commit().await?;
        (on, seeds, st)
    };
    let key = seeds.join(",");
    let st = st.unwrap_or(Value::Null);
    let date = |k: &str| st[k].as_str().and_then(super::date_parse);
    let same_key = st["params"]["lookalikeKey"].as_str() == Some(key.as_str());
    let clear = |note: Option<&str>| {
        let note = note.map(str::to_string);
        let set = num(&st, "set") > 0.0;
        async move {
            if !set {
                return Ok::<Looked, TaskError>(Looked { note, ..Default::default() });
            }
            let ids: Vec<String> = ctx
                .db
                .service_rows("update public.company_topics set lookalike = null, lookalike_nearest = null, updated_at = now() where workspace_id = $1 and lookalike is not null returning company_id", &[json!(ws)])
                .await?
                .iter()
                .filter_map(|r| text_of(&r["company_id"]))
                .collect();
            ctx.db.service_rows("update public.topic_state set lookalike_at = null, params = params - 'lookalikeKey' - 'lookalikeSeeds' where workspace_id = $1", &[json!(ws)]).await?;
            Ok(Looked { scored: 0, rescored: rescore_ids(ctx, ws, &ids).await?, note })
        }
    };
    if !on {
        return clear(None).await;
    }
    if seeds.len() < LOOKALIKE_MIN_SEEDS {
        return clear(Some("Choose at least two example customers (or win two deals) for look-alikes.")).await;
    }
    let Some(means) = means_from_json(&st["means"]) else { return Ok(Looked { note: Some("Companies aren't grouped yet.".into()), ..Default::default() }) };
    let (look_at, newest, built_at) = (date("lookalike_at"), date("newest"), date("built_at"));
    let fresh = same_key && look_at.is_some_and(|l| newest.is_none_or(|n| n <= l) && built_at.is_none_or(|b| b <= l));
    if fresh {
        return Ok(Looked::default());
    }
    let v = load_vectors(ctx, ws).await?;
    let centred = centre_by(&v.data, TOPIC_DIMS, &v.langs, &means);
    let scores = lookalikes(&v.ids, &centred, TOPIC_DIMS, &seeds);
    let before: HashMap<String, Option<f64>> = ctx
        .db
        .service_rows("select company_id, lookalike from public.company_topics where workspace_id = $1", &[json!(ws)])
        .await?
        .iter()
        .map(|r| (text_of(&r["company_id"]).unwrap_or_default(), r["lookalike"].as_f64()))
        .collect();
    let mut changed: Vec<String> = Vec::new();
    let mut rows: Vec<Value> = Vec::new();
    for (id, score, nearest) in &scores {
        let old = before.get(id).copied().flatten();
        if old.is_none_or(|o| (o - score).abs() > 0.005) || !same_key {
            rows.push(json!({ "id": id, "s": jn(*score), "n": nearest }));
        }
        if old.is_none_or(|o| lookalike_points(o) != lookalike_points(*score)) || !same_key {
            changed.push(id.clone());
        }
    }
    for chunk in rows.chunks(WRITE_CHUNK) {
        ctx.db
            .service_rows(
                "insert into public.company_topics (company_id, workspace_id, lookalike, lookalike_nearest, updated_at)
         select x.id, $1, x.s, x.n, now() from jsonb_to_recordset($2::jsonb) as x(id uuid, s real, n uuid)
         join public.companies c on c.id = x.id and c.workspace_id = $1
         on conflict (company_id) do update set lookalike = excluded.lookalike, lookalike_nearest = excluded.lookalike_nearest",
                &[json!(ws), json!(Value::Array(chunk.to_vec()).to_string())],
            )
            .await?;
    }
    ctx.db
        .service_rows("update public.topic_state set lookalike_at = now(), params = params || $2::jsonb where workspace_id = $1", &[json!(ws), json!(json!({ "lookalikeKey": key, "lookalikeSeeds": seeds.len() }).to_string())])
        .await?;
    // Companies with no vector gain the "too little text" reason the first time.
    if look_at.is_none() {
        let no_text = ctx.db.service_rows("select c.id from public.companies c where c.workspace_id = $1 and not exists (select 1 from public.company_embeddings e where e.company_id = c.id)", &[json!(ws)]).await?;
        changed.extend(no_text.iter().filter_map(|r| text_of(&r["id"])));
    }
    Ok(Looked { scored: scores.len() as u64, rescored: rescore_ids(ctx, ws, &changed).await?, note: None })
}

/// Fit scores for these companies, from what's stored (as rescore_companies does), with the look-alike.
pub async fn rescore_ids(ctx: &TaskCtx, ws: &str, ids: &[String]) -> Result<u64, TaskError> {
    if ids.is_empty() {
        return Ok(0);
    }
    let profile = {
        let mut q = ctx.db.as_service().await?;
        let t = load_targets(&q, ws).await.map_err(db_err)?;
        q.commit().await?;
        t.score
    };
    let sql = format!(
        "select c.id, c.category, c.city, c.country, c.address, c.website, c.email, c.phone, c.tech, c.facts, c.hiring, {},
       coalesce((select jsonb_agg(jsonb_build_object('email_status', p.email_status)) from public.contacts p where p.company_id = c.id and p.workspace_id = c.workspace_id), '[]') as contacts,
       {}
     from public.companies c where c.workspace_id = $1 and c.id = any($2::uuid[])",
        company_profile_sql(),
        lookalike_sql()
    );
    let mut updated = 0f64;
    for chunk in ids.chunks(RESCORE_PAGE) {
        let mut q = ctx.db.as_service().await?;
        let rows = q.query(&sql, &[json!(ws), json!(chunk)]).await?;
        let scores: Vec<Value> = rows
            .iter()
            .map(|r| {
                let s = score_stored_company(r, read_lookalike(&r["lookalike_row"]), &profile);
                json!({ "id": r["id"], "score": jn(s.score), "reasons": s.reasons.iter().map(|x| x.to_json()).collect::<Vec<_>>(), "excluded": s.excluded.map(|e| e.text) })
            })
            .collect();
        updated += q.row("select public.apply_fit_scores($1, $2::jsonb) as n", &[json!(ws), json!(Value::Array(scores).to_string())]).await?.map(|r| num(&r, "n")).unwrap_or(0.0);
        q.commit().await?;
    }
    Ok(updated as u64)
}

#[derive(Debug, Default)]
pub struct TopicRefresh {
    pub embedded: EmbedResult,
    pub rebuilt: Option<Rebuilt>,
    pub assigned: u64,
    pub look: Looked,
    pub note: Option<String>,
}

impl TopicRefresh {
    /// The log line's fields (the TypeScript's TopicRefresh without ms).
    pub fn to_json(&self, ws: &str) -> Value {
        let e = &self.embedded;
        let mut o = json!({ "workspace_id": ws, "embedded": e.embedded, "removed": e.removed, "checked": e.checked, "stoppedEarly": e.stopped_early, "rebuilt": self.rebuilt.is_some() });
        if let Some(r) = &self.rebuilt {
            o["groups"] = json!(r.groups);
            o["grouped"] = json!(r.grouped);
        }
        o["assigned"] = json!(self.assigned);
        o["lookalikes"] = json!(self.look.scored);
        o["rescored"] = json!(self.look.rescored);
        o["note"] = json!(self.note);
        o
    }
}

/// The three steps for one workspace.
pub async fn refresh_topics(ctx: &TaskCtx, models: &dyn TopicModels, ws: &str, force: bool, progress: &Progress, budget_ms: f64) -> Result<TopicRefresh, TaskError> {
    let embedded = embed_companies(ctx, models, ws, super::now_ms() + budget_ms, progress).await?;
    let st = load_state(ctx, ws).await?;
    let count = ctx.db.service_row("select count(*)::integer as n from public.company_embeddings where workspace_id = $1", &[json!(ws)]).await?.map(|r| num(&r, "n")).unwrap_or(0.0);
    let built_at = st.as_ref().and_then(|s| s.built_at);
    let stale = match (&st, built_at) {
        (Some(s), Some(b)) => super::now_ms() - b > REBUILD_DAYS * 86_400_000.0 || count > s.built_companies * (1.0 + REBUILD_GROWTH),
        _ => true,
    };
    // A first grouping waits until embedding has caught up (unless asked for), so it isn't redone a run later.
    let caught_up = embedded.stopped_early.is_none();
    let mut out = TopicRefresh::default();
    if count > 0.0 && (force || (stale && (caught_up || built_at.is_some()))) {
        out.rebuilt = Some(rebuild_groups(ctx, models, ws, progress).await?);
    } else if built_at.is_some() {
        if let Some(means) = st.as_ref().and_then(|s| means_from_json(&s.means)) {
            out.assigned = assign_new(ctx, ws, &means).await?;
        }
    }
    progress.report("Comparing with your customers", Some("look-alikes for the fit score"), None);
    out.look = refresh_lookalikes(ctx, ws).await?;
    out.note = if embedded.stopped_early.is_some() && embedded.embedded == 0 && count == 0.0 { embedded.stopped_early.clone() } else { out.look.note.clone() };
    if out.rebuilt.is_none() {
        set_note(ctx, ws, out.note.as_deref()).await?;
    }
    out.embedded = embedded;
    Ok(out)
}

/// topic_refresh (hourly): every workspace with companies, new and changed companies only; nothing without the
/// Mac's model.
pub fn topic_refresh(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(models) = topic_models() else { return Ok(()) };
        let workspaces = ctx.db.service_rows("select w.id from public.workspaces w where w.suspended_at is null and exists (select 1 from public.companies c where c.workspace_id = w.id)", &[]).await?;
        for w in workspaces {
            if ctx.stopping() {
                break;
            }
            let ws = text_of(&w["id"]).unwrap_or_default();
            match refresh_topics(&ctx, models.as_ref(), &ws, false, &Progress::none(), 10.0 * 60_000.0).await {
                Ok(r) => {
                    if r.embedded.embedded > 0 || r.rebuilt.is_some() || r.assigned > 0 || r.look.rescored > 0 {
                        ctx.log.info("topic refresh", Some(r.to_json(&ws)));
                    }
                }
                Err(e) => {
                    ctx.log.warn("topic refresh failed", Some(json!({ "workspace_id": ws, "error": cut(&e.0, 200) })));
                    let _ = set_note(&ctx, &ws, Some("The last grouping didn't finish; it tries again within the hour.")).await;
                }
            }
        }
        Ok(())
    })
}

/// topic_rebuild (Regroup now, a job request): everything for one workspace, with progress.
pub fn topic_rebuild(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        run_request(&ctx, "topic_rebuild", &payload, |request, progress| async move {
            let Some(models) = topic_models() else { return Ok(json!({ "groups": 0, "note": "Grouping runs in the climbOS app on a Mac with the local model installed." })) };
            let r = refresh_topics(&c, models.as_ref(), &request.workspace_id, true, &progress, 30.0 * 60_000.0).await.map_err(|e| ReqError::retry(e.0))?;
            let (groups, grouped) = r.rebuilt.as_ref().map(|b| (b.groups, b.grouped)).unwrap_or((0, 0));
            Ok(json!({ "embedded": r.embedded.embedded, "groups": groups, "grouped": grouped, "lookalikes": r.look.scored, "note": r.note }))
        })
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::request::testing::{queue, state};
    use super::super::super::testkit::{workspace, Kit};
    use super::*;

    /// e5 that puts dental companies on one axis and freight companies on another (a little apart by length), and
    /// Qwen that names the dental group.
    struct FakeModels;

    impl TopicModels for FakeModels {
        fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
            Box::pin(async move {
                Some(
                    texts
                        .iter()
                        .map(|t| {
                            let mut v = vec![0.0; TOPIC_DIMS];
                            let axis = if t.contains("ental") { 0 } else if t.contains("reight") { 1 } else { 2 };
                            v[axis] = 1.0;
                            v[3 + t.len() % 7] = 0.15;
                            let n = v.iter().map(|x: &f64| x * x).sum::<f64>().sqrt();
                            v.iter().map(|x| x / n).collect()
                        })
                        .collect(),
                )
            })
        }
        fn label(&self, terms: Vec<String>, _examples: Vec<String>) -> BoxFuture<Option<String>> {
            Box::pin(async move { check_group_label(&json!("Dental clinics"), &terms) })
        }
    }

    async fn company(kit: &Kit, ws: &str, name: &str, category: &str, summary: &str) -> String {
        kit.owner(
            "insert into public.companies (workspace_id, name, category, enrichment) values ($1::uuid, $2, $3, jsonb_build_object('summary', jsonb_build_object('value', $4::text))) returning id::text",
            &[json!(ws), json!(name), json!(category), json!(summary)],
        )
        .await[0]["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn embeds_groups_names_and_scores_look_alikes() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, user) = workspace(&kit, "topics").await;
            let mut dental = vec![];
            for (i, s) in ["Family dental clinic with implants", "Dental implants and orthodontics clinic", "Cosmetic dental clinic, implants and whitening", "Dental clinic for children and implants"].iter().enumerate() {
                dental.push(company(&kit, &ws, &format!("Smile {i}"), "Dentist", s).await);
            }
            let mut freight = vec![];
            for (i, s) in ["Freight forwarding across Europe by road", "Freight forwarding and customs clearance services", "Air freight forwarding for retailers", "Ocean freight forwarding and warehousing"].iter().enumerate() {
                freight.push(company(&kit, &ws, &format!("Haul {i}"), "Logistics", s).await);
            }
            let thin = company(&kit, &ws, "Thin", "Shop", "").await;
            set_topic_models(Some(Arc::new(FakeModels)));

            let (ctx, log) = kit.ctx("topic_refresh", FakeHttp::status(500), &[]);
            topic_refresh(ctx.clone(), json!({})).await.unwrap();
            let emb = kit.owner("select count(*)::int as n, count(distinct lang)::int as langs from public.company_embeddings where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(emb[0]["n"], json!(8), "the thin company has too little text");
            let groups = kit.owner("select id::text, label, label_source, size, terms, examples, radius from public.topic_clusters where workspace_id = $1::uuid order by label", &[json!(ws)]).await;
            assert_eq!(groups.len(), 2, "{groups:?}");
            let dental_group = groups.iter().find(|g| g["label_source"] == "qwen").unwrap_or_else(|| panic!("{groups:?}"));
            assert_eq!(dental_group["label"], "Dental clinics");
            assert_eq!(dental_group["size"], json!(4));
            let freight_group = groups.iter().find(|g| g["label_source"] == "terms").unwrap();
            assert!(freight_group["label"].as_str().unwrap().starts_with("Freight"), "{freight_group}");
            let placed = kit.owner("select company_id::text as id, cluster_id::text as g, assigned from public.company_topics where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!(placed.len(), 8);
            assert!(placed.iter().filter(|p| dental.contains(&p["id"].as_str().unwrap().to_string())).all(|p| p["g"] == dental_group["id"] && p["assigned"] == "rebuild"));
            assert!(!placed.iter().any(|p| p["id"] == json!(thin)));
            let st = kit.owner("select built_companies, grouped, clusters, note, params ->> 'method' as method, jsonb_array_length(means -> 'all') as dims from public.topic_state where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!((st[0]["built_companies"].clone(), st[0]["grouped"].clone(), st[0]["clusters"].clone(), st[0]["method"].clone(), st[0]["dims"].clone()), (json!(8), json!(8), json!(2), json!("average"), json!(TOPIC_DIMS)));
            let line = log.lock().unwrap().iter().find(|l| l.starts_with("info topic_refresh: topic refresh ")).cloned().unwrap();
            assert!(line.contains(r#""embedded":8"#) && line.contains(r#""rebuilt":true"#) && line.contains(r#""groups":2"#), "{line}");

            // Nothing changed: no line. A new freight company joins the freight group between rebuilds.
            let before = log.lock().unwrap().len();
            topic_refresh(ctx.clone(), json!({})).await.unwrap();
            assert_eq!(log.lock().unwrap().len(), before);
            let late = company(&kit, &ws, "Haul late", "Logistics", "Rail freight forwarding to the ports").await;
            topic_refresh(ctx.clone(), json!({})).await.unwrap();
            let p = kit.owner("select cluster_id::text as g, assigned from public.company_topics where company_id = $1::uuid", &[json!(late)]).await;
            assert_eq!((p[0]["g"].clone(), p[0]["assigned"].as_str()), (freight_group["id"].clone(), Some("nearest")));
            let size = kit.owner("select size from public.topic_clusters where id = $1::uuid", &[freight_group["id"].clone()]).await;
            assert_eq!(size[0]["size"], json!(5));

            // Look-alikes: two dental customers make the other dental companies look like customers; fit scores follow.
            kit.owner("insert into public.lead_settings (workspace_id, lookalike_on, lookalike_seeds) values ($1::uuid, true, $2::uuid[]) on conflict (workspace_id) do update set lookalike_on = true, lookalike_seeds = excluded.lookalike_seeds", &[json!(ws), json!([dental[0], dental[1]])]).await;
            topic_refresh(ctx.clone(), json!({})).await.unwrap();
            let look = kit.owner("select company_id::text as id, lookalike, lookalike_nearest::text as nearest from public.company_topics where workspace_id = $1::uuid and lookalike is not null", &[json!(ws)]).await;
            assert_eq!(look.len(), 9, "{look:?}");
            let d2 = look.iter().find(|l| l["id"] == json!(dental[2])).unwrap();
            let f0 = look.iter().find(|l| l["id"] == json!(freight[0])).unwrap();
            assert!(d2["lookalike"].as_f64().unwrap() > 0.21 && f0["lookalike"].as_f64().unwrap() < 0.15, "{d2} {f0}");
            let fit = kit.owner("select fit_score from public.companies where id = $1::uuid", &[json!(dental[2])]).await;
            assert!(fit[0]["fit_score"].is_number(), "{fit:?}");
            let st = kit.owner("select lookalike_at is not null as at, params ->> 'lookalikeSeeds' as seeds from public.topic_state where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert_eq!((st[0]["at"].clone(), st[0]["seeds"].as_str()), (json!(true), Some("2")));

            // Regroup now, as a request: everything again, with the result the window shows.
            let (id, payload) = queue(&kit, &ws, &user, "topic_rebuild", json!({})).await;
            let (ctx, _) = kit.ctx("topic_rebuild", FakeHttp::status(500), &[]);
            topic_rebuild(ctx, payload).await.unwrap();
            let s = state(&kit, &id).await;
            assert_eq!(s["status"], "done", "{s}");
            assert_eq!((s["result"]["groups"].clone(), s["result"]["grouped"].clone(), s["result"]["lookalikes"].clone()), (json!(2), json!(9), json!(9)), "a rebuild redoes the look-alikes: {s}");
            let again = kit.owner("select id::text, label_source from public.topic_clusters where workspace_id = $1::uuid", &[json!(ws)]).await;
            assert!(again.iter().any(|g| g["id"] == dental_group["id"] && g["label_source"] == "qwen"), "the dental group kept its id and Qwen's name: {again:?}");

            // Without this Mac's model: Regroup now says why.
            set_topic_models(None);
            let (id, payload) = queue(&kit, &ws, &user, "topic_rebuild", json!({})).await;
            let (ctx, _) = kit.ctx("topic_rebuild", FakeHttp::status(500), &[]);
            topic_rebuild(ctx, payload).await.unwrap();
            assert_eq!(state(&kit, &id).await["result"]["note"], "Grouping runs in the climbOS app on a Mac with the local model installed.");
        });
    }
}
