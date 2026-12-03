//! Public job boards as hiring signals: packages/leads/src/job-boards.ts (Remote OK and USAJOBS, matching postings to
//! companies, the signals), gleif.ts legalNameKey with company-names.ts normaliseCompanyName, the job-post needs hook
//! (apps/worker/src/profiles.ts boardPosts, ruleJobNeeds and writeJobNeeds with @climbos/leads/profile needs.ts,
//! tech-list.ts and aggregate.ts, facts.ts recordFactQuietly) and apps/worker/src/tasks/job-board-watch.ts (the
//! `job_board_watch` kind).
//!
//! The boards give no post text, only a title, place and tags, so of the needs rules only the ones that read those
//! run here: tools named in the title or tags, the department and seniority, remote or hybrid from the place. The
//! rules that read a post's text (initiatives, pay, remote from the text) never fire for a board post.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::news::strip_accents;
use super::signals::{insert_signals, load_intent_context, mark_checked, platform_secret, record_source_run, setting_on, source_run_only, track_source_run, SignalDraft, SourceRun};
use super::sources::{cache_get, cache_set, iso, js_date, real_now, real_sleep, Now, SourceClient, SourceError, SourceInfo, SourceRequest, Sleep, HOUR_MS};
use super::{cut, len16, squash, text_of, trim};
use crate::js_re;
use crate::tasks::db::Tx;
use crate::tasks::{TaskCtx, TaskError, TaskFuture, TaskResult};

// ---------------------------------------------------------------- names (company-names.ts, gleif.ts)

const SUFFIXES: [&str; 21] = ["ltd", "limited", "plc", "llp", "lp", "llc", "inc", "incorporated", "corp", "corporation", "co", "company", "the", "sa", "nv", "ag", "gmbh", "bv", "pty", "cic", "uk"];

/// "The Smile Dental Co. Ltd" -> "smile dental". "APPLE INC /CA/" -> "apple".
pub fn normalise_company_name(raw: &str) -> String {
    let s = strip_accents(raw).to_lowercase();
    let s = js_re!(r"/[a-z]{2,3}/?\s*$").replace(&s, " ");
    let s = s.replace('&', " and ");
    let s = js_re!(r"[^a-z0-9]+").replace_all(&s, " ");
    s.split(' ').filter(|w| !w.is_empty() && !SUFFIXES.contains(w)).collect::<Vec<_>>().join(" ")
}

const TRAILING_FORMS: &[&str] = &[
    "se", "kg", "kgaa", "ohg", "ug", "ev", "eg", "mbh", "spa", "srl", "sarl", "sas", "sasu", "sau", "sl", "sca", "oy", "oyj", "ab", "publ", "as", "asa", "aps", "nv", "bv", "kk", "pte", "bhd", "sdn", "pllc", "lllp", "ltda", "pc", "plc", "llc", "llp", "lp", "sa", "ag", "co", "pty",
    "cic", "and",
];

/// "Apple Inc." -> "apple"; "Foo GmbH & Co. KG" -> "foo"; "Bar S.p.A." -> "bar".
pub fn legal_name_key(raw: &str) -> String {
    let n = normalise_company_name(raw);
    let mut words: Vec<&str> = n.split(' ').filter(|w| !w.is_empty()).collect();
    let form = |w: &str| !w.is_empty() && TRAILING_FORMS.contains(&w);
    loop {
        let mut i = words.len();
        while i > 0 && words[i - 1].chars().count() == 1 {
            i -= 1;
        }
        let joined: String = words[i..].concat();
        if i < words.len() && i > 0 && form(&joined) {
            words.truncate(i);
            continue;
        }
        if words.len() > 1 && form(words[words.len() - 1]) {
            words.pop();
            continue;
        }
        return words.join(" ");
    }
}

// ---------------------------------------------------------------- the boards (job-boards.ts)

#[derive(Debug, Clone, PartialEq)]
pub struct BoardPosting {
    pub board: String,
    pub id: String,
    pub company: String,
    /// USAJOBS: the department and sub-agency (None for Remote OK, which gives none).
    pub also_named: Option<Vec<String>>,
    pub title: String,
    pub location: Option<String>,
    pub url: String,
    pub posted: Option<String>,
    /// Remote OK's tags (None for USAJOBS).
    pub tags: Option<Vec<String>>,
}

impl BoardPosting {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "board": self.board, "id": self.id, "company": self.company, "title": self.title, "location": self.location, "url": self.url, "posted": self.posted });
        if let Some(a) = &self.also_named {
            v["alsoNamed"] = json!(a);
        }
        if let Some(t) = &self.tags {
            v["tags"] = json!(t);
        }
        v
    }
    pub fn from_json(v: &Value) -> BoardPosting {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        BoardPosting {
            board: s("board").unwrap_or_default(),
            id: s("id").unwrap_or_default(),
            company: s("company").unwrap_or_default(),
            also_named: v.get("alsoNamed").map(super::strings),
            title: s("title").unwrap_or_default(),
            location: s("location"),
            url: s("url").unwrap_or_default(),
            posted: s("posted"),
            tags: v.get("tags").map(super::strings),
        }
    }
    fn label(&self) -> &'static str {
        if self.board == "usajobs" {
            "USAJOBS"
        } else {
            "Remote OK"
        }
    }
}

pub const REMOTE_OK: SourceInfo = SourceInfo { id: "remoteok", name: "Remote OK", requests: 1, per_ms: 2_000, attempts: 2, base_ms: 5_000, max_wait_ms: 30_000 };
pub const REMOTE_OK_API: &str = "https://remoteok.com/api";
pub const USAJOBS: SourceInfo = SourceInfo { id: "usajobs", name: "USAJOBS", requests: 1, per_ms: 2_000, attempts: 2, base_ms: 5_000, max_wait_ms: 30_000 };
pub const USAJOBS_API: &str = "https://data.usajobs.gov/api/Search";

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn trimmed(v: &Value) -> Option<String> {
    v.as_str().map(|s| trim(s).to_string())
}

