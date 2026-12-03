//! Job posts into needs by the rules (packages/leads/src/profile/needs.ts dedupePosts, ruleNeeds, and aggregate.ts
//! aggregateNeeds, needSignals), for posts that carry their text (career boards). The tech list, quotes, title keys
//! and the department words are shared with boards.rs (the job boards' posts, which have no text).

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::boards::{city_key, dept_words, job_tech_list, norm, quote_at, seniority_of, title_key, Area};
use super::super::signals::SignalDraft;
use super::super::{cut, js_regex, len16, trim};
use crate::js_re;

/// A job post as the needs rules read it (needs.ts JobPostInput).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct JobPostInput {
    pub title: String,
    pub department: Option<String>,
    pub location: Option<String>,
    /// Plain text of the post (the feeds give an excerpt; never stored whole).
    pub text: Option<String>,
    /// The post's own page, else the board's.
    pub url: String,
    /// greenhouse, lever, …, website, remoteok, usajobs.
    pub source: String,
    pub compensation: Option<String>,
    pub tags: Option<Vec<String>>,
    pub posted: Option<String>,
}

impl JobPostInput {
    pub fn from_json(v: &Value) -> JobPostInput {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        JobPostInput {
            title: s("title").unwrap_or_default(),
            department: s("department"),
            location: s("location"),
            text: s("text"),
            url: s("url").unwrap_or_default(),
            source: s("source").unwrap_or_default(),
            compensation: s("compensation"),
            tags: v["tags"].as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()),
            posted: s("posted"),
        }
    }

    pub fn to_json(&self) -> Value {
        let mut o = json!({ "title": self.title, "department": self.department, "location": self.location, "text": self.text, "url": self.url, "source": self.source });
        if let Some(t) = &self.tags {
            o["tags"] = json!(t);
        }
        if let Some(p) = &self.posted {
            o["posted"] = json!(p);
        }
        if let Some(c) = &self.compensation {
            o["compensation"] = json!(c);
        }
        o
    }
}

/// A post once across its sources (dedupePosts), with its key.
#[derive(Debug, Clone, PartialEq)]
pub struct UniquePost {
    pub post: JobPostInput,
    pub key: String,
    pub sources: Vec<String>,
}

/// A value a post states, the words that state it and how it was read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Quoted {
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub method: String,
}

impl Quoted {
    fn rules(value: &str, quote: &str) -> Quoted {
        Quoted { value: value.into(), quote: quote.into(), method: "rules".into() }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct NeedTool {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub area: String,
    #[serde(default)]
    pub quote: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Initiative {
    #[serde(default)]
    pub what: String,
    #[serde(default)]
    pub area: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub method: String,
}

/// One post's needs (needs.ts JobNeeds), as the public fact job_needs stores it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct JobNeeds {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub tools: Vec<NeedTool>,
    #[serde(default)]
    pub initiatives: Vec<Initiative>,
    #[serde(default)]
    pub department: Option<Quoted>,
    #[serde(default)]
    pub seniority: Option<Quoted>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub remote: Option<Quoted>,
    #[serde(default)]
    pub budget: Option<Quoted>,
    #[serde(default)]
    pub posted: Option<String>,
}

impl JobNeeds {
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    /// A stored fact's value (missing parts empty, as the TypeScript reads `f.value as JobNeeds`).
    pub fn from_json(v: &Value) -> Option<JobNeeds> {
        serde_json::from_value(v.clone()).ok()
    }
}

// ---------------------------------------------------------------- patterns (read from needs.ts at build time)

const NEEDS_TS: &str = include_str!("../../../../../../../packages/leads/src/profile/needs.ts");

/// A regex literal's body as the regex crate reads it (`\/` is a plain slash).
fn literal(body: &str, flags: &str) -> Regex {
    js_regex(&body.replace(r"\/", "/"), flags.contains('i'))
}

/// The initiatives the rules know (INITIATIVES): label, area, pattern.
pub fn initiatives() -> &'static [(String, String, Regex)] {
    static L: OnceLock<Vec<(String, String, Regex)>> = OnceLock::new();
    L.get_or_init(|| {
        let row = js_re!(r#"^  \{ what: "([^"]+)", area: "(\w+)", re: /(.+)/([a-z]*) \},$"#);
        let out: Vec<_> = NEEDS_TS.lines().filter_map(|l| row.captures(l)).map(|c| (c[1].to_string(), c[2].to_string(), literal(&c[3], &c[4]))).collect();
        assert_eq!(out.len(), 14, "needs.ts INITIATIVES");
        out
    })
}

/// `const NAME = /.../flags;` from needs.ts.
fn constant(name: &str) -> Regex {
    let line = NEEDS_TS.lines().find(|l| l.starts_with(&format!("const {name} = /"))).unwrap_or_else(|| panic!("needs.ts {name}"));
    let c = js_re!(r"^const \w+ = /(.+)/([a-z]*);$").captures(line).unwrap_or_else(|| panic!("needs.ts {name}"));
    literal(&c[1], &c[2])
}

fn remote_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| constant("REMOTE"))
}

