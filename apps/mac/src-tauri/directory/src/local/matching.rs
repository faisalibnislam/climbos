//! Finding the same person or company under different keys (src/engine/directory/match.ts; docs/Plan.md 10.17, layer
//! 5). Exact matches on a second key come from the key indexes; near matches come from blocking (people at the same
//! company domain; for companies the same place and first name word) and are scored with rules. At or above AUTO_MERGE
//! the pair is merged automatically (as a merge change row, so the team gets the decision too); between REVIEW and
//! AUTO_MERGE it goes to the review list in Admin › Directory; below, nothing.
//!
//! The owner's rules (2026-12-03) on top:
//!   1. A mailbox provider's domain (webmail, internet providers, throwaway inboxes: mail_hosts_data.rs) is never a
//!      company, so "same name at the same company" and the near-name and nickname rules never use one.
//!   2. Placeholder and junk names (junk.rs: "Robert Robert", digits, keyboard mash) never match.
//!   3. When more than BIG_DOMAIN people share a company domain (education domains always count as big), a name match
//!      alone isn't enough: a second signal must back it (a shared phone or email, the same job title, the same
//!      LinkedIn or other social profile). A city doesn't count.
//!   4. Differences never count against a match: only shared emails and phones count, as evidence for.
//!
//! Seams for local AI (MatchHooks, set once by whoever provides the models; matching works the same without them):
//! a title-similarity check for rule 3, a "looks like a person" check after the junk rules, the AI clean-up's company
//! groups for "same company", and a pair-assist step the merged model runs on the review list before it's stored.

use std::path::Path;
use std::sync::{Arc, RwLock};

use serde_json::{Map, Value};

use super::duckdb::DuckConn;
use super::keys::{keys_sql, KeyIndexes, SOCIAL_LIST_SQL};
use super::model::js_number;
use super::sql::{lit, lit_path};

pub const AUTO_MERGE: f64 = 0.95;
pub const REVIEW: f64 = 0.7;
/// Same surname at the same company with nickname first names (Bob and Robert): reviewed, below AUTO_MERGE even with another rule.
const NICKNAME_SCORE: f64 = 0.8;
/// More people than this at one company domain make it a big one: a name match there needs a second signal.
pub const BIG_DOMAIN: i64 = 50;
/// Education domains count as big whatever their size (harvard.edu, ox.ac.uk, unimelb.edu.au, k12 districts).
pub const EDU_DOMAIN_RE: &str = r"(^|\.)edu(\.[a-z]{2})?$|\.ac\.[a-z]{2}$|\.sch\.[a-z]{2}$|\.k12\.[a-z]{2}\.us$";
/// How alike two job titles must be (the title-similarity hook's answer) to count as the same title.
pub const TITLE_SIMILAR: f32 = 0.9;