/// Remote OK's job list (its first element, {last_updated, legal}, left out).
pub fn parse_remote_ok(body: &Value) -> Result<Vec<BoardPosting>, SourceError> {
    let Some(jobs) = body.as_array() else { return Err(SourceError::new("Remote OK sent an answer that isn't its job list.")) };
    Ok(jobs
        .iter()
        .filter(|j| !truthy(&j["legal"]) && truthy(&j["id"]) && trimmed(&j["company"]).is_some_and(|c| !c.is_empty()) && trimmed(&j["position"]).is_some_and(|p| !p.is_empty()) && truthy(&j["url"]))
        .map(|j| BoardPosting {
            board: "remoteok".into(),
            id: text_of(&j["id"]).unwrap_or_default(),
            company: trimmed(&j["company"]).unwrap_or_default(),
            also_named: None,
            title: cut(&trimmed(&j["position"]).unwrap_or_default(), 200),
            location: trimmed(&j["location"]).filter(|l| !l.is_empty()),
            url: js_re!(r"^https://remoteOK\.com", i).replace(j["url"].as_str().unwrap_or(""), "https://remoteok.com").into_owned(),
            posted: j["date"].as_str().map(str::to_string),
            tags: Some(super::strings(&j["tags"]).into_iter().take(8).collect()),
        })
        .collect())
}