fn hybrid_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| constant("HYBRID"))
}

fn onsite_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| constant("ONSITE"))
}

/// Published pay (BUDGET).
fn budget_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let m = r"(?:[$€£¥]|USD|EUR|GBP|CAD|AUD|CHF|SEK|NOK|DKK|US\$|CA\$|A\$)";
        let n = r"\d{1,3}(?:[.,  ]\d{3})*(?:[.,]\d+)?\s?(?:k|K|tsd\.?|Tsd\.?)?";
        let src = format!(
            r"(?:{m}\s?{n}(?:\s?{m})?\s?(?:-|–|—|to|bis|à|a|tot|and)\s?{m}?\s?{n}(?:\s?{m})?|{n}\s?{m}\s?(?:-|–|to|bis|à|tot)\s?{n}\s?{m}|(?:salary|gehalt|salaire|salario|budget|pay range|compensation)[^.\n]{{0,30}}?{m}\s?{n}(?:\s?{m})?)(?:\s?(?:per|/|a|an|pro|par)\s?(?:year|annum|yr|hour|hr|month|jahr|stunde|monat|an|année|heure|mois|año|hora|mes|jaar|uur|maand))?"
        );
        js_regex(&src, true)
    })
}

// ---------------------------------------------------------------- the same post across sources

fn words(text: &str) -> HashSet<String> {
    js_re!(r"[^\p{L}\p{N}]+").split(&norm(text)).filter(|w| len16(w) >= 3).map(str::to_string).collect()
}

/// True when two post texts are the same post: 80% of their words shared.
fn same_text(a: &str, b: &str) -> bool {
    let (x, y) = (words(a), words(b));
    if x.len() < 20 || y.len() < 20 {
        return false;
    }
    let both = x.iter().filter(|w| y.contains(*w)).count();
    both as f64 / (x.len() + y.len() - both) as f64 >= 0.8
}

/// The post's key: its title and city.
pub fn post_key(title: &str, location: Option<&str>) -> String {
    format!("{}|{}", title_key(title), city_key(location))
}