/// Keys shared by more records than this say little (a switchboard number, a common name at a big firm), so they are skipped.
pub const MAX_SHARED: i64 = 20;
/// At most this many candidates per record and per run (the review list is for people to read).
pub const PER_RECORD: i64 = 3;
pub const MAX_REVIEW: usize = 5000;
/// Pairs handed back per run (sure ones first); the rest are found by the next run over the same people.
const MAX_PAIRS: i64 = 200_000;
/// Near matches compare names within each company; above this many new or changed people that pass waits for a smaller batch.
pub const NEAR_MATCH_MAX_SCOPE: i64 = 2_000_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Pair {
    pub a: i64,
    pub b: i64,
    pub score: f64,
    pub reasons: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompanyPair {
    pub a: String,
    pub b: String,
    pub score: f64,
    pub reasons: Vec<String>,
}

/// A pair checked again with the rules (rescore_pairs): its score and reasons now, and when it no longer qualifies,
/// why (in words for the owner).
#[derive(Clone, Debug, PartialEq)]
pub struct Rescored {
    pub a: i64,
    pub b: i64,
    pub score: f64,
    pub reasons: Vec<String>,
    pub why_not: Option<&'static str>,
}

impl Rescored {
    /// Whether the pair is still a possible duplicate (review or better).
    pub fn qualifies(&self) -> bool {
        self.why_not.is_none()
    }
}

struct Rule {
    ix: &'static str,
    score: f64,
    reason: &'static str,
}

const RULES: [Rule; 4] = [
    Rule { ix: "social", score: 0.97, reason: SOCIAL_REASON },
    Rule { ix: "phone", score: 0.95, reason: PHONE_REASON },
    Rule { ix: "name_company", score: 0.9, reason: NAME_CO_REASON },
    Rule { ix: "name_postcode", score: 0.85, reason: POSTCODE_REASON },
];
pub const SOCIAL_REASON: &str = "Same social profile";
pub const PHONE_REASON: &str = "Same phone and a similar name";
pub const NAME_CO_REASON: &str = "Same name at the same company";
pub const POSTCODE_REASON: &str = "Same name and postcode";
pub const NEAR_REASON: &str = "Similar name at the same company";
pub const NICKNAME_REASON: &str = "Same surname at the same company, first names a nickname apart";
/// Evidence for a pair that has another reason (rule 4: only what's shared counts, never what differs).
pub const EMAIL_REASON: &str = "Same email address";
pub const TITLE_REASON: &str = "Same job title";
/// Added after the title-similarity hook said two titles are near-identical.
pub const TITLE_NEAR_REASON: &str = "Near-identical job title";

/// Why a pair no longer qualifies, for the "Merges to check" list and the re-check's summary.
pub const WHY_JUNK: &str = "One of the names is a placeholder or junk";
pub const WHY_MAIL_HOST: &str = "The only shared company is a webmail or internet provider's domain";
pub const WHY_BIG: &str = "Over 50 people share that company domain and only the name matches";
pub const WHY_WEAK: &str = "The match isn't strong enough any more";
pub const WHY_NOT_PERSON: &str = "Local AI says one of the names doesn't look like a person's";

/// Every reason SQL can give a pair, in order (a pair's reasons are listed in this order), as a DuckDB list: kept as a
/// bit mask in SQL (bit i for REASONS[i]), so sorting a million pairs carries no text.
fn reason_list() -> String {
    let mut r: Vec<&str> = RULES.iter().map(|r| r.reason).collect();
    r.extend([NEAR_REASON, NICKNAME_REASON, EMAIL_REASON, TITLE_REASON]);
    r.sort();
    format!("[{}]", r.iter().map(|x| lit(x)).collect::<Vec<_>>().join(", "))
}

// ------------------------------------------------------------------------------------------------ hooks for local AI

/// One pair the pair-assist step looks at: both people's fields (as stored) and the rules' score and reasons.
#[derive(Clone, Debug, PartialEq)]
pub struct AssistPair {
    pub a: i64,
    pub b: i64,
    pub score: f64,
    pub reasons: Vec<String>,
    pub person_a: Map<String, Value>,
    pub person_b: Map<String, Value>,
}

/// What the pair-assist step may say about one pair (all optional; an empty answer leaves the pair as it is).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AssistAnswer {
    /// A new score, kept within the review band (REVIEW to just under AUTO_MERGE: never a merge on its own).
    pub score: Option<f64>,
    /// A reason to add, with a one-line explanation.
    pub reason: Option<(String, String)>,
    /// The step couldn't tell: shown on the pair.
    pub not_sure: bool,
    /// Local AI's verdict on the pair (same / different / not sure), shown on the duplicate card.
    pub verdict: Option<super::dup_ai::Verdict>,
    /// One line on why, shown with the verdict (when `reason` gives none).
    pub explanation: Option<String>,
}

/// What the pair-assist step answers when the Mac stopped being idle and plugged in part way: the step stops there,
/// like a stop, and the pairs it didn't reach are looked at later.
pub const ASSIST_PAUSED: &str = "Local AI paused: the Mac is in use or not plugged in";

/// The pair-assist step: answers for a batch of review-band pairs, one per pair in order. Fewer answers than pairs
/// mean it paused after those: the rest aren't recorded and are looked at later.
pub type PairAssist = Arc<dyn Fn(&[AssistPair]) -> Result<Vec<AssistAnswer>, String> + Send + Sync>;
/// How alike two job titles are (0 to 1), or None when it can't tell.
pub type TitleSimilarity = Arc<dyn Fn(&str, &str) -> Option<f32> + Send + Sync>;
/// Whether a full name looks like a person's (Some(false): junk), or None when it can't tell. Asked only about names
/// the rule-based junk check passed.
pub type JunkNameCheck = Arc<dyn Fn(&str) -> Option<bool> + Send + Sync>;
/// The AI clean-up's company groups: a DuckDB relation (variant varchar, canonical varchar) where variant is a
/// company domain or a company name key (co_key), or None while there are none.
pub type CompanyGroups = Arc<dyn Fn(&DuckConn) -> Result<Option<String>, String> + Send + Sync>;

/// The local-AI seams of the duplicate finder. Each is optional: without it, the rules decide alone.
#[derive(Clone, Default)]
pub struct MatchHooks {
    pub pair_assist: Option<PairAssist>,
    pub title_similarity: Option<TitleSimilarity>,
    pub junk_name: Option<JunkNameCheck>,
    pub company_groups: Option<CompanyGroups>,
}

static HOOKS: RwLock<Option<MatchHooks>> = RwLock::new(None);

fn set_hook(f: impl FnOnce(&mut MatchHooks)) {
    let mut h = HOOKS.write().unwrap_or_else(|e| e.into_inner());
    f(h.get_or_insert_with(MatchHooks::default));
}

