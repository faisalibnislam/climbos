//! The local models' pass over a company's website facts (stage 2b): apps/mac/src/engine/models/service.ts
//! refineFacts with packages/leads/src/models people.ts (findPeopleWithModels), titles.ts (TitleClassifier),
//! industries.ts (IndustryClassifier) and summary.ts (companySummary). Enrichment calls it after the website is read
//! (people.rs, `PeopleDeps.refine_facts`), with the pages kept for it.
//!
//! Each step runs only when its switch is on (Admin › AI models: people, people_qwen, titles, industry, summaries) and
//! its model is installed for this Mac's tier; nothing runs while the models are paused (low battery, memory), and at
//! most two companies use the models at once (one on battery). A step that fails is logged and the rest go on.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

use climbos_directory::aiclean::labelled::{industry_descriptions, labelled_titles, nearest, IndustryText, TitleLabel};
use climbos_directory::aiclean::models::{CleanModels, Entity, Has, Versions};
use climbos_directory::aiclean::round3;
use climbos_directory::clean::titles::{department_of_title, seniority_of_title};
use serde_json::{json, Map, Value};

use super::people::RefineFn;
use super::StepLog;
use crate::js_re;
use crate::tasks::leads::extract::looks_like_name;
use crate::tasks::leads::text::{joined_text, page_text};

/// The model switches refineFacts reads.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Switches {
    pub people: bool,
    pub people_qwen: bool,
    pub titles: bool,
    pub industry: bool,
    pub summaries: bool,
}

impl Switches {
    pub fn from_map(m: &std::collections::BTreeMap<String, bool>) -> Switches {
        let on = |k: &str| m.get(k).copied().unwrap_or(false);
        Switches { people: on("people"), people_qwen: on("people_qwen"), titles: on("titles"), industry: on("industry"), summaries: on("summaries") }
    }

    /// The steps asked for, in order ("people", "titles", "industry", "summaries").
    pub fn wanted(&self) -> Vec<&'static str> {
        [("people", self.people), ("titles", self.titles), ("industry", self.industry), ("summaries", self.summaries)].into_iter().filter(|x| x.1).map(|x| x.0).collect()
    }
}