/// "you@example.com:KEY" from the admin slot.
pub fn parse_usajobs_key(raw: Option<&str>) -> Option<(String, String)> {
    let s = trim(raw.unwrap_or(""));
    let i = s.rfind(':')?;
    if i < 1 {
        return None;
    }
    let email = trim(&s[..i]).to_string();
    let key = trim(&s[i + 1..]).to_string();
    (js_re!(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").is_match(&email) && len16(&key) >= 8).then_some((email, key))
}

pub fn parse_usajobs(body: &Value) -> Vec<BoardPosting> {
    let items = body["SearchResult"]["SearchResultItems"].as_array().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for i in &items {
        let d = &i["MatchedObjectDescriptor"];
        if !truthy(d) {
            continue;
        }
        let id = [&i["MatchedObjectId"], &d["PositionID"]].into_iter().find(|v| !v.is_null()).map(|v| text_of(v).unwrap_or_default()).unwrap_or_default();
        let org = d["OrganizationName"].as_str();
        let dept = d["DepartmentName"].as_str();
        if id.is_empty() || !truthy(&d["PositionTitle"]) || !truthy(&d["PositionURI"]) || !(org.is_some_and(|o| !o.is_empty()) || dept.is_some_and(|x| !x.is_empty())) {
            continue;
        }
        let also: Vec<String> = [dept, d["UserArea"]["Details"]["SubAgencyName"].as_str()].into_iter().flatten().filter(|x| !trim(x).is_empty()).map(str::to_string).collect();
        out.push(BoardPosting {
            board: "usajobs".into(),
            id,
            company: trim(org.or(dept).unwrap_or("")).to_string(),
            also_named: Some(also),
            title: cut(trim(d["PositionTitle"].as_str().unwrap_or("")), 200),
            location: trimmed(&d["PositionLocationDisplay"]).filter(|l| !l.is_empty()),
            url: d["PositionURI"].as_str().unwrap_or("").into(),
            posted: d["PublicationStartDate"].as_str().map(str::to_string),
            tags: None,
        });
    }
    out
}

/// The search for an agency's postings of the last week (one page of up to 100).
pub fn usajobs_search_url(agency: &str) -> String {
    let mut u = url::Url::parse(USAJOBS_API).unwrap_or_else(|_| unreachable!());
    u.query_pairs_mut().append_pair("Keyword", &cut(agency, 120)).append_pair("DatePosted", "7").append_pair("ResultsPerPage", "100").append_pair("Fields", "Min");
    u.to_string()
}

#[derive(Debug, Clone, PartialEq)]
pub struct BoardCompany {
    pub id: String,
    pub name: String,
    pub domain: Option<String>,
    pub titles: Vec<String>,
}

impl BoardCompany {
    pub fn from_row(r: &Value) -> BoardCompany {
        BoardCompany { id: text_of(&r["id"]).unwrap_or_default(), name: r["name"].as_str().unwrap_or("").into(), domain: r["domain"].as_str().map(str::to_string), titles: super::strings(&r["hiring"]["titles"]) }
    }
}

fn board_title_key(t: &str) -> String {
    trim(&js_re!(r"[^a-z0-9]+").replace_all(&t.to_lowercase(), " ")).to_string()
}

fn is_gov(domain: Option<&str>) -> bool {
    domain.is_some_and(|d| !d.is_empty() && js_re!(r"\.(gov|mil)$", i).is_match(trim(d).strip_suffix('.').unwrap_or(trim(d))))
}

/// Which company each posting is for, with whether the match is by name only; in the order first matched.
pub fn match_postings(postings: &[BoardPosting], companies: &[BoardCompany]) -> Vec<(String, Vec<(BoardPosting, bool)>)> {
    let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, c) in companies.iter().enumerate() {
        let k = legal_name_key(&c.name);
        if !k.is_empty() {
            by_key.entry(k).or_default().push(i);
        }
    }
    let mut out: Vec<(String, Vec<(BoardPosting, bool)>)> = Vec::new();
    for p in postings {
        let mut company = None;
        let mut by_name_only = true;
        if p.board == "usajobs" {
            let names = std::iter::once(p.company.clone()).chain(p.also_named.clone().unwrap_or_default()).map(|n| legal_name_key(&n)).filter(|k| !k.is_empty());
            let mut unique: Vec<usize> = Vec::new();
            for k in names {
                for i in by_key.get(&k).cloned().unwrap_or_default() {
                    if is_gov(companies[i].domain.as_deref()) && !unique.iter().any(|u| companies[*u].id == companies[i].id) {
                        unique.push(i);
                    }
                }
            }
            if unique.len() == 1 {
                company = Some(unique[0]);
                by_name_only = false;
            }
        } else {
            let k = legal_name_key(&p.company);
            let hits = by_key.get(&k).cloned().unwrap_or_default();
            if k.replace(' ', "").len() >= 5 && hits.len() == 1 {
                company = Some(hits[0]);
            }
        }
        let Some(ci) = company else { continue };
        let c = &companies[ci];
        if c.titles.iter().map(|t| board_title_key(t)).any(|t| t == board_title_key(&p.title)) {
            continue;
        }
        match out.iter_mut().find(|(id, _)| *id == c.id) {
            Some(e) => e.1.push((p.clone(), by_name_only)),
            None => out.push((c.id.clone(), vec![(p.clone(), by_name_only)])),
        }
    }
    out
}

/// One hiring signal per posting (at most `max` a company a run), linking the board's own page.
pub fn board_signals(matches: &[(BoardPosting, bool)], at: &str, max: usize) -> Vec<SignalDraft> {
    matches
        .iter()
        .take(max)
        .map(|(p, by_name_only)| {
            let label = p.label();
            let place = p.location.as_deref().filter(|l| !l.is_empty()).map(|l| format!(", {l}")).unwrap_or_default();
            let mut detail = json!({ "board": label, "title": p.title, "location": p.location, "tags": p.tags.clone().unwrap_or_default(), "posted": p.posted, "employer": p.company, "matched_by": if *by_name_only { "name" } else { "name_and_gov_domain" } });
            if *by_name_only {
                detail["ambiguous"] = json!(true);
            }
            let mut s = SignalDraft::new("hiring", cut(&format!("Hiring: {}{place} ({label})", p.title), 300), detail);
            s.reason = Some(cut(&format!("Job posted on {label}: {}", p.title), 200));
            s.strength = Some(0.6);
            s.event_at = Some(p.posted.as_deref().filter(|d| !d.is_empty()).and_then(js_date).map(iso).unwrap_or_else(|| at.to_string()));
            s.source = Some(p.board.clone());
            s.source_url = Some(p.url.clone());
            s.dedupe_key = Some(cut(&format!("job_board:{}:{}", p.board, p.id), 300));
            s
        })
        .collect()
}

// ---------------------------------------------------------------- job-post needs (profile/needs.ts, aggregate.ts)

/// A post as the needs rules read it (boardPosts: title, place, link, board, tags, date).
#[derive(Debug, Clone, PartialEq)]
pub struct Post {
    pub title: String,
    pub location: Option<String>,
    pub url: String,
    pub source: String,
    pub tags: Vec<String>,
    pub posted: Option<String>,
    pub key: String,
    pub sources: Vec<String>,
}

pub(crate) fn norm(s: &str) -> String {
    let d = crate::search::lexicon::decompose(s, true);
    js_re!(r"\p{M}").replace_all(&d, "").to_lowercase()
}

/// A post's title without gender markers, codes and remote tags.
pub fn title_key(title: &str) -> String {
    let s = norm(title);
    let s = js_re!(r"\((?:m|w|f|d|x|h|v|n|all genders?|gn\*?)(?:\s*[/|,]\s*(?:m|w|f|d|x|h|v|n|div))*\)", i).replace_all(&s, " ");
    let s = js_re!(r"\b(?:m|w|f)\s*/\s*(?:w|m|f)\s*/\s*(?:d|x|div)\b").replace_all(&s, " ");
    let s = js_re!(r"\b(?:remote|hybrid|full[- ]time|part[- ]time|vollzeit|teilzeit|cdi|cdd)\b").replace_all(&s, " ");
    let s = js_re!(r"[^\p{L}\p{N}]+").replace_all(&s, " ");
    trim(&squash(&s)).to_string()
}

pub(crate) fn city_key(loc: Option<&str>) -> String {
    let n = norm(loc.unwrap_or(""));
    let c = trim(js_re!(r"[,;/|(-]").split(&n).next().unwrap_or("")).to_string();
    if js_re!(r"remote|anywhere|worldwide").is_match(&c) {
        "remote".into()
    } else {
        trim(&js_re!(r"[^\p{L}\p{N}]+").replace_all(&c, " ")).to_string()
    }
}

/// Board postings as posts, each once (the same title in the same city, or with a city on one side only).
pub fn board_posts(postings: &[BoardPosting]) -> Vec<Post> {
    let mut out: Vec<Post> = Vec::new();
    for p in postings {
        let (tk, ck) = (title_key(&p.title), city_key(p.location.as_deref()));
        if let Some(same) = out.iter_mut().find(|o| {
            let oc = city_key(o.location.as_deref());
            title_key(&o.title) == tk && (oc == ck || oc.is_empty() || ck.is_empty())
        }) {
            if !same.sources.contains(&p.board) {
                same.sources.push(p.board.clone());
            }
            continue;
        }
        out.push(Post { title: p.title.clone(), location: p.location.clone(), url: p.url.clone(), source: p.board.clone(), tags: p.tags.clone().unwrap_or_default(), posted: p.posted.clone(), key: format!("{tk}|{ck}"), sources: vec![p.board.clone()] });
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Area {
    Crm,
    Erp,
    Cloud,
    Data,
    Devops,
    Security,
    Marketing,
    Ecommerce,
    Finance,
    Hr,
    Collaboration,
    Design,
    Language,
    Ai,
    Support,
    Web,
    Other,
}

const AREAS: [(&str, Area, &str, bool); 17] = [
    ("crm", Area::Crm, "CRM investment likely", false),
    ("erp", Area::Erp, "ERP project likely", false),
    ("cloud", Area::Cloud, "Cloud investment likely", false),
    ("data", Area::Data, "Data platform investment likely", false),
    ("devops", Area::Devops, "Engineering platform investment likely", false),
    ("security", Area::Security, "Security investment likely", false),
    ("marketing", Area::Marketing, "Marketing technology investment likely", false),
    ("ecommerce", Area::Ecommerce, "E-commerce investment likely", false),
    ("finance", Area::Finance, "Finance systems investment likely", false),
    ("hr", Area::Hr, "HR systems investment likely", false),
    ("collaboration", Area::Collaboration, "Workplace tools in use", false),
    ("design", Area::Design, "Design tools in use", false),
    ("language", Area::Language, "Software development growing", true),
    ("ai", Area::Ai, "AI investment likely", false),
    ("support", Area::Support, "Customer support tooling likely", false),
    ("web", Area::Web, "Web platform work likely", false),
    ("other", Area::Other, "Tooling in use", false),
];

impl Area {
    pub(crate) fn of(s: &str) -> Area {
        AREAS.iter().find(|a| a.0 == s).map(|a| a.1).unwrap_or(Area::Other)
    }
    pub(crate) fn name(self) -> &'static str {
        AREAS.iter().find(|a| a.1 == self).map(|a| a.0).unwrap_or("other")
    }
    pub(crate) fn need(self) -> &'static str {
        AREAS.iter().find(|a| a.1 == self).map(|a| a.2).unwrap_or("Tooling in use")
    }
    pub(crate) fn hiring(self) -> bool {
        AREAS.iter().find(|a| a.1 == self).is_some_and(|a| a.3)
    }
}

pub struct TechEntry {
    pub name: String,
    pub area: Area,
    pub(crate) re: fancy_regex::Regex,
}

fn esc(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The tech list (tech-list.ts jobTechList): the curated job-post tools first, then climbOS's detection names not
/// already there. Both tables are read from the TypeScript at build time.
pub fn job_tech_list() -> &'static [TechEntry] {
    static L: OnceLock<Vec<TechEntry>> = OnceLock::new();
    L.get_or_init(|| {
        let mut out = Vec::new();
        let list = include_str!("../../../../../../packages/leads/src/profile/tech-list.ts");
        for line in list.lines().filter(|l| l.starts_with("  [\"")) {
            let row: Value = serde_json::from_str(line.trim().trim_end_matches(',')).unwrap_or_else(|e| panic!("tech-list.ts row {line}: {e}"));
            let name = row[0].as_str().unwrap_or("").to_string();
            let alt = row[2].as_str().map(str::to_string).unwrap_or_else(|| esc(&name));
            let flags = if row[3] == json!(true) { "" } else { "(?i)" };
            let re = fancy_regex::Regex::new(&format!(r"{flags}(?<![\p{{L}}\p{{N}}])(?:{alt})(?![\p{{L}}\p{{N}}+#])")).unwrap_or_else(|e| panic!("tech-list.ts {name}: {e}"));
            out.push(TechEntry { name, area: Area::of(row[1].as_str().unwrap_or("")), re });
        }
        let ambiguous: HashSet<String> = {
            let l = list.lines().find(|l| l.starts_with("const AMBIGUOUS")).unwrap_or("");
            js_re!(r#""([^"]+)""#).captures_iter(l).map(|c| c[1].to_string()).collect()
        };
        let group_area: HashMap<String, String> = {
            let l = list.lines().find(|l| l.starts_with("const GROUP_AREA")).unwrap_or("");
            js_re!(r#"(\w+): "(\w+)""#).captures_iter(l).map(|c| (c[1].to_string(), c[2].to_string())).collect()
        };
        let rules = include_str!("../../../../../../packages/leads/src/tech-rules.ts");
        let start = rules.find("export const TECH_RULES").unwrap_or(0);
        let end = start + rules[start..].find("\n];").unwrap_or(rules.len() - start);
        let mut have: HashSet<String> = out.iter().map(|t: &TechEntry| t.name.to_lowercase()).collect();
        for block in rules[start..end].split("\n  {").skip(1) {
            let field = |k: &str| js_re!(r#"\n    (\w+): "([^"]*)""#).captures_iter(block).find(|c| &c[1] == k).map(|c| c[2].to_string());
            let Some(name) = field("name") else { continue };
            if have.contains(&name.to_lowercase()) || ambiguous.contains(&name) || len16(&name) < 4 {
                continue;
            }
            have.insert(name.to_lowercase());
            let group = field("group").or_else(|| field("category")).unwrap_or_default();
            let area = group_area.get(&group).map(|a| Area::of(a)).unwrap_or(Area::Other);
            let re = fancy_regex::Regex::new(&format!(r"(?<![\p{{L}}\p{{N}}]){}(?![\p{{L}}\p{{N}}])", esc(&name))).unwrap_or_else(|e| panic!("tech-rules.ts {name}: {e}"));
            out.push(TechEntry { name, area, re });
        }
        out
    })
}

/// A post's sentences (`text.split(/(?<=[.!?•;])\s+|\n+/)`, trimmed, empty ones left out).
pub(crate) fn sentences(text: &str) -> Vec<String> {
    let ws = |c: char| JS_WS_CHARS.contains(c) || ('\u{2000}'..='\u{200A}').contains(&c);
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let after_mark = i > 0 && ".!?•;".contains(chars[i - 1]);
        if c == '\n' || (ws(c) && after_mark) {
            let mut j = i;
            if c == '\n' {
                while j < chars.len() && chars[j] == '\n' {
                    j += 1;
                }
            } else {
                while j < chars.len() && ws(chars[j]) {
                    j += 1;
                }
            }
            out.push(std::mem::take(&mut cur));
            i = j;
            continue;
        }
        cur.push(c);
        i += 1;
    }
    out.push(cur);
    out.into_iter().map(|s| trim(&s).to_string()).filter(|s| !s.is_empty()).collect()
}

const JS_WS_CHARS: &str = "\t\n\u{0B}\u{0C}\r \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}";

const MAX_QUOTE: usize = 180;

/// evidence.ts snippet: at most MAX_QUOTE characters around [start, end), cut on word boundaries.
pub(crate) fn snippet(line: &str, start: usize, end: usize) -> String {
    let text: Vec<char> = trim(&squash(line)).chars().collect();
    if text.len() <= MAX_QUOTE {
        return text.into_iter().collect();
    }
    let mid = (start + end) / 2;
    let mut a = mid.saturating_sub(MAX_QUOTE / 2);
    let mut b = text.len().min(a + MAX_QUOTE);
    a = b.saturating_sub(MAX_QUOTE);
    let find = |from: usize| (from..text.len()).find(|i| text[*i] == ' ');
    let rfind = |upto: usize| (0..=upto.min(text.len().saturating_sub(1))).rev().find(|i| text[*i] == ' ');
    if a > 0 {
        a = find(a).map(|i| i + 1).unwrap_or(a);
    }
    if b < text.len() {
        b = match rfind(b) {
            Some(i) if i > a => i,
            _ => b,
        };
    }
    trim(&text[a..b.max(a)].iter().collect::<String>()).to_string()
}

pub(crate) fn scrub_quote(s: &str) -> String {
    let s = js_re!(r"[\w.+-]+@[\w-]+\.[\w.-]+").replace_all(s, "[email]");
    js_re!(r"\+?\d[\d ()/.-]{7,}\d").replace_all(&s, "[phone]").into_owned()
}

/// The quote for a match: its sentence (or the text around it), without emails and phone numbers.
pub(crate) fn quote_at(text: &str, at_byte: usize, len_bytes: usize) -> String {
    let at = text[..at_byte].chars().count();
    let n = text[at_byte..at_byte + len_bytes].chars().count();
    let chars: Vec<char> = text.chars().collect();
    let mut start = 0usize;
    for s in sentences(text) {
        let sc: Vec<char> = s.chars().collect();
        let i = (start..=chars.len().saturating_sub(sc.len())).find(|i| chars[*i..*i + sc.len()] == sc[..]);
        if let Some(i) = i {
            if i <= at && at < i + sc.len() {
                return scrub_quote(&snippet(&s, at - i, at - i + n));
            }
            start = i + sc.len();
        }
    }
    scrub_quote(&snippet(text, at, at + n))
}

pub(crate) fn dept_words() -> &'static [(fancy_regex::Regex, &'static str)] {
    static R: OnceLock<Vec<(fancy_regex::Regex, &'static str)>> = OnceLock::new();
    R.get_or_init(|| {
        [
            (r"(buchhalt|finanz|controll|comptab|contabl|boekhoud|redovis|ekonom|tresor|steuer|fiscal|payroll(?! .*benefits)|lohn)", "finance"),
            (r"(personal(?!.*trainer)|recrut|recruit|reclut|rh\b|ressources humaines|recursos humanos|\bhr\b|people (?:partner|ops)|benefits|négociations collectives|talent)", "human_resources"),
            (r"(lager|logisti|fahrer|chauffeur|conduct(?:eur|or)|magasin|almac[ée]n|entrep[ôo]t|warehouse|driver|einkauf|achats?\b|compras|inköp|inkoop|procurement|purchas|supply chain|produktion|fertigung|production|monteur|techniker|elektriker|install)", "operations"),
            (r"(vertrieb|verkauf|vente|commercial|ventas|verkoop|sälj|account (?:executive|manager|development)|business development)", "sales"),
            (r"(entwickl|ingénieur|ingeniero|développeur|desarrollador|ontwikkel|utvecklare|programm|softwar|engineer|data scien|data analy)", "engineering"),
            (r"(market|kommunikation|communication|comunicaci)", "marketing"),
        ]
        .into_iter()
        .map(|(p, d)| (fancy_regex::Regex::new(&format!("(?i){p}")).unwrap_or_else(|e| panic!("{e}")), d))
        .collect()
    })
}

fn department_of(title: &str) -> Option<&'static str> {
    let by_title = climbos_directory::clean::titles::department_of_title(title);
    if by_title.is_some_and(|d| d != "other") {
        return by_title;
    }
    for (re, d) in dept_words() {
        if re.is_match(title).unwrap_or(false) {
            return Some(d);
        }
    }
    by_title
}

pub(crate) fn seniority_of(title: &str) -> Option<&'static str> {
    if js_re!(r"\b(practicante|praktikant\w*|stagiaire|pasante|becari[oa]|werkstudent\w*|trainee|intern(ship)?|stage)\b", i).is_match(title) {
        return Some("intern");
    }
    if js_re!(r"\(?\b(junior|jr\.?)\b", i).is_match(title) {
        return Some("entry");
    }
    if js_re!(r"^\s*associate\b|\bassociate,", i).is_match(title) {
        return Some("staff");
    }
    if js_re!(r"\bresponsable\b", i).is_match(title) {
        return Some("manager");
    }
    if js_re!(r"\b(leiter(in)?|teamleitung)\b", i).is_match(title) {
        return Some("head");
    }
    climbos_directory::clean::titles::seniority_of_title(title)
}