/// The hooks set so far (a copy).
pub fn match_hooks() -> MatchHooks {
    HOOKS.read().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

/// Sets (or with None, removes) the pair-assist step: it runs after the rules, before the review list is stored.
pub fn set_pair_assist(f: Option<PairAssist>) {
    set_hook(|h| h.pair_assist = f);
}

/// Sets the title-similarity check used for "the same job title" at big company domains (else exact or normalised
/// equality).
pub fn set_title_similarity(f: Option<TitleSimilarity>) {
    set_hook(|h| h.title_similarity = f);
}

/// Sets the "looks like a person" check, asked after the rule-based junk check.
pub fn set_junk_name_check(f: Option<JunkNameCheck>) {
    set_hook(|h| h.junk_name = f);
}

/// Sets where the AI clean-up's company groups come from, so "same company" uses the canonical company.
pub fn set_company_groups(f: Option<CompanyGroups>) {
    set_hook(|h| h.company_groups = f);
}

/// A score the pair-assist step gave, kept within the review band.
pub fn clamp_assist_score(s: f64) -> f64 {
    if s.is_nan() {
        return REVIEW;
    }
    s.clamp(REVIEW, AUTO_MERGE - 0.01)
}

/// The macros matching needs on top of the model's: mail_host_domain(d) and the junk-name rules.
pub fn match_macros() -> String {
    let list = super::mail_hosts_data::MAIL_HOST_DOMAINS.iter().map(|d| lit(d)).collect::<Vec<_>>().join(", ");
    format!(
        "create or replace macro mail_host_domain(d) as d is not null and (free_mail_domain(lower(d)) or list_contains([{list}], lower(d)));\n{}",
        super::junk::JUNK_NAME_MACROS
    )
}

/// Whether a domain is a mailbox provider's (never a company), in Rust.
pub fn is_mail_host(domain: &str) -> bool {
    let d = domain.trim().to_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d);
    super::mail_hosts_data::MAIL_HOST_DOMAINS.binary_search(&d).is_ok()
}

// ------------------------------------------------------------------------------------------------ finding pairs

fn work_name() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("mp-keys-{}-{ms}-{}.parquet", std::process::id(), super::keys::random_suffix())
}