// ---------------------------------------------------------------- UTF-16 text (the models' offsets)

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)` in UTF-16 units.
fn slice16(s: &str, n: usize) -> String {
    let u: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&u)
}

fn last_nl(u: &[u16], before: isize) -> isize {
    // lastIndexOf("\n", before): the last newline at or before `before`.
    if before < 0 {
        return -1;
    }
    let to = (before as usize).min(u.len().saturating_sub(1));
    (0..=to).rev().find(|&i| u.get(i) == Some(&10)).map_or(-1, |i| i as isize)
}

fn next_nl(u: &[u16], from: usize) -> Option<usize> {
    (from..u.len()).find(|&i| u[i] == 10)
}

fn text16(u: &[u16], a: usize, b: usize) -> String {
    String::from_utf16_lossy(&u[a.min(u.len())..b.min(u.len()).max(a.min(u.len()))])
}

// ---------------------------------------------------------------- people.ts

/// A person the models found.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelPerson {
    pub name: String,
    pub role: Option<String>,
    pub found_on: String,
    pub source: &'static str,
    pub confidence: f64,
}

/// A person the rules found.
#[derive(Debug, Clone, PartialEq)]
pub struct RulesPerson {
    pub name: String,
    pub role: Option<String>,
    pub found_on: String,
}

#[derive(Debug, Default)]
pub struct PeopleOutcome {
    pub added: Vec<ModelPerson>,
    /// Titles for people the rules found without one, by personKey.
    pub roles: HashMap<String, (String, &'static str, f64)>,
    /// Pages read: (url, gliner, qwen).
    pub read: Vec<(String, bool, bool)>,
}

/// personKey: a name for matching (no titles like "Dr", accents, case or punctuation).
pub fn person_key(name: &str) -> String {
    let s = js_re!(r"^(?:(?:mr|mrs|ms|miss|mx|dr|prof|sir|dame|rev|hon)\.?\s+)+", i).replace(name, "");
    let s = crate::search::lexicon::decompose(&s, true);
    let s = js_re!(r"\p{M}").replace_all(&s, "").to_lowercase();
    let s = js_re!(r"[^a-z ]+").replace_all(&s, " ");
    js_re!(r"\s+").replace_all(&s, " ").trim().to_string()
}

/// peoplePageKind: "team" for a team, people or leadership page, "about" for about, company, contact and imprint pages.
pub fn people_page_kind(url: &str) -> Option<&'static str> {
    let u = url::Url::parse(url).ok()?;
    let segs: Vec<String> = u.path().split('/').filter(|s| !s.is_empty()).map(|s| js_re!(r"\.(html?|php|aspx?)$", i).replace(s, "").into_owned()).collect();
    let team = js_re!(
        r"^(team|teams|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|leadership-team|management|management-team|board|board-of-directors|directors|founders?|partners|our-partners|attorneys|lawyers|professionals|experts|advisors|advisers|governance|executives?|executive-team|crew|equipo|equipe|equipa|nosotros|wir|ueber-uns|uber-uns|team-und-kontakt|ansprechpartner|medewerkers|over-ons|organisation|organization|who-we-are|our-story)$",
        i
    );
    let team_word = js_re!(r"(^|-)(team|people|leadership|staff|partners|attorneys|board)(-|$)", i);
    if segs.iter().any(|s| team.is_match(s) || team_word.is_match(s)) {
        return Some("team");
    }
    let about = js_re!(r"^(about|about-us|aboutus|company|qui-sommes-nous|chi-siamo|quienes-somos|sobre|sobre-nos|uber|ueber|om-oss|om-os|meista|impressum|imprint|contact|contact-us|kontakt)$", i);
    if segs.iter().any(|s| about.is_match(s) || js_re!(r"^about-", i).is_match(s)) {
        return Some("about");
    }
    None
}

/// nameLikeCount: headings and short lines that read as a person's name.
pub fn name_like_count(html: &str) -> usize {
    let t = page_text(html);
    let mut names = HashSet::new();
    for h in &t.headings {
        if let Some(n) = (len16(h) <= 60).then(|| looks_like_name(h)).flatten() {
            names.insert(person_key(&n));
        }
    }
    for l in &t.lines {
        if let Some(n) = (len16(l) <= 40).then(|| looks_like_name(l)).flatten() {
            names.insert(person_key(&n));
        }
    }
    names.len()
}

/// pairTitles: each person span with the job title next to it (the nearest after within 160, else before within 80).
pub fn pair_titles(entities: &[Entity]) -> Vec<(Entity, Option<Entity>)> {
    let mut sorted: Vec<&Entity> = entities.iter().collect();
    sorted.sort_by_key(|e| e.start);
    let persons: Vec<&Entity> = sorted.iter().copied().filter(|e| e.label == "person").collect();
    let titles: Vec<(usize, &Entity)> = sorted.iter().copied().filter(|e| e.label == "job title").enumerate().collect();
    let mut used: HashSet<usize> = HashSet::new();
    persons
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let next = persons.get(i + 1).map_or(f64::INFINITY, |n| n.start as f64);
            let prev = if i > 0 { persons[i - 1].end as f64 } else { f64::NEG_INFINITY };
            let after = titles.iter().find(|(j, t)| !used.contains(j) && t.start >= p.end && t.start - p.end <= 160 && (t.start as f64) < next).map(|x| x.0);
            let before = titles.iter().rev().find(|(j, t)| !used.contains(j) && t.end <= p.start && p.start - t.end <= 80 && (t.end as f64) > prev).map(|x| x.0);
            let title = after.or(before);
            if let Some(j) = title {
                used.insert(j);
            }
            ((*p).clone(), title.map(|j| titles[j].1.clone()))
        })
        .collect()
}

/// quotedAuthor: a quote's author ("— Oscar Wilde", or the line after a long closing quote), not staff.
pub fn quoted_author(text: &str, start: usize) -> bool {
    let u: Vec<u16> = text.encode_utf16().collect();
    let line_start = (last_nl(&u, start as isize - 1) + 1) as usize;
    let before = text16(&u, line_start, start);
    if js_re!(r"^[-–—~―]+$").is_match(before.trim()) {
        return true;
    }
    let prev_end = line_start as isize - 1;
    let prev = if prev_end > 0 { text16(&u, (last_nl(&u, prev_end - 1) + 1) as usize, prev_end as usize).trim().to_string() } else { String::new() };
    js_re!(r#"["”»“]$"#).is_match(&prev) && len16(&prev) > 40
}

/// reviewAuthor: the next line says when ("2 weeks ago") or rates ("5 stars").
pub fn review_author(text: &str, end: usize) -> bool {
    let u: Vec<u16> = text.encode_utf16().collect();
    let Some(nl) = next_nl(&u, end) else { return false };
    let stop = next_nl(&u, nl + 1).unwrap_or(u.len());
    let next = text16(&u, nl + 1, stop);
    let next = next.trim();
    len16(next) < 40 && js_re!(r"\bago\b|\bstars?\b|★|⭐|\breview(ed)?\b|^\d{1,2}/\d{1,2}/\d{2,4}$", i).is_match(next)
}

/// lineAround: the line of `text` holding start..end.
pub fn line_around(text: &str, start: usize, end: usize) -> String {
    let u: Vec<u16> = text.encode_utf16().collect();
    let a = (last_nl(&u, start as isize - 1) + 1) as usize;
    let b = next_nl(&u, end).unwrap_or(u.len());
    text16(&u, a, b)
}

/// First and last name words ("martin larsen" for "martin norkjaer larsen").
fn ends(k: &str) -> String {
    let w: Vec<&str> = k.split(' ').collect();
    if w.len() >= 2 {
        format!("{} {}", w[0], w[w.len() - 1])
    } else {
        k.to_string()
    }
}

/// titleInName: a "name" that reads as a job title or holds one.
pub fn title_in_name(name: &str) -> bool {
    department_of_title(name).is_some_and(|d| d != "other") || seniority_of_title(name).is_some_and(|s| s != "staff")
}

fn llm_people_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "people": {
                "type": "array",
                "maxItems": 60,
                "items": { "type": "object", "properties": { "name": { "type": "string", "maxLength": 80 }, "title": { "type": "string", "maxLength": 120 } }, "required": ["name", "title"] },
            },
        },
        "required": ["people"],
    })
}

const LLM_PEOPLE_SYSTEM: &str = "You read a company's web page and list the people it presents as part of the company (staff, founders, partners, executives, board members, advisors), each with the job title shown for them. Leave out customers, testimonial authors, investors' portfolio founders and people only mentioned in passing. Copy names and titles exactly as written; use an empty title when none is shown. Never invent anyone.";

/// findPeopleWithModels: people on thin team and about pages that the rules missed (GLiNER, then Qwen when still
/// thin and `use_llm`), and titles for people the rules found without one. Err when GLiNER failed.
pub fn find_people_with_models(models: &dyn CleanModels, pages: &[(String, String)], rules: &[RulesPerson], use_llm: bool, company_name: Option<&str>) -> Result<PeopleOutcome, String> {
    const SPAN_THRESHOLD: f64 = 0.4;
    const PERSON_THRESHOLD: f64 = 0.5;
    const LLM_MAX_CHARS: usize = 7000;
    let has = models.has();
    let mut known: HashSet<String> = rules.iter().map(|p| person_key(&p.name)).collect();
    let mut known_ends: HashSet<String> = rules.iter().map(|p| ends(&person_key(&p.name))).collect();
    let company = company_name.filter(|c| !c.is_empty()).map(person_key).unwrap_or_default();
    let roleless: HashSet<String> = rules.iter().filter(|p| p.role.as_deref().is_none_or(str::is_empty)).map(|p| person_key(&p.name)).collect();
    let mut out = PeopleOutcome::default();
    if !has.entities && !(use_llm && has.llm) {
        return Ok(out);
    }
    for (url, html) in pages {
        let Some(kind) = people_page_kind(url) else { continue };
        let name_like = name_like_count(html);
        let on_page = rules.iter().filter(|p| &p.found_on == url).count();
        if on_page >= name_like {
            continue;
        }
        let text = joined_text(&page_text(html), 30_000);
        if text.is_empty() {
            continue;
        }
        let text_key = person_key(&text);
        let mut read = (url.clone(), false, false);
        let mut found = 0usize;
        let mut add = |out: &mut PeopleOutcome, raw_name: &str, raw_title: Option<&str>, source: &'static str, confidence: f64| -> bool {
            // On about pages (and in running text anywhere) a name without a title is usually someone mentioned.
            if raw_title.is_none_or(|t| t.trim().is_empty()) && kind == "about" {
                return false;
            }
            let Some(name) = looks_like_name(raw_name) else { return false };
            if !text_key.contains(&person_key(&name)) || title_in_name(&name) {
                return false;
            }
            let k = person_key(&name);
            if !company.is_empty() && (k == company || k.contains(&company) || company.contains(&k)) {
                return false;
            }
            let role = raw_title.map(|t| slice16(js_re!(r"\s+").replace_all(t, " ").trim(), 120)).filter(|r| !r.is_empty());
            if known.contains(&k) || known_ends.contains(&ends(&k)) {
                if let Some(r) = role {
                    if roleless.contains(&k) && !out.roles.contains_key(&k) {
                        out.roles.insert(k, (r, source, confidence));
                    }
                }
                return false;
            }
            known.insert(k.clone());
            known_ends.insert(ends(&k));
            out.added.push(ModelPerson { name, role, found_on: url.clone(), source, confidence: (confidence * 100.0).round() / 100.0 });
            true
        };
        if has.entities {
            read.1 = true;
            let entities = models.extract_entities(&text, &["person", "job title"], SPAN_THRESHOLD)?;
            for (person, title) in pair_titles(&entities) {
                if person.score < PERSON_THRESHOLD || quoted_author(&text, person.start) || review_author(&text, person.end) {
                    continue;
                }
                // A name with no title next to it counts only on a short line of its own (a card).
                if title.is_none() && len16(&line_around(&text, person.start, person.end)) > 60 {
                    continue;
                }
                if add(&mut out, &person.text, title.as_ref().map(|t| t.text.as_str()), "gliner", person.score) {
                    found += 1;
                }
            }
        }
        if use_llm && has.llm && ((on_page + found) as f64) < name_like as f64 / 2.0 && len16(&text) <= LLM_MAX_CHARS {
            read.2 = true;
            let r = models.generate_json(&format!("Page: {url}\n\n{text}"), &llm_people_schema(), LLM_PEOPLE_SYSTEM, 1200);
            for p in r.as_ref().and_then(|r| r["people"].as_array()).cloned().unwrap_or_default() {
                if let Some(n) = p["name"].as_str().filter(|n| !n.is_empty()) {
                    add(&mut out, n, p["title"].as_str(), "qwen", 0.6);
                }
            }
        }
        out.read.push(read);
    }
    Ok(out)
}

// ---------------------------------------------------------------- titles.ts, industries.ts, summary.ts

pub const TITLE_THRESHOLD: f64 = 0.85;
pub const TITLE_SENIORITY_THRESHOLD: f64 = 0.9;

/// A title placed by e5: (department, seniority, score).
pub type TitleVerdict = Option<(&'static str, Option<&'static str>, f64)>;

/// contactSeniority: the contact's level for a title-rules level.
pub fn contact_seniority(s: Option<&str>) -> Option<&'static str> {
    match s? {
        "owner" | "founder" | "partner" => Some("owner"),
        "c_suite" | "vp" | "head" | "director" => Some("director"),
        "manager" => Some("manager"),
        _ => Some("staff"),
    }
}

/// e5 vectors kept per model version (TitleClassifier and IndustryClassifier keep theirs for the app's life).
type Vectors = Arc<Vec<Vec<f32>>>;

fn vectors_for(kind: &str, models: &dyn CleanModels, texts: impl FnOnce() -> Vec<String>) -> Result<Vectors, String> {
    static V: OnceLock<Mutex<HashMap<String, Vectors>>> = OnceLock::new();
    let key = format!("{kind}:{}", models.versions().embed.unwrap_or_default());
    let cache = V.get_or_init(Default::default);
    if let Some(v) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return Ok(v.clone());
    }
    let v = Arc::new(models.embed(&texts())?);
    cache.lock().unwrap_or_else(|e| e.into_inner()).insert(key, v.clone());
    Ok(v)
}

fn title_labels() -> &'static [TitleLabel] {
    static L: OnceLock<Vec<TitleLabel>> = OnceLock::new();
    L.get_or_init(labelled_titles)
}

/// TitleClassifier.classify, the model's part: each title the rules give no department gets the nearest labelled
/// title's (at TITLE_THRESHOLD or more), and its level too when the rules found none and it's that close.
pub fn classify_titles(models: &dyn CleanModels, titles: &[String]) -> Result<Vec<TitleVerdict>, String> {
    let mut out: Vec<TitleVerdict> = vec![None; titles.len()];
    let rules = |t: &str| (seniority_of_title(t), department_of_title(t).filter(|d| *d != "other"));
    let todo: Vec<(usize, String)> = titles.iter().enumerate().map(|(i, t)| (i, t.trim().to_string())).filter(|(_, t)| !t.is_empty() && rules(t).1.is_none()).collect();
    if todo.is_empty() || !models.has().embed {
        return Ok(out);
    }
    let labels = title_labels();
    let vectors = vectors_for("titles", models, || labels.iter().map(|l| format!("query: {}", l.title)).collect())?;
    let asked = models.embed(&todo.iter().map(|(_, t)| format!("query: {t}")).collect::<Vec<_>>())?;
    for (n, (i, t)) in todo.iter().enumerate() {
        let Some(q) = asked.get(n) else { continue };
        let Some(best) = nearest(q, &vectors, 1).first().copied() else { continue };
        if best.score < TITLE_THRESHOLD {
            continue;
        }
        let label = &labels[best.index];
        let sen = rules(t).0;
        let seniority = if sen.is_none_or(|s| s == "staff") && best.score >= TITLE_SENIORITY_THRESHOLD { Some(label.seniority) } else { sen };
        out[*i] = Some((label.department, seniority, round3(best.score)));
    }
    Ok(out)
}

/// industryQuery: title, description, then the first part of the about or home page's text.
pub fn industry_query(title: Option<&str>, description: Option<&str>, text: &str, max: usize) -> String {
    let parts: Vec<&str> = [title, description, Some(text)].into_iter().flatten().filter(|x| !x.trim().is_empty()).collect();
    slice16(&js_re!(r"\s+").replace_all(&parts.join(". "), " "), max)
}

fn industry_names() -> &'static [IndustryText] {
    static N: OnceLock<Vec<IndustryText>> = OnceLock::new();
    N.get_or_init(industry_descriptions)
}

/// IndustryClassifier.top: the k nearest standard industries with their scores.
pub fn top_industries(models: &dyn CleanModels, text: &str, k: usize) -> Result<Vec<(String, f64)>, String> {
    if text.trim().is_empty() || !models.has().embed {
        return Ok(vec![]);
    }
    let names = industry_names();
    let vectors = vectors_for("industries", models, || names.iter().map(|n| format!("passage: {}", n.text)).collect())?;
    let q = models.embed(&[format!("query: {text}")])?;
    let Some(q) = q.first() else { return Ok(vec![]) };
    Ok(nearest(q, &vectors, k).iter().map(|n| (names[n.index].name.clone(), round3(n.score))).collect())
}

const SUMMARY_SYSTEM: &str = "You write one plain sentence (at most 25 words) saying what a company does and for whom, from its own website text. No marketing words, no claims that aren't in the text. Answer only with JSON.";

/// companySummary: one sentence from the site's own words by the tier's Qwen; None without one or without text.
pub fn company_summary(models: &dyn CleanModels, name: &str, title: Option<&str>, description: Option<&str>, text: &str) -> Option<String> {
    if !models.has().llm {
        return None;
    }
    let joined: Vec<&str> = [title, description, Some(text)].into_iter().flatten().filter(|x| !x.is_empty()).collect();
    let text = slice16(&joined.join("\n"), 4000);
    if len16(text.trim()) < 40 {
        return None;
    }
    let schema = json!({ "type": "object", "properties": { "summary": { "type": "string", "maxLength": 160 } }, "required": ["summary"] });
    let r = models.generate_json(&format!("Company: {name}\n\nWebsite text:\n{text}"), &schema, SUMMARY_SYSTEM, 120)?;
    let s = js_re!(r"\s+").replace_all(r["summary"].as_str()?, " ").trim().to_string();
    (!s.is_empty()).then(|| slice16(&s, 200))
}

// ---------------------------------------------------------------- refineFacts

fn step(log: &mut Vec<StepLog>, now: &dyn Fn() -> f64, source: &str, run: impl FnOnce() -> Result<(Vec<&'static str>, String, Option<f64>), String>) {
    let t = now();
    match run() {
        Ok((fields, note, confidence)) => log.push(StepLog::new(source, true, &fields, confidence, 0.0, now() - t).note(note)),
        Err(e) => log.push(StepLog::new(source, false, &[], None, 0.0, now() - t).error(slice16(&e, 300))),
    }
}

fn opt_str(v: &Value) -> Option<&str> {
    v.as_str()
}

/// refineFacts' steps on `facts` (the website's facts with their kept `pages`), changed in place: more people and
/// their titles, departments and levels, the industry and a one-line summary. `summary_source` names the summary's
/// model. Returns the steps' log (empty when no step is switched on).
pub fn refine_with(models: &dyn CleanModels, sw: Switches, facts: &mut Value, company_name: Option<&str>, summary_source: &str, now: &dyn Fn() -> f64) -> Vec<StepLog> {
    let wanted = sw.wanted();
    if wanted.is_empty() {
        return vec![];
    }
    let t0 = now();
    let has: Has = models.has();
    let mut log: Vec<StepLog> = Vec::new();
    let pages: Vec<(String, String)> = facts["pages"].as_array().map(|a| a.iter().map(|p| (p["url"].as_str().unwrap_or("").to_string(), p["html"].as_str().unwrap_or("").to_string())).collect()).unwrap_or_default();
    if !facts["people"].is_array() {
        facts["people"] = json!([]);
    }
    if sw.people && (has.entities || has.llm) {
        step(&mut log, now, "local_people", || {
            let rules: Vec<RulesPerson> = facts["people"].as_array().map(|a| a.iter().map(|p| RulesPerson { name: p["name"].as_str().unwrap_or("").into(), role: p["role"].as_str().map(str::to_string), found_on: p["foundOn"].as_str().unwrap_or("").into() }).collect()).unwrap_or_default();
            let out = find_people_with_models(models, &pages, &rules, sw.people_qwen && has.llm, company_name)?;
            let people = facts["people"].as_array_mut().expect("an array");
            for p in &out.added {
                people.push(json!({ "name": p.name, "role": p.role, "foundOn": p.found_on, "email": null, "linkedin": null, "source": p.source, "confidence": p.confidence }));
            }
            for p in people.iter_mut() {
                if p["role"].as_str().is_none_or(str::is_empty) {
                    if let Some((role, _, _)) = out.roles.get(&person_key(p["name"].as_str().unwrap_or(""))) {
                        p["role"] = json!(role);
                    }
                }
            }
            let by = |s: &str| out.added.iter().filter(|p| p.source == s).count();
            let n = out.added.len();
            Ok((if n > 0 { vec!["people"] } else { vec![] }, format!("{n} more people (GLiNER {}, Qwen {}) from {} thin pages.", by("gliner"), by("qwen"), out.read.len()), (n > 0).then_some(0.7)))
        });
    }
    if sw.titles && has.embed {
        step(&mut log, now, "local_titles", || {
            let idx: Vec<usize> = facts["people"].as_array().map(|a| a.iter().enumerate().filter(|(_, p)| p["role"].as_str().is_some_and(|r| !r.trim().is_empty())).map(|(i, _)| i).collect()).unwrap_or_default();
            let roles: Vec<String> = idx.iter().map(|i| facts["people"][*i]["role"].as_str().unwrap_or("").to_string()).collect();
            let verdicts = classify_titles(models, &roles)?;
            let mut placed = 0;
            for (n, v) in verdicts.iter().enumerate() {
                let Some((dept, sen, score)) = v else { continue };
                placed += 1;
                let p = &mut facts["people"][idx[n]];
                p["department"] = json!(dept);
                p["titleConfidence"] = json!(score);
                p["seniority"] = json!(contact_seniority(*sen));
            }
            Ok((if placed > 0 { vec!["titles"] } else { vec![] }, format!("{placed} of {} titles placed by the nearest known title.", roles.len()), (placed > 0).then_some(0.7)))
        });
    }
    let about_re = js_re!(r"about|company|who-we-are|ueber|uber", i);
    let about = pages.iter().find(|(u, _)| url::Url::parse(u).is_ok_and(|x| about_re.is_match(x.path()))).or(pages.first());
    let text = about.map(|(_, h)| joined_text(&page_text(h), 1500)).unwrap_or_default();
    let title = opt_str(&facts["title"]).map(str::to_string);
    let description = opt_str(&facts["description"]).map(str::to_string);
    let mut model: Map<String, Value> = facts["model"].as_object().cloned().unwrap_or_default();
    let mut model_changed = false;
    if sw.industry && has.embed {
        step(&mut log, now, "local_industry", || {
            let top = top_industries(models, &industry_query(title.as_deref(), description.as_deref(), &text, 1200), 3)?;
            model.insert("industries".into(), Value::Array(top.iter().map(|(n, s)| json!({ "name": n, "score": s })).collect()));
            model_changed = true;
            let note = top.iter().map(|(n, s)| format!("{n} {s}")).collect::<Vec<_>>().join(", ");
            Ok((if top.is_empty() { vec![] } else { vec!["industry"] }, if note.is_empty() { "No text to judge.".into() } else { note }, top.first().map(|t| t.1)))
        });
    }
    if sw.summaries && has.llm {
        step(&mut log, now, "local_summary", || {
            let name = company_name.map(str::to_string).or_else(|| title.clone()).unwrap_or_default();
            let s = company_summary(models, &name, title.as_deref(), description.as_deref(), &text);
            if let Some(s) = &s {
                model.insert("summary".into(), json!(s));
                model.insert("summarySource".into(), json!(summary_source));
                model_changed = true;
            }
            Ok((if s.is_some() { vec!["summary"] } else { vec![] }, s.clone().unwrap_or_else(|| "Not enough text for a summary.".into()), s.is_some().then_some(0.6)))
        });
    }
    if model_changed {
        facts["model"] = Value::Object(model);
    }
    log.insert(0, StepLog::new("local_models", true, &[], None, 0.0, now() - t0).note(format!("Local models: {}.", wanted.join(", "))));
    log
}

// ---------------------------------------------------------------- this Mac's models

/// The enrichment models as service.ts models() hands them out: the first installed embedding, entity and language
/// model of this Mac's tier, each call marked in use while it runs.
struct AppModels {
    svc: Arc<crate::models::manager::service::Service>,
    embed: Option<(String, std::path::PathBuf, std::path::PathBuf)>,
    entities: Option<(String, std::path::PathBuf, std::path::PathBuf)>,
    llm: Option<(String, std::path::PathBuf)>,
}

impl AppModels {
    fn load(svc: Arc<crate::models::manager::service::Service>) -> AppModels {
        let mine = svc.for_tier_entries(&svc.tier());
        let pick = |kind: &str| mine.iter().find(|m| m.kind == kind && svc.installed(m)).cloned();
        let file = |m: &crate::models::catalog::ModelEntry, p: &str| m.files.iter().find(|f| f.path == p).map(|f| svc.path(m, f));
        let onnx = |kind: &str| pick(kind).and_then(|m| Some((m.name.clone(), file(&m, "model.onnx")?, file(&m, "tokenizer.json")?)));
        let llm = pick("llm").and_then(|m| Some((m.name.clone(), file(&m, "model.gguf")?)));
        AppModels { embed: onnx("embed"), entities: onnx("entities"), llm, svc }
    }

    fn tracked<T>(&self, name: &str, run: impl FnOnce() -> T) -> T {
        self.svc.track_start(name);
        let out = run();
        self.svc.track_end(name);
        out
    }
}

impl CleanModels for AppModels {
    fn has(&self) -> Has {
        Has { embed: self.embed.is_some(), entities: self.entities.is_some(), llm: self.llm.is_some() }
    }

    fn versions(&self) -> Versions {
        Versions { embed: self.embed.as_ref().map(|e| e.0.clone()), entities: self.entities.as_ref().map(|e| e.0.clone()), llm: self.llm.as_ref().map(|l| l.0.clone()) }
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let (name, onnx, tok) = self.embed.as_ref().ok_or("e5 isn't installed on this Mac.")?;
        let mut out: Vec<Vec<f32>> = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(256) {
            let r = self.tracked(name, || crate::models::handle("models.embed", &json!({ "onnx": onnx, "tokenizer": tok, "texts": chunk, "maxTokens": 256 }), &|_| {}))?;
            out.extend(serde_json::from_value::<Vec<Vec<f32>>>(r.get("vectors").cloned().unwrap_or(Value::Null)).map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    fn extract_entities(&self, text: &str, labels: &[&str], threshold: f64) -> Result<Vec<Entity>, String> {
        let (name, onnx, tok) = self.entities.as_ref().ok_or("GLiNER isn't installed on this Mac.")?;
        let out = self.tracked(name, || crate::models::handle("models.extract_entities", &json!({ "onnx": onnx, "tokenizer": tok, "text": text, "labels": labels, "threshold": threshold }), &|_| {}))?;
        Ok(out
            .get("entities")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|e| {
                        let text = e["text"].as_str().unwrap_or("").to_string();
                        let start = e["start"].as_u64().unwrap_or(0) as usize;
                        let end = e["end"].as_u64().map(|n| n as usize).unwrap_or(start + len16(&text));
                        Entity { label: e["label"].as_str().unwrap_or("").into(), score: e["score"].as_f64().unwrap_or(0.0), text, start, end }
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    fn generate_json(&self, prompt: &str, schema: &Value, system: &str, max_tokens: usize) -> Option<Value> {
        let (name, gguf) = self.llm.as_ref()?;
        let out = self.tracked(name, || crate::models::handle("models.generate_json", &json!({ "gguf": gguf, "prompt": prompt, "schema": schema, "system": system, "maxTokens": max_tokens, "ctx": 4096 }), &|_| {})).ok()?;
        out.get("json").cloned().filter(|v| !v.is_null())
    }
}

static ACTIVE: Mutex<usize> = Mutex::new(0);

/// service.ts slot: companies whose model work may run at once (one on battery, else two).
async fn slot(svc: &crate::models::manager::service::Service) -> SlotGuard {
    loop {
        let max = if svc.read_status(30_000).is_some_and(|s| s.on_battery) { 1 } else { 2 };
        {
            let mut a = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
            if *a < max {
                *a += 1;
                return SlotGuard;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        let mut a = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        *a = a.saturating_sub(1);
    }
}

/// The enrichment hook from this Mac's models manager, or None where there is none (tests, before the app starts it).
pub fn app_refine() -> Option<RefineFn> {
    crate::native_models::manager()?;
    Some(Arc::new(|facts: Value, company: Value| Box::pin(refine_app(facts, company))))
}

async fn refine_app(mut facts: Value, company: Value) -> Result<(Value, Vec<StepLog>), String> {
    let manager = crate::native_models::manager().ok_or("The local models aren't running.")?;
    let svc = manager.d.service.clone();
    let sw = Switches::from_map(&svc.switches().await);
    if sw.wanted().is_empty() {
        return Ok((facts, vec![]));
    }
    if let Some(why) = svc.paused_because() {
        return Ok((facts, vec![StepLog::new("local_models", false, &[], None, 0.0, 0.0).note(format!("Skipped: {why}"))]));
    }
    let started = super::real_now()();
    let _slot = slot(&svc).await;
    let summary_source = if svc.tier() == "16gb" { "qwen3-1.7b" } else { "qwen3-4b" };
    let name = company["name"].as_str().map(str::to_string);
    tokio::task::spawn_blocking(move || {
        let models = AppModels::load(svc);
        let now = super::real_now();
        let mut log = refine_with(&models, sw, &mut facts, name.as_deref(), summary_source, &*now);
        // The overall step's time includes the wait for a slot, as the TypeScript's does.
        if let Some(first) = log.first_mut() {
            first.ms = now() - started;
        }
        (facts, log)
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// GLiNER finds two people with titles on the team page; e5 answers the same unit vector for everything (so every
    /// title is placed, at score 1); Qwen writes the summary.
    struct Fake {
        calls: Mutex<Vec<String>>,
    }

    impl CleanModels for Fake {
        fn has(&self) -> Has {
            Has { embed: true, entities: true, llm: true }
        }
        fn versions(&self) -> Versions {
            Versions { embed: Some("fake-e5".into()), ..Default::default() }
        }
        fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
            self.calls.lock().unwrap().push(format!("embed {}", texts.len()));
            Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
        }
        fn extract_entities(&self, text: &str, _labels: &[&str], _t: f64) -> Result<Vec<Entity>, String> {
            self.calls.lock().unwrap().push("entities".into());
            let at = |needle: &str| text.encode_utf16().collect::<Vec<_>>().windows(len16(needle)).position(|w| w == needle.encode_utf16().collect::<Vec<_>>().as_slice()).unwrap();
            let e = |s: &str, label: &str, score: f64| Entity { text: s.into(), label: label.into(), score, start: at(s), end: at(s) + len16(s) };
            Ok(vec![e("Jane Doe", "person", 0.9), e("Managing Director", "job title", 0.8), e("Kim Lee", "person", 0.8), e("Data Wrangler", "job title", 0.7), e("Bob Smith", "person", 0.9), e("Head of Sales", "job title", 0.9)])
        }
        fn generate_json(&self, prompt: &str, _schema: &Value, _system: &str, _max: usize) -> Option<Value> {
            self.calls.lock().unwrap().push("llm".into());
            prompt.starts_with("Company:").then(|| json!({ "summary": "  Acme   makes widgets for builders.  " }))
        }
    }

    const TEAM: &str = "<html><body><h1>Our team</h1><div><h3>Jane Doe</h3><p>Managing Director</p></div><div><h3>Kim Lee</h3><p>Data Wrangler</p></div><div><h3>Bob Smith</h3><p>Head of Sales</p></div></body></html>";
    const HOME: &str = "<html><body><p>Acme Widgets makes sturdy widgets for builders and contractors across the north of England.</p></body></html>";

    #[test]
    fn the_switched_on_steps_add_people_titles_industry_and_a_summary() {
        let models = Fake { calls: Mutex::new(vec![]) };
        let mut facts = json!({
            "title": "Acme Widgets", "description": "Widgets for builders",
            "people": [{ "name": "Bob Smith", "role": null, "foundOn": "https://acme.example/team" }],
            "pages": [{ "url": "https://acme.example/", "html": HOME }, { "url": "https://acme.example/team", "html": TEAM }],
        });
        let sw = Switches { people: true, people_qwen: false, titles: true, industry: true, summaries: true };
        let log = refine_with(&models, sw, &mut facts, Some("Acme Widgets"), "qwen3-4b", &|| 0.0);
        let sources: Vec<&str> = log.iter().map(|s| s.source.as_str()).collect();
        assert_eq!(sources, vec!["local_models", "local_people", "local_titles", "local_industry", "local_summary"], "{log:?}");
        assert_eq!(log[0].note.as_deref(), Some("Local models: people, titles, industry, summaries."));
        let people = facts["people"].as_array().unwrap();
        let names: Vec<&str> = people.iter().map(|p| p["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["Bob Smith", "Jane Doe", "Kim Lee"], "{facts}");
        // Bob was found by the rules without a title: GLiNER's title fills it.
        assert_eq!(people[0]["role"], "Head of Sales");
        assert_eq!(people[1]["source"], "gliner");
        assert_eq!(people[1]["confidence"], json!(0.9));
        assert_eq!(log[1].note.as_deref(), Some("2 more people (GLiNER 2, Qwen 0) from 1 thin pages."));
        // The rules place "Managing Director" and "Head of Sales"; e5 places only "Data Wrangler".
        assert_eq!(log[2].note.as_deref(), Some("1 of 3 titles placed by the nearest known title."));
        assert_eq!(people[2]["titleConfidence"], json!(1.0));
        assert!(people[2]["department"].is_string());
        assert!(people[0].get("department").is_none());
        assert_eq!(facts["model"]["industries"].as_array().unwrap().len(), 3);
        assert_eq!(facts["model"]["summary"], "Acme makes widgets for builders.");
        assert_eq!(facts["model"]["summarySource"], "qwen3-4b");
        // Nothing switched on: nothing runs, nothing is logged.
        let before = models.calls.lock().unwrap().len();
        assert!(refine_with(&models, Switches::default(), &mut facts, None, "x", &|| 0.0).is_empty());
        assert_eq!(models.calls.lock().unwrap().len(), before);
    }

    #[test]
    fn helpers_match_the_typescript() {
        assert_eq!(person_key("Dr. José  O'Neil"), "jose o neil");
        assert_eq!(people_page_kind("https://a.example/about-us.html"), Some("about"));
        assert_eq!(people_page_kind("https://a.example/our-team/"), Some("team"));
        assert_eq!(people_page_kind("https://a.example/products"), None);
        assert!(quoted_author("Great service!\n— Oscar Wilde", 17));
        assert!(review_author("Ann Smith\n2 weeks ago\n", 3));
        assert_eq!(line_around("a\nJane Doe here\nb", 2, 10), "Jane Doe here");
        assert!(title_in_name("Veterinary Technician Katelynn"));
        assert_eq!(contact_seniority(Some("vp")), Some("director"));
        assert_eq!(industry_query(Some("A"), Some(" "), "b  c", 1200), "A. b c");
    }
}