/// One post's needs by the rules (ruleNeeds), as the fact value the TypeScript stores.
#[derive(Debug, Clone, PartialEq)]
pub struct Needs {
    pub key: String,
    pub title: String,
    pub url: String,
    pub sources: Vec<String>,
    pub tools: Vec<(String, Area, String)>,
    pub department: Option<&'static str>,
    pub seniority: Option<&'static str>,
    pub location: Option<String>,
    pub remote: Option<(&'static str, String)>,
    pub posted: Option<String>,
}

impl Needs {
    pub fn to_json(&self) -> Value {
        let quoted = |v: Option<&str>| v.map(|v| json!({ "value": v, "quote": self.title, "method": "rules" })).unwrap_or(Value::Null);
        json!({
            "key": self.key,
            "title": self.title,
            "url": self.url,
            "sources": self.sources,
            "tools": self.tools.iter().map(|(n, a, q)| json!({ "name": n, "area": a.name(), "quote": q })).collect::<Vec<_>>(),
            "initiatives": [],
            "department": quoted(self.department),
            "seniority": quoted(self.seniority),
            "location": self.location,
            "remote": self.remote.as_ref().map(|(v, q)| json!({ "value": v, "quote": q, "method": "rules" })),
            "budget": null,
            "posted": self.posted,
        })
    }
}

/// The needs a board post states (its title and tags), `employer`'s own products left out.
pub fn rule_needs(p: &Post, employer: Option<&str>) -> Needs {
    let tags = p.tags.join(", ");
    let all = [p.title.as_str(), tags.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    let alnum = |s: &str| js_re!(r"[^\p{L}\p{N}]+").replace_all(s, "").into_owned();
    let own = employer.map(|e| alnum(&norm(e))).unwrap_or_default();
    let mut tools: Vec<(String, Area, String)> = Vec::new();
    for t in job_tech_list() {
        if len16(&own) >= 3 && alnum(&norm(&t.name)) == own {
            continue;
        }
        if let Ok(Some(m)) = t.re.find(&all) {
            if !tools.iter().any(|x| x.0 == t.name) {
                tools.push((t.name.clone(), t.area, quote_at(&all, m.start(), m.end() - m.start())));
            }
        }
    }
    let loc = p.location.as_deref().map(trim).filter(|l| !l.is_empty()).map(str::to_string);
    let remote_re = js_re!(r"\b(fully remote|100\s?% remote|remote[- ]first|remote[- ]friendly|work from anywhere|work from home|remote(?: position| role| job| work)?|télétravail (?:complet|total)|teletrabajo|remoto|mobiles arbeiten|homeoffice)\b", i);
    let hybrid_re = js_re!(r"\b(hybrid|hybride?|\d days? (?:a|per) week (?:in|from) (?:the |our )?office|teilweise remote|télétravail partiel|semipresencial)\b", i);
    let remote = match &loc {
        Some(l) if hybrid_re.is_match(l) => Some(("hybrid", l.clone())),
        Some(l) if remote_re.is_match(l) => Some(("remote", l.clone())),
        _ => None,
    };
    Needs {
        key: p.key.clone(),
        title: p.title.clone(),
        url: p.url.clone(),
        sources: p.sources.clone(),
        tools,
        department: department_of(&p.title),
        seniority: seniority_of(&p.title),
        location: loc,
        remote,
        posted: p.posted.clone(),
    }
}

fn who(posts: &[&Needs]) -> String {
    let n = posts.len();
    let people: [(&regex::Regex, &str, &str); 4] = [
        (js_re!(r"engineer|developer|entwickler|ingénieur|ingeniero|programmer|devops|\bsre\b", i), "engineer", "engineers"),
        (js_re!(r"\b(sales|account executive|business development|vertrieb|commercial)\b", i), "salesperson", "salespeople"),
        (js_re!(r"\bmarketing\b", i), "marketer", "marketers"),
        (js_re!(r"\bdesigner\b", i), "designer", "designers"),
    ];
    for (re, one, many) in people {
        if posts.iter().filter(|p| re.is_match(&p.title)).count() * 2 > n {
            return if n == 1 { one } else { many }.into();
        }
    }
    if n == 1 { "role" } else { "roles" }.into()
}

/// The hiring-need signals for a company's posts (tools only: initiatives are held back from signals), at most 5.
pub fn need_signals(needs: &[Needs], at: &str) -> Vec<SignalDraft> {
    let month = cut(at, 7);
    let mut groups: Vec<(String, Area, Vec<&Needs>, Vec<Value>)> = Vec::new();
    for n in needs {
        for (name, area, quote) in &n.tools {
            let q = json!({ "title": n.title, "url": n.url, "quote": quote });
            match groups.iter_mut().find(|g| g.0 == *name) {
                Some(g) => {
                    g.2.push(n);
                    g.3.push(q);
                }
                None => groups.push((name.clone(), *area, vec![n], vec![q])),
            }
        }
    }
    let mut aggs: Vec<(String, Area, Vec<&Needs>, Vec<Value>)> = groups
        .into_iter()
        .filter(|(name, area, posts, _)| {
            let in_title = posts.iter().any(|p| p.title.to_lowercase().contains(&name.to_lowercase()));
            let needs_two = matches!(area, Area::Language | Area::Collaboration | Area::Design | Area::Web | Area::Other);
            let enough = posts.len() >= 2 || (in_title && !needs_two);
            enough && !matches!(area, Area::Collaboration | Area::Design | Area::Other)
        })
        .collect();
    aggs.sort_by_key(|a| std::cmp::Reverse(a.2.len()));
    aggs.into_iter()
        .take(5)
        .map(|(label, area, posts, quotes)| {
            let n = posts.len();
            let detail = json!({ "change": "hiring_need", "classified_by": "model", "extracted_by": "rules", "need": area.need(), "area": area.name(), "tool": label, "roles": n, "posts": quotes.iter().take(5).collect::<Vec<_>>() });
            let mut s = SignalDraft::new(if area.hiring() { "hiring" } else { "tool_change" }, cut(&format!("Hiring {n} {} mentioning {label}: {}", who(&posts), area.need()), 300), detail);
            s.reason = Some(cut(&format!("{}: {n} job post{} name {label}", area.need(), if n == 1 { "" } else { "s" }), 200));
            s.strength = Some((0.45 + 0.05 * n as f64).min(0.8));
            s.event_at = Some(at.into());
            s.source = Some("job_needs".into());
            s.source_url = quotes[0]["url"].as_str().map(str::to_string);
            s.dedupe_key = Some(format!("job_need:tool:{}:{month}", cut(&label.to_lowercase(), 60)));
            s
        })
        .collect()
}

/// facts.ts recordFactQuietly: the fact upserted if it changed, inside the caller's transaction; any error is rolled
/// back to a savepoint so the caller's own writes still land.
/// A fact to record (facts.ts FactInput).
pub struct FactInput<'a> {
    pub subject: &'a str,
    pub kind: &'a str,
    pub key: &'a str,
    pub value: &'a Value,
    pub source: &'a str,
    pub evidence_url: Option<&'a str>,
    pub observed_at: &'a str,
    pub confidence: f64,
    pub verification: &'a str,
}

pub async fn record_fact_quietly(q: &Tx, f: FactInput<'_>) -> Result<(), crate::db::DbError> {
    let FactInput { subject, kind, key, value, source, evidence_url, observed_at, confidence, verification } = f;
    q.query("savepoint climbos_fact", &[]).await?;
    let evidence = evidence_url.filter(|u| js_re!(r"^https?://").is_match(u)).map(|u| cut(u, 2000));
    let r = q
        .query(
            "select case when public.fact_subject($1) is null then 'skipped'
            else public.fact_record($1, $2, $3::jsonb, $4, $5, coalesce($6::timestamptz, now()), $7::real, $8, $9) end as outcome",
            &[json!(subject), json!(kind), json!(value.to_string()), json!(source), json!(evidence), json!(observed_at), json!(confidence), json!(verification), json!(key)],
        )
        .await;
    if r.is_err() {
        q.query("rollback to savepoint climbos_fact", &[]).await?;
    }
    q.query("release savepoint climbos_fact", &[]).await?;
    Ok(())
}

// ---------------------------------------------------------------- the task (apps/worker/src/tasks/job-board-watch.ts)

pub const USAJOBS_PER_WORKSPACE: i64 = 20;
pub const BOARD_COMPANIES: i64 = 20_000;
pub const BOARD_TIME_BUDGET_MS: f64 = 20.0 * 60_000.0;

#[derive(Clone)]
pub struct BoardOpts {
    pub sleep: Sleep,
    pub now: Now,
}

impl Default for BoardOpts {
    fn default() -> Self {
        BoardOpts { sleep: real_sleep(), now: real_now() }
    }
}

pub fn job_board_watch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        track_source_run(&c, "job_board_watch", &payload.clone(), |run| run_job_board_watch(ctx, payload, run, BoardOpts::default())).await
    })
}