fn str_list(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn f64_of(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

fn s_of(r: &Map<String, Value>, k: &str) -> Option<String> {
    r.get(k).and_then(Value::as_str).map(str::to_string)
}

/// A person's company key for matching: the company domain unless it's a mailbox provider's, else the name key.
pub const PERSON_CK: &str = "coalesce(case when not mail_host_domain(company_domain) then lower(company_domain) end, co_key(company_name))";
/// A person's name key.
const PERSON_NK: &str = "name_key(coalesce(full_name, concat_ws(' ', first_name, last_name)))";

/// Candidate pairs between the people in `scope` (a people relation: the new and changed records) and everyone, from
/// the indexes. `people` is the current people relation (for names and to skip records that are gone); `work` is a
/// folder for work files. Uses the hooks set with set_*().
pub fn person_pairs(c: &DuckConn, idx: &KeyIndexes, scope: &str, people: &str, near: bool, work: &Path) -> Result<Vec<Pair>, String> {
    person_pairs_with(c, idx, scope, people, near, work, &match_hooks())
}

/// person_pairs() with these hooks.
pub fn person_pairs_with(c: &DuckConn, idx: &KeyIndexes, scope: &str, people: &str, near: bool, work: &Path, hooks: &MatchHooks) -> Result<Vec<Pair>, String> {
    let _ = std::fs::create_dir_all(work);
    // Nothing about the scope is held in memory: it is a view, and its keys go to a Parquet file (10M people have ~40M keys).
    let keys_file = work.join(work_name());
    let hits_file = format!("{}.hits.parquet", keys_file.to_string_lossy());
    let mut pair_files: Vec<String> = vec![];
    let groups = match &hooks.company_groups {
        Some(g) => g(c)?,
        None => None,
    };
    let out = (|| {
        c.run(&format!("create or replace temp view mp_scope as select * from {scope}"))?;
        // A mailbox provider's domain is never a company (rule 1): its domain and name-at-company keys are left out.
        c.run(&format!(
            "copy (select * from {} where k is not null and ix in ('social', 'phone', 'name_company', 'name_postcode', 'domain')
               and not (ix = 'domain' and mail_host_domain(k)) and not (ix = 'name_company' and mail_host_domain(split_part(k, '|', -1)))) to {} (format parquet)",
            keys_sql("mp_scope"),
            lit_path(&keys_file)
        ))?;
        c.run(&format!("create or replace temp view mp_keys as select * from read_parquet({})", lit_path(&keys_file)))?;
        // Each rule's pairs go to a Parquet file of their own (millions of pairs in a temp table filled the 488 MB cap).
        let mut add_pairs = |sql: String| -> Result<(), String> {
            let file = format!("{}.pairs-{}.parquet", keys_file.to_string_lossy(), pair_files.len());
            c.run(&format!("copy ({sql}) to {} (format parquet)", lit(&file)))?;
            pair_files.push(file);
            Ok(())
        };
        for r in &RULES {
            c.run(&format!("create or replace temp view mp_k as select k, id from mp_keys where ix = {}", lit(r.ix)))?;
            let Some(rel) = idx.relation_for(c, r.ix, "mp_k", 512)? else { continue };
            // Keys held by few records only; pairs between different records. In steps, so each one can spill to disk.
            c.run(&format!(
                "copy (select distinct k, id from (select i.k, i.id from {rel} i semi join mp_k q on q.k = i.k union all select k, id from mp_k)) to {} (format parquet)",
                lit(&hits_file)
            ))?;
            add_pairs(format!(
                "      with hits as (select * from read_parquet({})),
           few as (select k from hits group by k having count(*) between 2 and {MAX_SHARED})
      select distinct least(q.id, h.id) as a, greatest(q.id, h.id) as b, {}::double as score, {} as reason
      from (select * from mp_k semi join few using (k)) q join (select * from hits semi join few using (k)) h on h.k = q.k and h.id <> q.id",
                lit(&hits_file),
                js_number(r.score),
                lit(r.reason)
            ))?;
        }
        // The same name at the same canonical company (the AI clean-up's company groups: "Ave1" and avenir.ie).
        if let Some(g) = &groups {
            add_pairs(format!(
                "      with g as (select lower(variant) as variant, canonical from {g} where variant is not null and canonical is not null),
           sc as (select s.id, {nk} as nk, g.canonical from mp_scope s join g on g.variant = {ck}),
           pc as (select p.id, {nk} as nk, g.canonical from {people} p join g on g.variant = {ck} where g.canonical in (select canonical from sc))
      select distinct least(sc.id, pc.id) as a, greatest(sc.id, pc.id) as b, 0.9::double as score, {} as reason
      from sc join pc on pc.canonical = sc.canonical and pc.nk = sc.nk and pc.id <> sc.id where sc.nk is not null",
                lit(NAME_CO_REASON),
                nk = PERSON_NK,
                ck = PERSON_CK,
            ))?;
        }
        // Near matches: people at the same company domain with similar names (not caught above).
        c.run("create or replace temp view mp_k as select k, id from mp_keys where ix = 'domain'")?;
        let dom = if near { idx.relation_for(c, "domain", "mp_k", 512)? } else { None };
        if let Some(dom) = dom {
            add_pairs(format!(
                "      with peers as (select i.k, i.id from {dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, 0.5 + 0.4 * jaro_winkler_similarity(q.nk, p.nk) as score, {} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from {people} where id in (select id from peers)) p on p.id = pp.id
      where q.nk is not null and p.nk is not null and q.nk <> p.nk and jaro_winkler_similarity(q.nk, p.nk) >= 0.88
        and (split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1) or left(q.nk, 1) = left(p.nk, 1))",
                lit(NEAR_REASON)
            ))?;
            // Nicknames (Bob and Robert Smith at the same company): a possible duplicate for review, never merged on its own.
            add_pairs(format!(
                "      with peers as (select i.k, i.id from {dom} i semi join mp_k q on q.k = i.k),
           small as (select k from peers group by k having count(*) <= 200)
      select least(q.id, p.id) as a, greatest(q.id, p.id) as b, {}::double as score, {} as reason
      from (select m.id, m.k, name_key(coalesce(s.full_name, concat_ws(' ', s.first_name, s.last_name))) as nk from mp_k m join mp_scope s on s.id = m.id) q
      join (select pe.k, pe.id from peers pe semi join small using (k)) pp on pp.k = q.k and pp.id <> q.id
      join (select id, name_key(coalesce(full_name, concat_ws(' ', first_name, last_name))) as nk from {people} where id in (select id from peers)) p on p.id = pp.id
      where contains(q.nk, ' ') and contains(p.nk, ' ') and split_part(q.nk, ' ', -1) = split_part(p.nk, ' ', -1)
        and split_part(q.nk, ' ', 1) <> split_part(p.nk, ' ', 1) and list_contains(first_variants(split_part(q.nk, ' ', 1)), split_part(p.nk, ' ', 1))",
                js_number(NICKNAME_SCORE),
                lit(NICKNAME_REASON)
            ))?;
        }
        if pair_files.is_empty() {
            return Ok(vec![]);
        }
        let rows = score_core(
            c,
            &format!("read_parquet([{}])", pair_files.iter().map(|f| lit(f)).collect::<Vec<_>>().join(", ")),
            people,
            people,
            &keys_file.to_string_lossy(),
            hooks,
            groups.as_deref(),
            true,
        )?;
        Ok(finish(rows, hooks, true).into_iter().filter(|r| r.qualifies()).map(|r| Pair { a: r.a, b: r.b, score: r.score, reasons: r.reasons }).collect())
    })();
    let _ = c.run("drop view if exists mp_scope; drop view if exists mp_keys; drop view if exists mp_pairs; drop view if exists mp_k");
    let _ = std::fs::remove_file(&keys_file);
    let _ = std::fs::remove_file(&hits_file);
    for f in &pair_files {
        let _ = std::fs::remove_file(f);
    }
    out
}