/// dedupePosts: the same post across sources once (the same title in the same city, or a city on one side only, and
/// the same text when both have one); the first post wins and the others add their source.
pub fn dedupe_posts(posts: &[JobPostInput]) -> Vec<UniquePost> {
    let mut out: Vec<UniquePost> = Vec::new();
    for p in posts {
        let (tk, ck) = (title_key(&p.title), city_key(p.location.as_deref()));
        let same = out.iter_mut().find(|o| {
            if title_key(&o.post.title) != tk {
                return false;
            }
            let oc = city_key(o.post.location.as_deref());
            if oc != ck && !oc.is_empty() && !ck.is_empty() {
                return false;
            }
            match (o.post.text.as_deref().filter(|t| !t.is_empty()), p.text.as_deref().filter(|t| !t.is_empty())) {
                (Some(a), Some(b)) if len16(a) >= 200 && len16(b) >= 200 => same_text(a, b),
                _ => true,
            }
        });
        if let Some(same) = same {
            if !same.sources.contains(&p.source) {
                same.sources.push(p.source.clone());
            }
            if same.post.text.as_deref().is_none_or(str::is_empty) && p.text.as_deref().is_some_and(|t| !t.is_empty()) {
                same.post.text = p.text.clone();
            }
            if same.post.compensation.as_deref().is_none_or(str::is_empty) && p.compensation.as_deref().is_some_and(|t| !t.is_empty()) {
                same.post.compensation = p.compensation.clone();
            }
            continue;
        }
        out.push(UniquePost { post: p.clone(), key: format!("{tk}|{ck}"), sources: vec![p.source.clone()] });
    }
    out
}

// ---------------------------------------------------------------- one post's needs

/// needs.ts departmentOf: the title rules, the other languages' words in the title, then the department field.
fn department_of(title: &str, field: Option<&str>) -> Option<&'static str> {
    use climbos_directory::clean::titles::department_of_title;
    let by_title = department_of_title(title);
    if by_title.is_some_and(|d| d != "other") {
        return by_title;
    }
    let words_match = |s: &str| dept_words().iter().find(|(re, _)| re.is_match(s).unwrap_or(false)).map(|(_, d)| *d);
    if let Some(d) = words_match(title) {
        return Some(d);
    }
    if let Some(f) = field.filter(|f| !f.is_empty()) {
        if let Some(d) = words_match(f) {
            return Some(d);
        }
        if let Some(d) = department_of_title(f).filter(|d| *d != "other") {
            return Some(d);
        }
    }
    by_title
}

fn quote_of(text: &str, m: &regex::Match) -> String {
    quote_at(text, m.start(), m.len())
}