/// A company's board signals and the needs its postings state, in one transaction: the number of signals added.
async fn save(ctx: &TaskCtx, ws: &str, company: &str, drafts: &[SignalDraft], matched: &[(BoardPosting, bool)]) -> Result<u64, TaskError> {
    let intent = {
        let mut q = ctx.db.as_service().await?;
        let i = load_intent_context(&q, ws).await?;
        q.commit().await?;
        i
    };
    let mut q = ctx.db.as_service().await?;
    let mut added = insert_signals(&q, ws, Some(company), None, drafts, &intent.off).await?.len();
    if !matched.is_empty() {
        if let Some(c) = q.row("select website, domain, name from public.companies where id = $1 and workspace_id = $2", &[json!(company), json!(ws)]).await? {
            let postings: Vec<BoardPosting> = matched.iter().map(|m| m.0.clone()).collect();
            let name = c["name"].as_str().unwrap_or("");
            let needs: Vec<Needs> = board_posts(&postings).iter().map(|p| rule_needs(p, Some(name))).collect();
            if !needs.is_empty() {
                let at = crate::tasks::js::now_iso();
                let subject = c["domain"].as_str().or(c["website"].as_str());
                if let Some(subject) = subject {
                    for n in &needs {
                        let (key, value) = (cut(&n.key, 200), n.to_json());
                        let source = n.sources.first().map(String::as_str).unwrap_or("job_post");
                        record_fact_quietly(&q, FactInput { subject, kind: "job_needs", key: &key, value: &value, source, evidence_url: Some(&n.url), observed_at: &at, confidence: 0.7, verification: "inferred" }).await?;
                    }
                }
                added += insert_signals(&q, ws, Some(company), None, &need_signals(&needs, &at), &intent.off).await?.len();
            }
        }
    }
    q.commit().await?;
    Ok(added as u64)
}