/// Scores candidate pairs (`pairs`: a relation with a, b, score, reason; a row per rule that found the pair) for the
/// people in `people`; `base` names its work files. The best MAX_PAIRS pairs, PER_RECORD per person at most. No hooks.
pub fn score_pairs(c: &DuckConn, pairs: &str, people: &str, base: &str) -> Result<Vec<Pair>, String> {
    let rows = score_core(c, pairs, people, people, base, &MatchHooks::default(), None, true)?;
    Ok(finish(rows, &MatchHooks::default(), true).into_iter().filter(|r| r.qualifies()).map(|r| Pair { a: r.a, b: r.b, score: r.score, reasons: r.reasons }).collect())
}

/// The rules' evidence for given pairs (a relation with a, b), worked out from both people's fields as the key
/// indexes and blocking would have found it: (a, b, score, reason) rows. `groups`: the company groups relation.
/// Mailbox providers' domains are left in here, so the scoring can say that's why a pair no longer qualifies.
pub fn evidence_sql(pairs: &str, people: &str, groups: Option<&str>) -> String {
    let canon = match groups {
        Some(g) => format!("(select canonical from {g} gg where lower(gg.variant) = {PERSON_CK} limit 1)"),
        None => "null::varchar".into(),
    };
    format!(
        "(with p as (select distinct least(a, b) as a, greatest(a, b) as b from {pairs} where a is not null and b is not null and a <> b),
  l as (select id, {PERSON_NK} as nk, lower(company_domain) as cd, coalesce(lower(company_domain), co_key(company_name)) as ck, {canon} as canon,
      postcode_of(extra) as pc,
      list_distinct(list_filter([phone] || coalesce(other_phones, []), x -> starts_with(x, '+'))) as ph,
      list_distinct(list_filter({SOCIAL_LIST_SQL}, s -> s is not null)) as so
    from {people} where id in (select a from p union select b from p)),
  x as (select p.a, p.b, la.nk as na, lb.nk as nb, la.cd as cda, lb.cd as cdb, la.ck as cka, lb.ck as ckb, la.canon as ca, lb.canon as cb,
      la.pc as pca, lb.pc as pcb, la.ph as pha, lb.ph as phb, la.so as soa, lb.so as sob,
      case when la.nk is not null and lb.nk is not null then jaro_winkler_similarity(la.nk, lb.nk) end as jw
    from p join l la on la.id = p.a join l lb on lb.id = p.b)
  select a, b, 0.97::double as score, {social} as reason from x where list_has_any(soa, sob)
  union all select a, b, 0.95, {phone} from x where list_has_any(pha, phb)
  union all select a, b, 0.9, {name_co} from x where na = nb and (cka = ckb or ca = cb)
  union all select a, b, 0.85, {postcode} from x where na = nb and pca = pcb
  union all select a, b, 0.5 + 0.4 * jw, {near} from x where cda = cdb and na <> nb and jw >= 0.88 and (split_part(na, ' ', -1) = split_part(nb, ' ', -1) or left(na, 1) = left(nb, 1))
  union all select a, b, {nick}, {nick_reason} from x where cda = cdb and contains(na, ' ') and contains(nb, ' ') and split_part(na, ' ', -1) = split_part(nb, ' ', -1)
    and split_part(na, ' ', 1) <> split_part(nb, ' ', 1) and list_contains(first_variants(split_part(na, ' ', 1)), split_part(nb, ' ', 1)))",
        social = lit(SOCIAL_REASON),
        phone = lit(PHONE_REASON),
        name_co = lit(NAME_CO_REASON),
        postcode = lit(POSTCODE_REASON),
        near = lit(NEAR_REASON),
        nick = js_number(NICKNAME_SCORE),
        nick_reason = lit(NICKNAME_REASON),
    )
}