/// ruleNeeds: the needs one post states, by the rules. `employer`: its own products aren't tools it's buying.
pub fn rule_needs(p: &UniquePost, employer: Option<&str>) -> JobNeeds {
    let post = &p.post;
    let body = cut(post.text.as_deref().unwrap_or(""), 6000);
    let tags = post.tags.as_ref().map(|t| t.join(", ")).unwrap_or_default();
    let all = [post.title.as_str(), tags.as_str(), body.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    let alnum = |s: &str| js_re!(r"[^\p{L}\p{N}]+").replace_all(s, "").into_owned();
    let own = employer.filter(|e| !e.is_empty()).map(|e| alnum(&norm(e))).unwrap_or_default();
    let mut tools: Vec<NeedTool> = Vec::new();
    for t in job_tech_list() {
        if !own.is_empty() && len16(&own) >= 3 && alnum(&norm(&t.name)) == own {
            continue;
        }
        if let Ok(Some(m)) = t.re.find(&all) {
            if !tools.iter().any(|x| x.name == t.name) {
                tools.push(NeedTool { name: t.name.clone(), area: t.area.name().into(), quote: quote_at(&all, m.start(), m.end() - m.start()) });
            }
        }
    }
    let mut found: Vec<Initiative> = Vec::new();
    for (what, area, re) in initiatives() {
        if let Some(m) = re.find(&body) {
            if !found.iter().any(|x| &x.what == what) {
                found.push(Initiative { what: what.clone(), area: area.clone(), quote: quote_of(&body, &m), method: "rules".into() });
            }
        }
    }
    // A data team is a new team too; keep the more specific one.
    if found.iter().any(|i| i.what == "building a data team") {
        found.retain(|i| i.what != "building a new team");
    }
    let loc = post.location.as_deref().map(trim).filter(|l| !l.is_empty()).map(str::to_string);
    let lm = loc.as_deref().and_then(|l| remote_re().find(l));
    let loc_hybrid = loc.as_deref().and_then(|l| hybrid_re().find(l));
    let remote = if let Some(l) = loc_hybrid.and(loc.as_deref()) {
        Some(Quoted::rules("hybrid", l))
    } else if let Some(hm) = hybrid_re().find(&body) {
        Some(Quoted::rules("hybrid", &quote_of(&body, &hm)))
    } else if lm.is_some() {
        loc.as_deref().map(|l| Quoted::rules("remote", l))
    } else {
        match (remote_re().find(&body), onsite_re().find(&body)) {
            (Some(rm), None) => Some(Quoted::rules("remote", &quote_of(&body, &rm))),
            (None, Some(om)) => Some(Quoted::rules("onsite", &quote_of(&body, &om))),
            _ => None,
        }
    };
    let comp = post.compensation.as_deref().map(trim).filter(|c| !c.is_empty());
    let budget = match comp {
        Some(c) => Some(Quoted { value: cut(c, 120), quote: cut(c, 160), method: "rules".into() }),
        None => budget_re().find(&body).map(|bm| Quoted::rules(trim(bm.as_str()), &quote_of(&body, &bm))),
    };
    JobNeeds {
        key: p.key.clone(),
        title: post.title.clone(),
        url: post.url.clone(),
        sources: p.sources.clone(),
        tools,
        initiatives: found,
        department: department_of(&post.title, post.department.as_deref()).map(|d| Quoted::rules(d, &post.title)),
        seniority: seniority_of(&post.title).map(|s| Quoted::rules(s, &post.title)),
        location: loc,
        remote,
        budget,
        posted: post.posted.clone(),
    }
}

// ---------------------------------------------------------------- the company's needs as signals (aggregate.ts)

/// Titles that name the people outright, for the signal's words.
fn who(posts: &[&JobNeeds]) -> &'static str {
    let n = posts.len();
    let people: [(&Regex, &str, &str); 4] = [
        (js_re!(r"engineer|developer|entwickler|ingénieur|ingeniero|programmer|devops|\bsre\b", i), "engineer", "engineers"),
        (js_re!(r"\b(sales|account executive|business development|vertrieb|commercial)\b", i), "salesperson", "salespeople"),
        (js_re!(r"\bmarketing\b", i), "marketer", "marketers"),
        (js_re!(r"\bdesigner\b", i), "designer", "designers"),
    ];
    for (re, one, many) in people {
        if posts.iter().filter(|p| re.is_match(&p.title)).count() * 2 > n {
            return if n == 1 { one } else { many };
        }
    }
    if n == 1 {
        "role"
    } else {
        "roles"
    }
}

/// needSignals with the shipped gate (tools only; initiatives are stored with each post but held back from signals):
/// one hiring-need signal per tool the posts point to (in two posts or more, or in one post's title), at most `max`.
pub fn need_signals(needs: &[JobNeeds], at: &str, max: usize) -> Vec<SignalDraft> {
    let month = cut(at, 7);
    // (tool, area, posts, quotes) in first-seen order.
    let mut groups: Vec<(String, Area, Vec<&JobNeeds>, Vec<Value>)> = Vec::new();
    for n in needs {
        for t in &n.tools {
            let q = json!({ "title": n.title, "url": n.url, "quote": t.quote });
            match groups.iter_mut().find(|g| g.0 == t.name) {
                Some(g) => {
                    g.2.push(n);
                    g.3.push(q);
                }
                None => groups.push((t.name.clone(), Area::of(&t.area), vec![n], vec![q])),
            }
        }
    }
    let mut aggs: Vec<_> = groups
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
        .take(max)
        .map(|(label, area, posts, quotes)| {
            let n = posts.len();
            let budgets: Vec<String> = posts.iter().filter_map(|p| p.budget.as_ref().map(|b| b.value.clone()).filter(|v| !v.is_empty())).take(3).collect();
            let mut detail = json!({ "change": "hiring_need", "classified_by": "model", "extracted_by": "rules", "need": area.need(), "area": area.name(), "tool": label, "roles": n, "posts": quotes.iter().take(5).collect::<Vec<_>>() });
            if !budgets.is_empty() {
                detail["budgets"] = json!(budgets);
            }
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