pub(crate) async fn run_job_board_watch(ctx: TaskCtx, payload: Value, run: SourceRun, o: BoardOpts) -> TaskResult {
    let only = source_run_only(&payload);
    let want = |b: &str| only.as_ref().is_none_or(|o| o.iter().any(|x| x == b));
    let now = || (o.now)();
    let deadline = now() + BOARD_TIME_BUDGET_MS;
    let at = || iso(now());
    let (remote_on, usa_on) = {
        let mut q = ctx.db.as_service().await?;
        let r = (setting_on(&q, "source_remoteok").await?, setting_on(&q, "source_usajobs").await?);
        q.commit().await?;
        r
    };
    let workspaces: Vec<String> = ctx.db.service_rows("select w.id from public.workspaces w where exists (select 1 from public.companies c where c.workspace_id = w.id) order by w.created_at", &[]).await?.iter().filter_map(|r| text_of(&r["id"])).collect();
    let nw = workspaces.len();

    if remote_on && want("remoteok") {
        let (mut requests, mut items, mut kept, mut failures) = (0u64, 0u64, 0u64, 0u64);
        let mut error: Option<String> = None;
        let attempt: Result<(), String> = async {
            run.report("Reading Remote OK's newest jobs", None, Some(5.0)).await;
            let key = "job_board:remoteok:v1";
            let postings: Vec<BoardPosting> = match cache_get(&ctx.db, key).await {
                Some(v) => v.as_array().map(|a| a.iter().map(BoardPosting::from_json).collect()).unwrap_or_default(),
                None => {
                    let client = SourceClient::new(REMOTE_OK, ctx.http.clone(), o.sleep.clone(), o.now.clone());
                    let (_, body) = client.json(&SourceRequest { url: REMOTE_OK_API.into(), ..Default::default() }).await.map_err(|e| e.message)?;
                    let p = parse_remote_ok(&body.unwrap_or(Value::Null)).map_err(|e| e.message)?;
                    cache_set(&ctx.db, key, &json!(p.iter().map(BoardPosting::to_json).collect::<Vec<_>>()), 12.0 * HOUR_MS).await;
                    requests += 1;
                    p
                }
            };
            items = postings.len() as u64;
            for (i, ws) in workspaces.iter().enumerate() {
                if ctx.stopping() || now() > deadline {
                    break;
                }
                run.report("Matching Remote OK jobs to companies", Some(&format!("Workspace {} of {nw}", i + 1)), Some(10.0 + (i as f64 / nw.max(1) as f64) * 40.0)).await;
                let rows = ctx.db.service_rows("select id, name, domain, hiring from public.companies where workspace_id = $1 and char_length(name) >= 5 limit $2", &[json!(ws), json!(BOARD_COMPANIES)]).await.map_err(|e| e.message)?;
                let companies: Vec<BoardCompany> = rows.iter().map(BoardCompany::from_row).collect();
                for (company, matches) in match_postings(&postings, &companies) {
                    kept += save(&ctx, ws, &company, &board_signals(&matches, &at(), 3), &matches).await.map_err(|e| e.0)?;
                }
            }
            Ok(())
        }
        .await;
        if let Err(e) = attempt {
            failures += 1;
            error = Some(cut(&e, 200));
        }
        let mut q = ctx.db.as_service().await?;
        record_source_run(&q, "remoteok", error.is_none(), error.as_deref(), None, &json!({ "requests": requests, "items": items, "kept": kept, "failures": failures })).await?;
        q.commit().await?;
    }

    if usa_on && want("usajobs") {
        let raw = {
            let mut q = ctx.db.as_service().await?;
            let k = platform_secret(&q, "usajobs", &ctx.env).await?;
            q.commit().await?;
            k.or_else(|| match (ctx.env.get("USAJOBS_EMAIL"), ctx.env.get("USAJOBS_API_KEY")) {
                (Some(e), Some(k)) => Some(format!("{e}:{k}")),
                _ => None,
            })
        };
        match parse_usajobs_key(raw.as_deref()) {
            None => {
                if only.is_some() {
                    run.report("Nothing to do", Some("USAJOBS needs its key (your-email:key) in Admin › Data sources."), None).await;
                }
            }
            Some((email, key)) => {
                let client = SourceClient::new(USAJOBS, ctx.http.clone(), o.sleep.clone(), o.now.clone());
                let (mut requests, mut items, mut kept, mut failures) = (0u64, 0u64, 0u64, 0u64);
                let mut error: Option<String> = None;
                let mut refused = false;
                for (i, ws) in workspaces.iter().enumerate() {
                    if refused || ctx.stopping() || now() > deadline {
                        break;
                    }
                    let agencies = ctx
                        .db
                        .service_rows(
                            r"select c.id, c.name, c.domain, c.hiring from public.companies c
                   left join public.company_intent_checks k on k.company_id = c.id and k.detector = 'usajobs'
                   where c.workspace_id = $1 and c.domain ~* '\.(gov|mil)$' and (k.checked_at is null or k.checked_at < now() - interval '6 days')
                   order by k.checked_at nulls first limit $2",
                            &[json!(ws), json!(USAJOBS_PER_WORKSPACE)],
                        )
                        .await?;
                    let na = agencies.len();
                    for (j, row) in agencies.iter().enumerate() {
                        if refused || ctx.stopping() || now() > deadline {
                            break;
                        }
                        let a = BoardCompany::from_row(row);
                        run.report("Checking USAJOBS", Some(&format!("{}, {} of {na}", a.name, j + 1)), Some(50.0 + ((i as f64 + j as f64 / na.max(1) as f64) / nw.max(1) as f64) * 50.0)).await;
                        requests += 1;
                        let attempt: Result<usize, String> = async {
                            let req = SourceRequest { url: usajobs_search_url(&a.name), headers: vec![("Authorization-Key".into(), key.clone())], user_agent: Some(email.clone()), ..Default::default() };
                            let (_, body) = client.json(&req).await.map_err(|e| e.message)?;
                            let postings = parse_usajobs(&body.unwrap_or(Value::Null));
                            items += postings.len() as u64;
                            let matches = match_postings(&postings, std::slice::from_ref(&a)).into_iter().find(|(id, _)| *id == a.id).map(|(_, m)| m).unwrap_or_default();
                            kept += save(&ctx, ws, &a.id, &board_signals(&matches, &at(), 5), &matches).await.map_err(|e| e.0)?;
                            Ok(matches.len())
                        }
                        .await;
                        let mut q = ctx.db.as_service().await?;
                        match attempt {
                            Ok(n) => mark_checked(&q, ws, &a.id, "usajobs", &json!({ "at": at(), "postings": n }), None).await?,
                            Err(e) => {
                                failures += 1;
                                let msg = cut(&e, 200);
                                mark_checked(&q, ws, &a.id, "usajobs", &json!({}), Some(&msg)).await?;
                                if js_re!(r"refused|slow down", i).is_match(&msg) {
                                    refused = true;
                                }
                                error = Some(msg);
                            }
                        }
                        q.commit().await?;
                    }
                }
                let mut q = ctx.db.as_service().await?;
                record_source_run(&q, "usajobs", !refused, error.as_deref(), None, &json!({ "requests": requests, "items": items, "kept": kept, "failures": failures })).await?;
                q.commit().await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::HttpResponse;
    use super::super::super::testkit::{workspace, Kit};
    use super::super::sources::no_sleep;
    use super::*;

    #[test]
    fn reads_remote_ok_once_and_usajobs_per_agency() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "boards").await;
            let acme = kit.owner("insert into public.companies (workspace_id, name, domain, hiring) values ($1::uuid, 'Acme Robotics Inc', 'acmerobotics.com', '{\"titles\": [\"Account Executive\"]}') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let irs = kit.owner("insert into public.companies (workspace_id, name, domain) values ($1::uuid, 'Internal Revenue Service', 'irs.gov') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            let remote = json!([
                { "last_updated": 1, "legal": "Terms" },
                { "id": "1001", "company": "Acme Robotics", "position": "Platform Engineer (AWS)", "location": "Remote", "url": "https://remoteOK.com/remote-jobs/1001", "date": "2026-11-30T10:00:00+00:00", "tags": ["aws", "kubernetes"] },
                { "id": "1002", "company": "Acme Robotics", "position": "Data Engineer", "url": "https://remoteok.com/x/1002", "tags": ["aws"] },
                { "id": "1003", "company": "Acme Robotics", "position": "Account Executive", "url": "https://remoteok.com/x/1003" }
            ])
            .to_string();
            let usa = json!({ "SearchResult": { "SearchResultItems": [{ "MatchedObjectId": "A1", "MatchedObjectDescriptor": { "PositionTitle": "IT Specialist", "PositionURI": "https://www.usajobs.gov/job/A1", "OrganizationName": "Internal Revenue Service", "PublicationStartDate": "2026-11-28" } }] } }).to_string();
            let http = FakeHttp::new(move |r| {
                let body = if r.url == REMOTE_OK_API { remote.clone() } else { usa.clone() };
                Ok(HttpResponse { status: 200, headers: vec![], body: body.into_bytes() })
            });
            let (ctx, _) = kit.ctx("job_board_watch", http.clone(), &[("USAJOBS_EMAIL", "me@example.com"), ("USAJOBS_API_KEY", "KEY-12345678")]);
            let o = BoardOpts { sleep: no_sleep(), ..Default::default() };
            let run = |p: Value| {
                let (ctx, o) = (ctx.clone(), o.clone());
                async move { track_source_run(&ctx.clone(), "job_board_watch", &p.clone(), |r| run_job_board_watch(ctx, p, r, o)).await }
            };
            run(json!({})).await.unwrap();

            let sent = http.requests();
            assert_eq!(sent.len(), 2);
            assert_eq!(sent[0].url, REMOTE_OK_API);
            assert_eq!(sent[1].url, "https://data.usajobs.gov/api/Search?Keyword=Internal+Revenue+Service&DatePosted=7&ResultsPerPage=100&Fields=Min");
            assert!(sent[1].headers.contains(&("authorization-key".into(), "KEY-12345678".into())) && sent[1].headers.contains(&("user-agent".into(), "me@example.com".into())));
            let signals = kit.owner("select kind, source, company_id::text as company, dedupe_key from public.company_signals order by source, dedupe_key", &[]).await;
            assert_eq!(
                signals,
                vec![
                    json!({ "kind": "tool_change", "source": "job_needs", "company": acme, "dedupe_key": format!("job_need:tool:aws:{}", &crate::tasks::js::now_iso()[..7]) }),
                    json!({ "kind": "hiring", "source": "remoteok", "company": acme, "dedupe_key": "job_board:remoteok:1001" }),
                    json!({ "kind": "hiring", "source": "remoteok", "company": acme, "dedupe_key": "job_board:remoteok:1002" }),
                    json!({ "kind": "hiring", "source": "usajobs", "company": irs, "dedupe_key": "job_board:usajobs:A1" }),
                ]
            );
            let facts = kit.owner("select subject, kind, fact_key from public.public_facts order by fact_key", &[]).await;
            assert_eq!(facts.len(), 3, "{facts:?}");
            assert!(facts.iter().all(|f| f["kind"] == "job_needs"));
            let status = kit.owner("select source, usage, last_error from public.intel_source_status order by source", &[]).await;
            assert_eq!(status[0], json!({ "source": "remoteok", "usage": { "requests": 1, "items": 3, "kept": 3, "failures": 0 }, "last_error": null }));
            assert_eq!(status[1], json!({ "source": "usajobs", "usage": { "requests": 1, "items": 1, "kept": 1, "failures": 0 }, "last_error": null }));
            let checks = kit.owner("select detector, state ->> 'postings' as n from public.company_intent_checks", &[]).await;
            assert_eq!(checks, vec![json!({ "detector": "usajobs", "n": "1" })]);

            // Again: Remote OK from the cache, the agency not due for six days, nothing recorded twice.
            run(json!({})).await.unwrap();
            assert_eq!(http.requests().len(), 2);
            assert_eq!(kit.owner("select count(*)::int as n from public.company_signals", &[]).await[0]["n"], 4);
        });
    }

    #[test]
    fn a_refused_usajobs_key_stops_the_run() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "boards2").await;
            for (n, d) in [("Internal Revenue Service", "irs.gov"), ("Department of Veterans Affairs", "va.gov")] {
                kit.owner("insert into public.companies (workspace_id, name, domain) values ($1::uuid, $2, $3)", &[json!(ws), json!(n), json!(d)]).await;
            }
            let http = FakeHttp::status(401);
            let (ctx, _) = kit.ctx("job_board_watch", http.clone(), &[("USAJOBS_EMAIL", "me@example.com"), ("USAJOBS_API_KEY", "KEY-12345678")]);
            let p = json!({ "only": ["usajobs"] });
            track_source_run(&ctx.clone(), "job_board_watch", &p.clone(), |r| run_job_board_watch(ctx, p, r, BoardOpts { sleep: no_sleep(), ..Default::default() })).await.unwrap();
            assert_eq!(http.requests().len(), 1, "the first refusal stops the run");
            let s = kit.owner("select last_error, last_ok_at is null as never_ok from public.intel_source_status where source = 'usajobs'", &[]).await;
            assert_eq!(s, vec![json!({ "last_error": "USAJOBS refused the request (401).", "never_ok": true })]);
        });
    }
}