/// Checks existing pairs (a relation with a, b) again with today's rules: each pair whose two people are both in
/// `people` comes back with its score and reasons now and, when it no longer qualifies, why. `census` is the people
/// relation company-domain sizes are counted in (the whole directory); `base` names the work files.
pub fn rescore_pairs(c: &DuckConn, pairs: &str, people: &str, census: &str, base: &str, hooks: &MatchHooks) -> Result<Vec<Rescored>, String> {
    let groups = match &hooks.company_groups {
        Some(g) => g(c)?,
        None => None,
    };
    let ev = format!("{base}.evidence.parquet");
    let out = (|| {
        c.run(&format!("copy (select * from {}) to {} (format parquet)", evidence_sql(pairs, people, groups.as_deref()), lit(&ev)))?;
        let rows = score_core(c, &format!("read_parquet({})", lit(&ev)), people, census, base, hooks, groups.as_deref(), false)?;
        let mut out = finish(rows, hooks, false);
        // Pairs with no evidence at all (both people there, nothing shared any more).
        let seen: std::collections::HashSet<(i64, i64)> = out.iter().map(|r| (r.a, r.b)).collect();
        let both = c.rows(
            &format!(
                "select distinct least(a, b) as a, greatest(a, b) as b from {pairs} p where a <> b
                   and least(a, b) in (select id from {people}) and greatest(a, b) in (select id from {people})"
            ),
            &[],
        )?;
        for r in both {
            let (a, b) = (r.get("a").and_then(Value::as_i64).unwrap_or(0), r.get("b").and_then(Value::as_i64).unwrap_or(0));
            if !seen.contains(&(a, b)) {
                out.push(Rescored { a, b, score: 0.0, reasons: vec![], why_not: Some(WHY_WEAK) });
            }
        }
        out.sort_by_key(|x| (x.a, x.b));
        Ok(out)
    })();
    let _ = std::fs::remove_file(&ev);
    out
}

/// The scoring itself (score_pairs, person_pairs and rescore_pairs): candidate rows (a, b, score, reason) combined
/// per pair, with the owner's gates worked out. `limited`: only pairs that qualify (or wait for the title hook), the
/// best MAX_PAIRS with PER_RECORD per person; else every pair with its gate.
#[allow(clippy::too_many_arguments)]
fn score_core(c: &DuckConn, pairs: &str, people: &str, census: &str, base: &str, hooks: &MatchHooks, groups: Option<&str>, limited: bool) -> Result<Vec<Map<String, Value>>, String> {
    c.run(&format!("create or replace temp view mp_pairs as select a, b, score, reason from {pairs}"))?;
    // Keep pairs whose records both still exist; phone matches need similar names; combine the rules of each pair. In
    // steps through Parquet files, so no step holds more than a small hash table and each can spill:
    //   1. the people in a pair: what the rules and gates read (name, company, junk, title, emails, phones, profiles),
    //      and how many people share each of their company domains;
    //   2. each pair once, both people looked up by id (hash joins), its reasons as a bit mask (bit i for REASONS[i];
    //      their number is the mask's bit count) and its gates;
    //   3. the best pairs, the reasons spelt out for those only.
    let live_file = format!("{base}.live.parquet");
    let sizes_file = format!("{base}.sizes.parquet");
    let scored_file = format!("{base}.scored.parquet");
    let reasons = reason_list();
    let canon = match groups {
        Some(g) => format!("(select canonical from {g} gg where lower(gg.variant) = {PERSON_CK} limit 1)"),
        None => "null::varchar".into(),
    };
    let name_rules = [NAME_CO_REASON, NEAR_REASON, NICKNAME_REASON, POSTCODE_REASON].iter().map(|r| lit(r)).collect::<Vec<_>>().join(", ");
    let company_rules = [NAME_CO_REASON, NEAR_REASON, NICKNAME_REASON].iter().map(|r| lit(r)).collect::<Vec<_>>().join(", ");
    let out = (|| {
        c.run(&format!(
            "copy (select id, {PERSON_NK} as nk, coalesce(full_name, concat_ws(' ', first_name, last_name)) as name,
          case when not mail_host_domain(company_domain) then lower(company_domain) end as cd, mail_host_domain(company_domain) as mh,
          coalesce({canon}, {PERSON_CK}) as canon,
          junk_name(full_name, first_name, last_name) is not null as junk,
          title, nullif(trim(regexp_replace(lower(strip_accents(coalesce(title, ''))), '[^a-z0-9]+', ' ', 'g')), '') as tk,
          list_distinct(list_filter([lower(email)] || list_transform(coalesce(other_emails, []), e -> lower(e)), e -> e is not null)) as em,
          list_distinct(list_filter([phone] || coalesce(other_phones, []), x -> starts_with(x, '+'))) as ph,
          list_distinct(list_filter({SOCIAL_LIST_SQL}, s -> s is not null)) as so
        from {people} where id in (select a from mp_pairs union select b from mp_pairs)) to {} (format parquet)",
            lit(&live_file)
        ))?;
        // How many people share each company domain (rule 3), counted over the whole directory.
        c.run(&format!(
            "copy (select lower(company_domain) as cd, count(*) as n from {census}
          where lower(company_domain) in (select cd from read_parquet({live}) where cd is not null) group by 1) to {} (format parquet)",
            lit(&sizes_file),
            live = lit(&live_file),
        ))?;
        c.run(&format!(
            "copy (
        select a, b, bool_or(kept) as any_kept, bool_or(mh_block) as mh, max(score) filter (where kept) as best,
          coalesce(bit_or(bit) filter (where kept), 0::bigint) as rm0, bool_or(conflict) as conflict,
          bool_and(not kept or reason in ({name_rules})) as name_only,
          any_value(junk) as junk, any_value(big) as big, any_value(sh_phone) as sh_phone, any_value(sh_email) as sh_email,
          any_value(sh_social) as sh_social, any_value(sh_title) as sh_title
        from (
          select p.a, p.b, p.score, p.reason, 1::bigint << (list_position({reasons}, p.reason) - 1) as bit,
            (p.reason <> {phone} or (la.nk is not null and lb.nk is not null and jaro_winkler_similarity(la.nk, lb.nk) >= 0.9))
              and not (p.reason in ({company_rules}) and (la.mh or lb.mh)) as kept,
            p.reason in ({company_rules}) and (la.mh or lb.mh) as mh_block,
            -- A shared phone and name at two different companies is likely a switchboard or a namesake: review, not merge.
            coalesce(la.cd <> lb.cd and la.canon is distinct from lb.canon, false) and p.reason <> {social} as conflict,
            la.junk or lb.junk as junk,
            coalesce(la.cd = lb.cd and (coalesce(sz.n, 0) > {BIG_DOMAIN} or regexp_matches(la.cd, {edu})), false) as big,
            coalesce(list_has_any(la.ph, lb.ph), false) as sh_phone, coalesce(list_has_any(la.em, lb.em), false) as sh_email,
            coalesce(list_has_any(la.so, lb.so), false) as sh_social, coalesce(la.tk = lb.tk, false) as sh_title
          from mp_pairs p join read_parquet({live}) la on la.id = p.a join read_parquet({live}) lb on lb.id = p.b
            left join read_parquet({sizes}) sz on sz.cd = la.cd)
        group by a, b) to {} (format parquet)",
            lit(&scored_file),
            phone = lit(PHONE_REASON),
            social = lit(SOCIAL_REASON),
            edu = lit(EDU_DOMAIN_RE),
            live = lit(&live_file),
            sizes = lit(&sizes_file),
        ))?;
        let email_bit = format!("(1::bigint << (list_position({reasons}, {}) - 1))", lit(EMAIL_REASON));
        let title_bit = format!("(1::bigint << (list_position({reasons}, {}) - 1))", lit(TITLE_REASON));
        let title_hook = hooks.title_similarity.is_some();
        let select = format!(
            "select a, b, score, gate, rm from (
          select *, case when best is null then null else least(case when conflict then 0.85 else 0.99 end, best + 0.03 * (bit_count(rm) - 1)) end as score from (
            select *, rm0 | case when any_kept and sh_email then {email_bit} else 0 end | case when any_kept and sh_title then {title_bit} else 0 end as rm,
              case when junk then 'junk' when not any_kept and mh then 'mail_host' when not any_kept then 'weak'
                when big and name_only and not (sh_phone or sh_email or sh_social or sh_title) then 'big' end as gate
            from read_parquet({})))",
            lit(&scored_file)
        );
        // Titles and names for the pairs handed back only (the hooks read them).
        let spelt = |inner: &str| {
            format!(
                "select q.a, q.b, q.score, q.gate, la.title as ta, lb.title as tb, la.name as na, lb.name as nb,
                   list_filter({reasons}, (x, i) -> (q.rm >> (i - 1)) & 1 = 1) as reasons
                 from ({inner}) q join read_parquet({live}) la on la.id = q.a join read_parquet({live}) lb on lb.id = q.b",
                live = lit(&live_file)
            )
        };
        if !limited {
            return c.rows(&spelt(&select), &[]);
        }
        let best = format!(
            "select * from ({select}) where score >= {} and (gate is null or (gate = 'big' and {title_hook}))
       qualify row_number() over (partition by a order by score desc, b) <= {PER_RECORD}
       order by score desc, a, b limit {MAX_PAIRS}",
            js_number(REVIEW)
        );
        c.rows(&format!("{} order by q.score desc, q.a, q.b", spelt(&best)), &[])
    })();
    let _ = std::fs::remove_file(&live_file);
    let _ = std::fs::remove_file(&sizes_file);
    let _ = std::fs::remove_file(&scored_file);
    out
}

/// The scored rows as pairs, with the hooks' last word: at a big domain with no other second signal, two titles the
/// title-similarity hook finds near-identical count as one; a name the "looks like a person" hook rejects never
/// matches. `limited`: the rows came from the limited query (all of them pass the rules unless waiting for a title).
fn finish(rows: Vec<Map<String, Value>>, hooks: &MatchHooks, limited: bool) -> Vec<Rescored> {
    let mut person: std::collections::HashMap<String, Option<bool>> = std::collections::HashMap::new();
    let mut looks_like_person = |name: &Option<String>| -> bool {
        let (Some(f), Some(n)) = (&hooks.junk_name, name) else { return true };
        *person.entry(n.clone()).or_insert_with(|| f(n)) != Some(false)
    };
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let a = r.get("a").and_then(Value::as_i64).unwrap_or(0);
        let b = r.get("b").and_then(Value::as_i64).unwrap_or(0);
        let mut score = f64_of(r.get("score"));
        let mut reasons = str_list(r.get("reasons"));
        let gate = s_of(&r, "gate");
        let mut why_not: Option<&'static str> = match gate.as_deref() {
            Some("junk") => Some(WHY_JUNK),
            Some("mail_host") => Some(WHY_MAIL_HOST),
            Some("weak") => Some(WHY_WEAK),
            Some("big") => Some(WHY_BIG),
            _ => None,
        };
        if why_not == Some(WHY_BIG) {
            let sim = match (&hooks.title_similarity, s_of(&r, "ta"), s_of(&r, "tb")) {
                (Some(f), Some(x), Some(y)) => f(&x, &y),
                _ => None,
            };
            if sim.is_some_and(|s| s >= TITLE_SIMILAR) {
                why_not = None;
                reasons.push(TITLE_NEAR_REASON.to_string());
                // A name and a near-identical title at a big company: a possible duplicate, never merged on its own.
                score = (score + 0.03).min(AUTO_MERGE - 0.01);
            }
        }
        if why_not.is_none() && score < REVIEW {
            why_not = Some(WHY_WEAK);
        }
        if why_not.is_none() && (!looks_like_person(&s_of(&r, "na")) || !looks_like_person(&s_of(&r, "nb"))) {
            why_not = Some(WHY_NOT_PERSON);
        }
        if limited && why_not.is_some() {
            continue;
        }
        out.push(Rescored { a, b, score, reasons, why_not });
    }
    out
}

/// Candidate pairs between the companies with keys in `scope_keys` (a relation with column key) and every company in
/// `companies` (all of them against each other when None).
pub fn company_pairs(c: &DuckConn, companies: &str, scope_keys: Option<&str>) -> Result<Vec<CompanyPair>, String> {
    let block = "coalesce(country, '') || '|' || coalesce(lower(city), '') || '|' || split_part(co_key(name), ' ', 1)";
    let scope = scope_keys.map(|s| format!("where key in (select key from {s})")).unwrap_or_default();
    let rows = c.rows(
        &format!(
            "with c as (select key, name, domain, website, phone, city, country, co_key(name) as ck, {block} as blk from {companies} where co_key(name) is not null and city is not null),
     s as (select * from c {scope}),
     big as (select blk from c group by blk having count(*) > 200),
     pairs as (
       select least(s.key, o.key) as a, greatest(s.key, o.key) as b,
         jaro_winkler_similarity(s.ck, o.ck) as jw,
         s.domain is not null and o.domain is not null and s.domain <> o.domain as two_domains,
         (s.website is not null and s.website = o.website) or (s.phone is not null and s.phone = o.phone) as same_contact,
         s.ck = o.ck as same_name
       from s join c o on o.blk = s.blk and o.key <> s.key
       where s.blk not in (select blk from big)),
     scored as (
       select a, b,
         least(0.99, greatest(0, case when same_name and not two_domains then 0.96 else 0.55 + 0.4 * jw end
           + case when same_contact then 0.05 else 0 end - case when two_domains then 0.3 else 0 end)) as score,
         list_filter([case when same_name then 'Same name in the same place' else 'Similar name in the same place' end,
           case when same_contact then 'Same website or phone' end, case when two_domains then 'Different websites' end], x -> x is not null) as reasons
       from pairs where jw >= 0.88)
     select distinct a, b, score, reasons from scored where score >= {}
     qualify row_number() over (partition by a order by score desc, b) <= {PER_RECORD}
     order by score desc limit {}",
            js_number(REVIEW),
            MAX_REVIEW * 2
        ),
        &[],
    )?;
    Ok(rows
        .iter()
        .map(|r| CompanyPair {
            a: r.get("a").and_then(Value::as_str).unwrap_or_default().to_string(),
            b: r.get("b").and_then(Value::as_str).unwrap_or_default().to_string(),
            score: f64_of(r.get("score")),
            reasons: str_list(r.get("reasons")),
        })
        .collect())
}
