//! News as buying signals and the daily news watch: packages/leads/src/signals-news.ts (headline classes, the
//! article-to-company match, newsSignals, GDELT's DOC API, news dates), news-watch.ts (Google Alerts entries, matching
//! an article list to a workspace's companies), intel/alert-feeds.ts, signals-registers.ts filerKey and
//! company-names.ts domainLabel, and apps/worker/src/tasks/news-watch.ts (the `news_watch` kind).

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::feeds::{read_feed, Feed};
use super::signals::{insert_signals, load_intent_context, mark_checked, record_source_run, setting_on, source_run_only, track_source_run, IntentContext, SignalDraft, SourceRun};
use super::sources::{iso, js_date, real_now, real_sleep, safe_fetch, sha256_hex, Now, SafeOpts, Sleep};
use super::{cut, len16, squash, strings, text_of, trim, JS_WS};
use crate::js_re;
use crate::tasks::http::Http;
use crate::tasks::{TaskCtx, TaskError, TaskFuture, TaskResult};

// ---------------------------------------------------------------- names

const NAME_SUFFIXES: [&str; 24] = ["ltd", "limited", "plc", "llp", "lllp", "lp", "llc", "pllc", "pc", "pbc", "inc", "incorporated", "corp", "corporation", "co", "company", "the", "sa", "nv", "ag", "gmbh", "bv", "pty", "dba"];

/// Accents off: NFKD with the combining marks U+0300–U+036F taken out.
pub fn strip_accents(s: &str) -> String {
    let d = crate::search::lexicon::decompose(s, true);
    d.chars().filter(|c| !('\u{300}'..='\u{36F}').contains(c)).collect()
}

/// "Anthropic, PBC (ANT) (CIK 0002130357)" -> "anthropic"; "APPLE INC /CA/" -> "apple".
pub fn filer_key(raw: &str) -> String {
    let s = js_re!(r"\s*\(CIK \d+\)\s*", i).replace_all(raw, " ");
    let s = js_re!(r"\s*\([A-Z0-9.\-, ]{1,20}\)\s*").replace_all(&s, " ");
    let s = strip_accents(&s).to_lowercase();
    let s = js_re!(r"/[a-z]{2,3}/?\s*$").replace(&s, " ");
    let s = s.replace('&', " and ");
    let s = js_re!(r"[^a-z0-9]+").replace_all(&s, " ");
    s.split(' ').filter(|w| !w.is_empty() && !NAME_SUFFIXES.contains(w)).collect::<Vec<_>>().join(" ")
}

/// "www.smile-dental.co.uk" -> "smiledental".
pub fn domain_label(domain: &str) -> String {
    let host = domain.to_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    host.split('.').next().unwrap_or("").chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// `trimStart`.
fn trim_start(s: &str) -> &str {
    let t = trim(s);
    if t.is_empty() {
        return "";
    }
    &s[t.as_ptr() as usize - s.as_ptr() as usize..]
}

fn host_of(d: &str) -> String {
    let d = d.to_lowercase();
    d.strip_prefix("www.").unwrap_or(&d).to_string()
}

fn is_alnum(c: char) -> bool {
    js_re!(r"^[\p{L}\p{N}]$").is_match(c.encode_utf8(&mut [0; 4]))
}

/// One character for comparing without case (JavaScript's `iu` canonicalisation, for the characters names use).
fn fold(c: char) -> char {
    let mut l = c.to_lowercase();
    match (l.next(), l.next()) {
        (Some(x), None) => x,
        _ => c,
    }
}

/// `(^|[^\p{L}\p{N}])needle(?=$|[^\p{L}\p{N}])` with or without the `i` flag: the needle in whole words.
pub fn whole_word(hay: &str, needle: &str, ignore_case: bool) -> bool {
    let h: Vec<char> = hay.chars().collect();
    let n: Vec<char> = needle.chars().collect();
    if n.len() > h.len() {
        return false;
    }
    let eq = |a: char, b: char| if ignore_case { fold(a) == fold(b) } else { a == b };
    (0..=h.len() - n.len()).any(|i| (i == 0 || !is_alnum(h[i - 1])) && n.iter().enumerate().all(|(j, c)| eq(h[i + j], *c)) && (i + n.len() == h.len() || !is_alnum(h[i + n.len()])))
}

/// True when the headline names the company in whole words (its name or its name without "Inc", "LLC"...).
pub fn headline_names(title: &str, name: &str) -> bool {
    let name = trim(&squash(name)).to_string();
    let key = filer_key(&name);
    if key.is_empty() || len16(&key) < 3 {
        return false;
    }
    whole_word(title, &name, true) || whole_word(title, &key, true)
}

// ---------------------------------------------------------------- headline classes

pub const CLASSES: [&str; 5] = ["funding", "expansion", "leadership", "launch", "partnership"];

fn rules() -> &'static [(&'static str, regex::Regex)] {
    static R: std::sync::OnceLock<Vec<(&'static str, regex::Regex)>> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        vec![
            ("funding", super::js_regex(r"\b(raises?|raised|raising|funding round|funding|series [a-f]\b|seed round|pre-seed|secures \$|closes \$|valuation|backed by|investment from)\b", true)),
            ("expansion", super::js_regex(r"\b(opens?|opening|expands?|expanding|expansion|new (?:office|offices|location|locations|store|stores|headquarters|hq|plant|factory|facility|warehouse|clinic|branch)|enters? (?:the )?[\w\s-]{0,30}market|acquires?|acquired|acquisition of)\b", true)),
            ("leadership", super::js_regex(r"\b(appoints?|appointed|names? (?:new )?[\w\s-]{0,30}(?:ceo|cfo|cto|coo|cmo|cro|president|chief|chair)|new (?:ceo|cfo|cto|coo|cmo|president|chief executive)|hires? [\w\s-]{0,30}(?:ceo|chief|president)|steps? down|to step down|joins as|promoted to)\b", true)),
            ("launch", super::js_regex(r"\b(launch(?:es|ed|ing)?|unveils?|unveiled|introduces?|introduced|debuts?|rolls? out|releases? new)\b", true)),
            ("partnership", super::js_regex(r"\b(partners? with|partnered with|partnership|teams? up|collaborat\w+ with|alliance|joins forces|signs? (?:a )?(?:deal|agreement))\b", true)),
        ]
    })
}

/// The classes a headline matches (empty when none).
pub fn classify_headline(title: &str) -> Vec<&'static str> {
    rules().iter().filter(|(_, re)| re.is_match(title)).map(|(c, _)| *c).collect()
}

/// The kind, strength and reason a headline class becomes ("other": plain news).
pub fn news_class_signal(c: &str) -> (&'static str, f64, &'static str) {
    match c {
        "funding" => ("funding", 0.75, "In the news: raised money"),
        "expansion" => ("expansion", 0.7, "In the news: expanding"),
        "leadership" => ("leadership", 0.7, "In the news: new leadership"),
        "launch" => ("news", 0.55, "In the news: launched something new"),
        "partnership" => ("news", 0.55, "In the news: new partnership"),
        _ => ("news", 0.45, "In the news"),
    }
}

// ---------------------------------------------------------------- articles

/// A news article from any source: GDELT's fields, and a snippet, publisher and ISO date when the source has them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NewsArticle {
    pub url: String,
    pub title: String,
    pub seendate: String,
    pub domain: String,
    pub language: Option<String>,
    pub snippet: Option<String>,
    pub publisher: Option<String>,
    /// Some(None): the source gave no date (`at: null`).
    pub at: Option<Option<String>>,
}

impl NewsArticle {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "url": self.url, "title": self.title, "seendate": self.seendate, "domain": self.domain });
        if let Some(l) = &self.language {
            v["language"] = json!(l);
        }
        if let Some(s) = &self.snippet {
            v["snippet"] = json!(s);
        }
        if let Some(p) = &self.publisher {
            v["publisher"] = json!(p);
        }
        if let Some(a) = &self.at {
            v["at"] = json!(a);
        }
        v
    }
    pub fn from_json(v: &Value) -> NewsArticle {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        NewsArticle {
            url: s("url").unwrap_or_default(),
            title: s("title").unwrap_or_default(),
            seendate: s("seendate").unwrap_or_default(),
            domain: s("domain").unwrap_or_default(),
            language: s("language"),
            snippet: s("snippet"),
            publisher: s("publisher"),
            at: v.get("at").map(|a| a.as_str().map(str::to_string)),
        }
    }
}

pub const GDELT_DOC_API: &str = "https://api.gdeltproject.org/api/v2/doc/doc";
/// At least this long between two GDELT requests.
pub const GDELT_GAP_MS: f64 = 5_500.0;
/// How long to wait before asking GDELT again after it refused.
pub const GDELT_RETRY_MS: u64 = 20_000;
pub const NEWS_MAX_AGE_DAYS: f64 = 120.0;

/// GDELT's answer (plain text, not JSON, for a bad query: no articles).
pub fn parse_gdelt(body: &str) -> Vec<NewsArticle> {
    if !trim(body).starts_with('{') {
        return vec![];
    }
    let Ok(json) = serde_json::from_str::<Value>(body) else { return vec![] };
    let mut out = Vec::new();
    for r in json["articles"].as_array().cloned().unwrap_or_default() {
        let (Some(url), Some(title), Some(seen)) = (r["url"].as_str(), r["title"].as_str(), r["seendate"].as_str()) else { continue };
        if !js_re!(r"^https?://").is_match(url) {
            continue;
        }
        let title = js_re!(r"\s+([,.:;!?])").replace_all(&squash(title), "$1").into_owned();
        out.push(NewsArticle {
            url: url.into(),
            title: trim(&title).to_string(),
            seendate: seen.into(),
            domain: r["domain"].as_str().map(str::to_lowercase).unwrap_or_default(),
            language: r["language"].as_str().map(str::to_string),
            ..Default::default()
        });
    }
    out
}

/// "20261125T103000Z" -> ISO.
pub fn gdelt_date(s: &str) -> Option<String> {
    let c = js_re!(r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$").captures(s)?;
    Some(format!("{}-{}-{}T{}:{}:{}Z", &c[1], &c[2], &c[3], &c[4], &c[5], &c[6]))
}

/// The name as news writes it: "ForeFlight, LLC" -> "ForeFlight".
pub fn news_query_name(name: &str) -> String {
    let n = js_re!(r#"["()]"#).replace_all(name, " ");
    let mut n = trim(&squash(&n)).to_string();
    for _ in 0..2 {
        let shorter = js_re!(r"[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|llp|plc|pbc|gmbh)\.?$", i).replace(&n, "");
        let shorter = trim(&shorter).to_string();
        if len16(&shorter) >= 3 {
            n = shorter;
        }
    }
    cut(&n, 80)
}

fn doc_url(query: &str, max: u32, timespan: &str) -> String {
    let mut u = url::Url::parse(GDELT_DOC_API).unwrap_or_else(|_| unreachable!());
    u.query_pairs_mut().append_pair("query", query).append_pair("mode", "ArtList").append_pair("format", "json").append_pair("maxrecords", &max.to_string()).append_pair("timespan", timespan).append_pair("sort", "DateDesc");
    u.to_string()
}

/// GDELT's query for a company's name.
pub fn gdelt_url(name: &str, timespan: Option<&str>, max: Option<u32>) -> String {
    doc_url(&format!("\"{}\" sourcelang:english", news_query_name(name)), max.unwrap_or(50), timespan.unwrap_or("3months"))
}

/// GDELT's query for a phrase (a monitored topic), English, newest first.
pub fn gdelt_query_url(phrase: &str, timespan: Option<&str>, max: Option<u32>) -> String {
    let p = js_re!(r#"["()]"#).replace_all(phrase, " ");
    let p = cut(trim(&squash(&p)), 80);
    doc_url(&format!("\"{p}\" sourcelang:english"), max.unwrap_or(75), timespan.unwrap_or("2d"))
}

/// One GDELT query: a refusal (429) is asked once more after GDELT_RETRY_MS; a second is "GDELT asked us to slow down."
pub async fn ask_gdelt(http: &dyn Http, url: &str, sleep: &Sleep) -> Result<Vec<NewsArticle>, String> {
    let o = SafeOpts { trusted: true, accept: Some("application/json".into()), timeout_ms: 45_000, max_bytes: 2_000_000, ..Default::default() };
    let mut res = safe_fetch(http, url, &o).await?;
    if res.status == 429 {
        sleep(GDELT_RETRY_MS).await;
        res = safe_fetch(http, url, &o).await?;
    }
    if res.status == 429 {
        return Err("GDELT asked us to slow down.".into());
    }
    if res.status != 200 {
        return Err(format!("GDELT answered {}.", res.status));
    }
    Ok(parse_gdelt(&res.body))
}

const UNIT_DAYS: [(&str, f64); 6] = [("minute", 1.0 / 1440.0), ("hour", 1.0 / 24.0), ("day", 1.0), ("week", 7.0), ("month", 30.0), ("year", 365.0)];

/// A news date as search engines write it ("3 days ago", "Nov 20, 2024", ISO) -> ISO, else None.
pub fn news_date(s: Option<&str>, now: f64) -> Option<String> {
    let raw = s.unwrap_or("");
    let v = trim(raw).to_lowercase();
    if v.is_empty() {
        return None;
    }
    if v == "yesterday" {
        return Some(iso(now - 86_400_000.0));
    }
    if let Some(c) = js_re!(r"^(\d+|an?|one)\s+(minute|hour|day|week|month|year)s?\s+ago$").captures(&v) {
        let n = if c[1].bytes().all(|b| b.is_ascii_digit()) { c[1].parse::<f64>().unwrap_or(1.0) } else { 1.0 };
        let unit = UNIT_DAYS.iter().find(|(u, _)| *u == &c[2]).map(|(_, d)| *d).unwrap_or(1.0);
        return Some(iso(now - n * unit * 86_400_000.0));
    }
    js_date(trim(raw)).map(iso)
}

// ---------------------------------------------------------------- matching an article to a company

/// The company as news matching sees it (RegisterCompany with its industry word; no street address).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NewsCompany {
    pub id: String,
    pub name: String,
    pub domain: Option<String>,
    pub city: Option<String>,
    pub category: Option<String>,
}

impl NewsCompany {
    pub fn from_row(r: &Value, id_key: &str) -> NewsCompany {
        let s = |k: &str| r[k].as_str().map(str::to_string);
        NewsCompany { id: text_of(&r[id_key]).unwrap_or_default(), name: s("name").unwrap_or_default(), domain: s("domain"), city: s("city"), category: s("category") }
    }
}

fn context_words(c: &NewsCompany) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(city) = c.city.as_deref().map(trim).filter(|x| !x.is_empty()) {
        out.push(city.to_string());
    }
    for w in js_re!(r"[^A-Za-z]+").split(c.category.as_deref().unwrap_or("")) {
        if w.len() >= 5 {
            out.push(w.to_string());
        }
    }
    if let Some(d) = c.domain.as_deref().filter(|d| !d.is_empty()) {
        out.push(host_of(d));
    }
    out
}

fn not_news_domain() -> &'static regex::Regex {
    js_re!(r"(^|\.)(linkedin\.com|indeed\.[a-z.]+|glassdoor\.[a-z.]+|ziprecruiter\.com|dice\.com|theladders\.com|ladders\.com|simplify\.jobs|monster\.com|careerbuilder\.com|builtin[a-z]*\.com|wellfound\.com|lensa\.com|jooble\.org|talent\.com|salary\.com|payscale\.com|comparably\.com|pissedconsumer\.com|trustpilot\.com|yelp\.[a-z.]+|bbb\.org|g2\.com|capterra\.[a-z.]+|crunchbase\.com|dealroom\.co|zoominfo\.com|pitchbook\.com|jobgether\.com|cbinsights\.com|tracxn\.com|owler\.com|rocketreach\.co|dnb\.com|opencorporates\.com|bizapedia\.com|fmcsa\.dot\.gov|mycareersfuture\.gov\.sg)$", i)
}

/// True when a search result can be news about a company at all.
pub fn newsworthy(title: &str, domain: &str) -> bool {
    let not_title = js_re!(r"\s@\s|\b(jobs?|job opening|hiring now|now hiring|careers?|salary|salaries|apply now|internship|phone number|customer service|contact us|reviews?|ratings?|pricing|plan costs|price list|coupons?|promo codes?|usdot|mc number|company profile|competitors|alternatives|vs\.?|orientation|dress code|login|sign in)\b", i);
    let job_ad = js_re!(r"^[^:|]{0,80}\b(engineer|developer|manager|specialist|director|analyst|coordinator|associate|technician|representative|intern|driver|assistant|consultant|designer|accountant|nurse|clerk|supervisor|lead)\b\s+(at|@)\s", i);
    !not_news_domain().is_match(&host_of(domain)) && !not_title.is_match(title) && !job_ad.is_match(title)
}

fn title_case(title: &str, except: &str) -> bool {
    let words: Vec<&str> = js_re!(r"\s+").split(title).filter(|w| js_re!(r"^\p{L}{4,}").is_match(w) && *w != except).collect();
    if words.is_empty() {
        return true;
    }
    words.iter().filter(|w| js_re!(r"^\p{Lu}").is_match(w)).count() as f64 / words.len() as f64 >= 0.6
}

fn own_domain(c: &NewsCompany) -> String {
    c.domain.as_deref().filter(|d| !d.is_empty()).map(host_of).unwrap_or_default()
}

fn is_own(a: &NewsArticle, own: &str) -> bool {
    let h = host_of(&a.domain);
    !own.is_empty() && (h == own || h.ends_with(&format!(".{own}")))
}

/// How sure we are an article is about this company: 2 or more counts (signals-news.ts articleMatch).
pub fn article_match(a: &NewsArticle, c: &NewsCompany, corroborated: bool) -> u32 {
    article_match_with(a, c, corroborated, &[])
}

// intel2-B: articleMatch and newsSignals with the company's US state name among the context words (usStateOf, for
// intent_watch's companies, which have an address) and the local model's classes (stage 2b).
/// [`article_match`] with `extra` context words (the company's US state name, lower case).
pub fn article_match_with(a: &NewsArticle, c: &NewsCompany, corroborated: bool, extra: &[String]) -> u32 {
    let own = own_domain(c);
    if is_own(a, &own) {
        return 2;
    }
    let name = trim(&squash(&c.name)).to_string();
    let key = filer_key(&name);
    if key.is_empty() || len16(&key) < 3 || !headline_names(&a.title, &c.name) {
        return 0;
    }
    let mut score = 0;
    if key.split(' ').count() >= 2 && key.replace(' ', "").len() >= 9 {
        score += 1;
    }
    let t = a.title.to_lowercase();
    let text = format!("{t} {}", a.snippet.as_deref().unwrap_or("").to_lowercase());
    if context_words(c).iter().chain(extra).any(|w| text.contains(&w.to_lowercase())) {
        score += 1;
    }
    let label = if own.is_empty() { String::new() } else { domain_label(&own) };
    let compact = key.replace(' ', "");
    if !own.is_empty() && (t.contains(&own) || (label.len() >= 6 && label != compact && t.contains(&label))) {
        score += 1;
    }
    if !key.contains(' ') {
        let stored = js_re!(r"[\s,]+").split(&name).next().unwrap_or("").to_string();
        let word = if js_re!(r"^\p{Lu}").is_match(&stored) {
            stored
        } else {
            let mut ch = stored.chars();
            match ch.next() {
                Some(f) => f.to_uppercase().collect::<String>() + ch.as_str(),
                None => String::new(),
            }
        };
        if !whole_word(&a.title, &word, false) {
            return 0;
        }
        if js_re!(r"\p{Ll}\p{Lu}").is_match(&word) && label == compact {
            return score.max(2);
        }
        let head = trim_start(&a.title);
        let first = head.starts_with(word.as_str()) && !{
            let rest = &head[word.len()..];
            js_re!(r"^(['’]s\b|\s+(launches|raises|opens|adds|hires|names|appoints|acquires|buys|partners|unveils|announces|expands|files|cuts|lays|wins|signs|releases|introduces|debuts|secures|closes|reports|posts|plans|says|teams|joins|moves|enters|rolls|brings|makes|gets|lands|taps|picks|completes|reaches|agrees|sells|invests|builds|integrates|ships|rebrands|relocates|promotes|is|has|to|will)\b)").is_match(rest)
        };
        if !title_case(&a.title, &word) && !first {
            score += 1;
        } else if score == 0 {
            return 0;
        }
    }
    if corroborated && label.len() >= 5 && label == compact {
        score += 1;
    }
    score
}

pub const CORROBORATING_PUBLISHERS: usize = 3;

fn story_words(s: &str) -> Vec<String> {
    const FILLER: [&str; 14] = ["with", "from", "into", "that", "this", "their", "after", "amid", "about", "over", "will", "have", "news", "says"];
    js_re!(r"[^a-z0-9]+").split(&s.to_lowercase()).filter(|w| w.len() >= 4 && !FILLER.contains(w)).map(str::to_string).collect()
}

/// Two headlines tell the same story when 40% or more of the shorter one's words are in the other.
pub fn same_story(a: &HashSet<String>, b: &HashSet<String>) -> bool {
    let (small, big) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    if small.len() < 3 {
        return false;
    }
    small.iter().filter(|w| big.contains(*w)).count() as f64 / small.len() as f64 >= 0.4
}

/// A headline cut to 140 characters at a word, with an ellipsis.
pub fn short_headline(title: &str) -> String {
    if len16(title) <= 140 {
        return title.to_string();
    }
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(&format!(r"[{JS_WS}]+[^{JS_WS}]*$")).unwrap_or_else(|e| panic!("{e}")));
    format!("{}…", re.replace(&cut(title, 139), ""))
}

/// Signals from a news answer: matched, newsworthy articles from the last NEWS_MAX_AGE_DAYS days, one per headline,
/// the strongest 3, one per story.
pub fn news_signals(articles: &[NewsArticle], c: &NewsCompany, source: &str, now: f64) -> Vec<SignalDraft> {
    news_signals_with(articles, c, source, now, &[], None)
}

/// [`news_signals`] with `extra` context words and the local model's class per headline the rules can't place
/// (`Some(None)`: the model couldn't either; "hiring" isn't a news class). A model's class is marked `classed_by`.
pub fn news_signals_with(articles: &[NewsArticle], c: &NewsCompany, source: &str, now: f64, extra: &[String], model: Option<&HashMap<String, Option<String>>>) -> Vec<SignalDraft> {
    let classes_of = |title: &str| -> (Vec<&'static str>, bool) {
        let rules = classify_headline(title);
        if !rules.is_empty() {
            return (rules, false);
        }
        match model.and_then(|m| m.get(title)).and_then(|k| k.as_deref()).and_then(|k| CLASSES.iter().find(|c| **c == k)) {
            Some(k) => (vec![*k], true),
            None => (vec![], false),
        }
    };
    let oldest = now - NEWS_MAX_AGE_DAYS * 86_400_000.0;
    let own = own_domain(c);
    let usable: Vec<&NewsArticle> = articles.iter().filter(|a| newsworthy(&a.title, &a.domain)).collect();
    let publishers: HashSet<String> = usable.iter().filter(|a| !is_own(a, &own) && headline_names(&a.title, &c.name)).map(|a| host_of(&a.domain)).filter(|h| !h.is_empty()).collect();
    let corroborated = publishers.len() >= CORROBORATING_PUBLISHERS;
    let mut out: Vec<SignalDraft> = Vec::new();
    let mut seen_titles = HashSet::new();
    for a in usable {
        if article_match_with(a, c, corroborated, extra) < 2 {
            continue;
        }
        let (classes, by_model) = classes_of(&a.title);
        if is_own(a, &own) && classes.is_empty() {
            continue;
        }
        let at = match &a.at {
            Some(Some(s)) => s.clone(),
            _ => gdelt_date(&a.seendate).unwrap_or_default(),
        };
        if at.is_empty() {
            continue;
        }
        if js_date(&at).is_some_and(|t| t < oldest) {
            continue;
        }
        let title_key = trim(&js_re!(r"[^a-z0-9]+").replace_all(&a.title.to_lowercase(), " ")).to_string();
        if !seen_titles.insert(title_key) {
            continue;
        }
        let clear = (classes.len() == 1).then(|| news_class_signal(classes[0]));
        let publisher = a.publisher.as_deref().map(trim).filter(|p| !p.is_empty());
        let place = publisher.map(str::to_string).or_else(|| Some(a.domain.clone()).filter(|d| !d.is_empty())).unwrap_or_else(|| "news".into());
        let mut detail = json!({ "headline": cut(&a.title, 300), "domain": a.domain, "publisher": a.publisher, "classes": classes, "ambiguous": clear.is_none(), "seen": at });
        if by_model {
            detail["classed_by"] = json!("e5");
        }
        let mut s = SignalDraft::new(clear.map(|c| c.0).unwrap_or("news"), cut(&format!("{} ({place})", short_headline(&a.title)), 300), detail);
        s.reason = Some(cut(clear.map(|c| c.2).unwrap_or("In the news"), 200));
        s.strength = Some(clear.map(|c| c.1).unwrap_or(0.45));
        s.event_at = Some(at.clone());
        s.source = Some(source.into());
        s.source_url = Some(cut(&a.url, 2000));
        s.dedupe_key = Some(format!("news:{}", &sha256_hex(&a.url)[..24]));
        out.push(s);
    }
    let name_words: HashSet<String> = story_words(&c.name).into_iter().collect();
    let mut order: Vec<usize> = (0..out.len()).collect();
    order.sort_by(|p, q| out[*q].strength.unwrap_or(0.0).partial_cmp(&out[*p].strength.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal).then(p.cmp(q)));
    let mut chosen: Vec<(usize, HashSet<String>)> = Vec::new();
    for i in order {
        let x = &out[i];
        let headline = x.detail["headline"].as_str().map(str::to_string).unwrap_or_else(|| x.title.clone());
        let words: HashSet<String> = story_words(&headline).into_iter().filter(|w| !name_words.contains(w)).collect();
        if chosen.iter().any(|(_, o)| same_story(&words, o)) {
            continue;
        }
        chosen.push((i, words));
        if chosen.len() >= 3 {
            break;
        }
    }
    chosen.into_iter().map(|(i, _)| out[i].clone()).collect()
}

// ---------------------------------------------------------------- Google Alerts and article lists (news-watch.ts)

/// Only Google Alerts feed links are accepted; http upgraded, duplicates dropped; the rest listed as rejected.
pub fn clean_alert_feeds(raw: &[String]) -> (Vec<String>, Vec<String>) {
    let mut feeds: Vec<String> = Vec::new();
    let mut rejected = Vec::new();
    for r in raw {
        let s = js_re!(r"^http://", i).replace(trim(r), "https://");
        let s = js_re!(r"^https://google\.com/", i).replace(&s, "https://www.google.com/");
        let s = js_re!(r"[?#].*$").replace(&s, "").into_owned();
        if s.is_empty() {
            continue;
        }
        if !js_re!(r"^https://www\.google\.com/alerts/feeds/\d{5,30}/\d{5,30}$").is_match(&s) {
            rejected.push(cut(trim(r), 200));
        } else if !feeds.contains(&s) {
            feeds.push(s);
        }
    }
    feeds.truncate(20);
    (feeds, rejected)
}

fn strip_tags(s: &str) -> String {
    let s = js_re!(r"<[^>]*>").replace_all(s, "");
    let s = s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ");
    trim(&squash(&s)).to_string()
}

/// The article behind a Google redirect link (its `url` parameter), else the link itself.
pub fn unwrap_google_link(link: &str) -> Option<String> {
    let u = url::Url::parse(link).ok()?;
    let http = js_re!(r"^https?://", i);
    if js_re!(r"(^|\.)google\.[a-z.]+$", i).is_match(u.host_str().unwrap_or("")) && u.path() == "/url" {
        let get = |k: &str| u.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
        let target = get("url").or_else(|| get("q"));
        return target.filter(|t| !t.is_empty() && http.is_match(t));
    }
    http.is_match(link).then(|| link.to_string())
}

/// A Google Alerts feed's entries as news articles (titles without Google's <b> marks, the real article link).
pub fn alert_articles(feed: &Feed) -> Vec<NewsArticle> {
    let mut out = Vec::new();
    for p in &feed.posts {
        let Some(url) = unwrap_google_link(&p.link) else { continue };
        let Some(domain) = url::Url::parse(&url).ok().and_then(|u| u.host_str().map(host_of)) else { continue };
        let title = strip_tags(&p.title);
        if title.is_empty() {
            continue;
        }
        out.push(NewsArticle { url, title, domain, seendate: String::new(), at: Some(p.published.clone()), ..Default::default() });
    }
    out
}

/// Signals for the companies an article list names: each article is offered only to the companies whose name its
/// headline contains, then newsSignals decides; `extra` goes into each signal's detail. In the order first named.
pub fn signals_for_companies(articles: &[NewsArticle], companies: &[NewsCompany], source: &str, now: f64, extra: &Value) -> Vec<(String, Vec<SignalDraft>)> {
    let mut by_word: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, c) in companies.iter().enumerate() {
        let key = filer_key(&c.name);
        if len16(&key) < 3 {
            continue;
        }
        by_word.entry(key.split(' ').next().unwrap_or("").to_string()).or_default().push(i);
    }
    let mut named: Vec<(usize, Vec<&NewsArticle>)> = Vec::new();
    for a in articles {
        let mut words: Vec<String> = Vec::new();
        for w in filer_key(&a.title).split(' ').filter(|w| !w.is_empty()) {
            if !words.iter().any(|x| x == w) {
                words.push(w.to_string());
            }
        }
        let mut hits: Vec<usize> = Vec::new();
        for w in &words {
            for i in by_word.get(w).cloned().unwrap_or_default() {
                if !hits.contains(&i) {
                    hits.push(i);
                }
            }
        }
        hits.retain(|i| headline_names(&a.title, &companies[*i].name));
        let keys: Vec<String> = hits.iter().map(|i| format!(" {} ", filer_key(&companies[*i].name))).collect();
        for (n, i) in hits.iter().enumerate() {
            if keys.iter().enumerate().any(|(j, k)| j != n && len16(k) > len16(&keys[n]) && k.contains(keys[n].as_str())) {
                continue;
            }
            match named.iter_mut().find(|(c, _)| c == i) {
                Some(e) => e.1.push(a),
                None => named.push((*i, vec![a])),
            }
        }
    }
    let mut out = Vec::new();
    for (i, list) in named {
        let c = &companies[i];
        let list: Vec<NewsArticle> = list.into_iter().cloned().collect();
        let found = news_signals(&list, c, source, now);
        if found.is_empty() {
            continue;
        }
        let found = found
            .into_iter()
            .map(|mut s| {
                if let (Some(d), Some(x)) = (s.detail.as_object_mut(), extra.as_object()) {
                    for (k, v) in x {
                        d.insert(k.clone(), v.clone());
                    }
                }
                s
            })
            .collect();
        // A second company with the same id isn't possible (ids are unique); the map keeps one entry per company.
        out.push((c.id.clone(), found));
    }
    out
}

/// monitor.ts `words`: trimmed strings (ids only when `ids`), each once, at most 100.
pub fn monitor_words(v: &Value, ids: bool, lower: bool) -> Vec<String> {
    let Some(a) = v.as_array() else { return vec![] };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in a {
        let Some(s) = x.as_str() else { continue };
        let t = trim(s);
        if t.is_empty() || len16(t) > 100 {
            continue;
        }
        if ids && !js_re!(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").is_match(t) {
            continue;
        }
        let key = t.to_lowercase();
        if !seen.insert(key.clone()) {
            continue;
        }
        out.push(if lower { key } else { t.to_string() });
        if out.len() >= 100 {
            break;
        }
    }
    out
}

// ---------------------------------------------------------------- the task (apps/worker/src/tasks/news-watch.ts)

pub const GDELT_PER_WORKSPACE: i64 = 20;
pub const GDELT_PER_RUN: i64 = 60;
pub const TOPICS_PER_WORKSPACE: usize = 5;
pub const NEWS_STALE: &str = "6 days";
pub const NEWS_TIME_BUDGET_MS: f64 = 30.0 * 60_000.0;
/// Companies an article is matched against, per workspace (no requests: names only).
pub const MATCH_COMPANIES: i64 = 20_000;

#[derive(Clone)]
pub struct NewsOpts {
    pub sleep: Sleep,
    pub now: Now,
    pub gap_ms: f64,
    pub time_budget_ms: f64,
}

impl Default for NewsOpts {
    fn default() -> Self {
        NewsOpts { sleep: real_sleep(), now: real_now(), gap_ms: GDELT_GAP_MS, time_budget_ms: NEWS_TIME_BUDGET_MS }
    }
}

pub fn news_watch(ctx: TaskCtx, payload: Value) -> TaskFuture {
    Box::pin(async move {
        let c = ctx.clone();
        track_source_run(&c, "news_watch", &payload.clone(), |run| run_news_watch(ctx, payload, run, NewsOpts::default())).await
    })
}

#[derive(Default, Clone, Copy)]
struct Usage {
    requests: u64,
    items: u64,
    kept: u64,
    failures: u64,
}

impl Usage {
    fn json(&self) -> Value {
        json!({ "requests": self.requests, "items": self.items, "kept": self.kept, "failures": self.failures })
    }
}

/// GDELT one request at a time at its pace, each URL asked once a run (an answer or a failure is remembered).
struct Gdelt {
    next: f64,
    cache: HashMap<String, Result<Vec<NewsArticle>, String>>,
}

impl Gdelt {
    async fn ask(&mut self, http: &dyn Http, url: &str, o: &NewsOpts) -> Result<Vec<NewsArticle>, String> {
        if let Some(r) = self.cache.get(url) {
            return r.clone();
        }
        let wait = (self.next - (o.now)()).max(0.0);
        if wait > 0.0 {
            (o.sleep)(wait as u64).await;
        }
        self.next = (o.now)() + o.gap_ms;
        let r = ask_gdelt(http, url, &o.sleep).await;
        self.cache.insert(url.to_string(), r.clone());
        r
    }
}

struct Workspaces<'a> {
    ctx: &'a TaskCtx,
    intents: HashMap<String, std::sync::Arc<IntentContext>>,
    companies: HashMap<String, std::sync::Arc<Vec<NewsCompany>>>,
}

impl Workspaces<'_> {
    async fn intent(&mut self, ws: &str) -> Result<std::sync::Arc<IntentContext>, TaskError> {
        if let Some(i) = self.intents.get(ws) {
            return Ok(i.clone());
        }
        let mut q = self.ctx.db.as_service().await?;
        let i = std::sync::Arc::new(load_intent_context(&q, ws).await?);
        q.commit().await?;
        self.intents.insert(ws.into(), i.clone());
        Ok(i)
    }

    async fn companies(&mut self, ws: &str) -> Result<std::sync::Arc<Vec<NewsCompany>>, TaskError> {
        if let Some(c) = self.companies.get(ws) {
            return Ok(c.clone());
        }
        let rows = self
            .ctx
            .db
            .service_rows("select id, name, domain, city, postcode, country, category from public.companies where workspace_id = $1 and char_length(name) >= 3 order by updated_at desc limit $2", &[json!(ws), json!(MATCH_COMPANIES)])
            .await?;
        let c = std::sync::Arc::new(rows.iter().map(|r| NewsCompany::from_row(r, "id")).collect::<Vec<_>>());
        self.companies.insert(ws.into(), c.clone());
        Ok(c)
    }

    /// Each company's signals, each company in a transaction of its own: the number added.
    async fn save(&mut self, ws: &str, by_company: Vec<(String, Vec<SignalDraft>)>) -> Result<u64, TaskError> {
        let intent = self.intent(ws).await?;
        let mut n = 0;
        for (company, drafts) in by_company {
            let mut q = self.ctx.db.as_service().await?;
            n += insert_signals(&q, ws, Some(&company), None, &drafts, &intent.off).await?.len() as u64;
            q.commit().await?;
        }
        Ok(n)
    }
}

fn first_error(e: impl std::fmt::Display) -> String {
    cut(&e.to_string(), 200)
}

pub(crate) async fn run_news_watch(ctx: TaskCtx, payload: Value, run: SourceRun, o: NewsOpts) -> TaskResult {
    let only = source_run_only(&payload);
    let want = |part: &str| only.as_ref().is_none_or(|o| o.iter().any(|x| x == part));
    let now = || (o.now)();
    let deadline = now() + o.time_budget_ms;
    let (gdelt_on, alerts_on) = {
        let mut q = ctx.db.as_service().await?;
        let r = (setting_on(&q, "source_gdelt").await?, setting_on(&q, "source_google_alerts").await?);
        q.commit().await?;
        r
    };
    let http = ctx.http.clone();
    let mut gdelt = Gdelt { next: 0.0, cache: HashMap::new() };
    let mut usage = Usage::default();
    let mut refused = false;
    let mut w = Workspaces { ctx: &ctx, intents: HashMap::new(), companies: HashMap::new() };

    // 1. GDELT for watched companies, when intent_watch's news goes through a paid search instead.
    if gdelt_on && want("gdelt") {
        let keys = {
            let mut q = ctx.db.as_service().await?;
            let k = super::search::load_search_keys(&q, &ctx.env).await?;
            q.commit().await?;
            k
        };
        let mut error: Option<String> = None;
        if keys.any() {
            run.report("Finding companies due a GDELT news check", None, Some(2.0)).await;
            let targets = ctx.db.service_rows("select * from public.intent_watch_targets('gdelt', $1, $2, $3::interval)", &[json!(GDELT_PER_WORKSPACE), json!(GDELT_PER_RUN), json!(NEWS_STALE)]).await?;
            let n = targets.len();
            for (i, t) in targets.iter().enumerate() {
                if refused || ctx.stopping() || now() > deadline {
                    break;
                }
                let name = t["name"].as_str().unwrap_or("").to_string();
                let ws = text_of(&t["workspace_id"]).unwrap_or_default();
                let company = NewsCompany::from_row(t, "company_id");
                run.report("Checking GDELT news", Some(&format!("{name}, {} of {n}; GDELT allows one request every 5 seconds", i + 1)), Some(2.0 + (i as f64 / n.max(1) as f64) * 48.0)).await;
                usage.requests += 1;
                let attempt: Result<(), String> = async {
                    let articles = gdelt.ask(&*http, &gdelt_url(&name, Some("1month"), None), &o).await?;
                    usage.items += articles.len() as u64;
                    let signals = news_signals(&articles, &company, "gdelt", now());
                    let intent = w.intent(&ws).await.map_err(|e| e.0)?;
                    let mut q = ctx.db.as_service().await.map_err(|e| e.message)?;
                    usage.kept += insert_signals(&q, &ws, Some(&company.id), None, &signals, &intent.off).await.map_err(|e| e.message)?.len() as u64;
                    mark_checked(&q, &ws, &company.id, "gdelt", &json!({ "at": iso(now()) }), None).await.map_err(|e| e.message)?;
                    q.commit().await.map_err(|e| e.message)?;
                    Ok(())
                }
                .await;
                if let Err(e) = attempt {
                    usage.failures += 1;
                    let msg = first_error(e);
                    error = Some(msg.clone());
                    let mut q = ctx.db.as_service().await?;
                    mark_checked(&q, &ws, &company.id, "gdelt", &t["state"], Some(&msg)).await?;
                    q.commit().await?;
                    if js_re!(r"slow down", i).is_match(&msg) {
                        refused = true;
                    }
                }
            }
        }

        // 2. GDELT for each workspace's monitored topics.
        let rules = ctx.db.service_rows("select workspace_id, monitor from public.intent_settings where monitor ? 'topics' and jsonb_array_length(coalesce(monitor -> 'topics', '[]')) > 0", &[]).await?;
        for (wi, r) in rules.iter().enumerate() {
            if refused || ctx.stopping() || now() > deadline {
                break;
            }
            let ws = text_of(&r["workspace_id"]).unwrap_or_default();
            let mut ids = monitor_words(&r["monitor"]["topics"], true, false);
            ids.truncate(TOPICS_PER_WORKSPACE);
            if ids.is_empty() {
                continue;
            }
            let topics = ctx.db.service_rows("select id, name from public.intent_topics where id = any($1::uuid[]) and archived_at is null and (workspace_id is null or workspace_id = $2)", &[json!(ids), json!(ws)]).await?;
            let companies = w.companies(&ws).await?;
            for topic in &topics {
                if refused || ctx.stopping() || now() > deadline {
                    break;
                }
                let tname = topic["name"].as_str().unwrap_or("").to_string();
                run.report("Reading GDELT news for monitored topics", Some(&format!("{tname}; one request every 5 seconds")), Some(50.0 + (wi as f64 / rules.len().max(1) as f64) * 25.0)).await;
                usage.requests += 1;
                let attempt: Result<(), String> = async {
                    let articles = gdelt.ask(&*http, &gdelt_query_url(&tname, None, None), &o).await?;
                    usage.items += articles.len() as u64;
                    let extra = json!({ "topic": tname, "topic_id": text_of(&topic["id"]) });
                    let found = signals_for_companies(&articles, &companies, "gdelt", now(), &extra);
                    usage.kept += w.save(&ws, found).await.map_err(|e| e.0)?;
                    Ok(())
                }
                .await;
                if let Err(e) = attempt {
                    usage.failures += 1;
                    let msg = first_error(e);
                    error = Some(msg.clone());
                    if js_re!(r"slow down", i).is_match(&msg) {
                        refused = true;
                    }
                }
            }
        }
        let mut q = ctx.db.as_service().await?;
        record_source_run(&q, "gdelt", !refused, if refused { error.as_deref() } else { None }, None, &usage.json()).await?;
        q.commit().await?;
    }

    // 3. The team's Google Alerts feeds.
    if alerts_on && want("google_alerts") {
        let feeds = ctx.db.service_rows("select workspace_id, alert_feeds from public.intent_settings where cardinality(alert_feeds) > 0", &[]).await?;
        let mut a = Usage::default();
        let mut last_error: Option<String> = None;
        let total: usize = feeds.iter().map(|f| f["alert_feeds"].as_array().map_or(0, Vec::len)).sum();
        let mut done = 0;
        for f in &feeds {
            if ctx.stopping() || now() > deadline {
                break;
            }
            let ws = text_of(&f["workspace_id"]).unwrap_or_default();
            let companies = w.companies(&ws).await?;
            for url in clean_alert_feeds(&strings(&f["alert_feeds"])).0 {
                done += 1;
                run.report("Reading your Google Alerts feeds", Some(&format!("Feed {done} of {total}; each is read at most every six hours")), Some(75.0 + (done as f64 / total.max(1) as f64) * 25.0)).await;
                a.requests += 1;
                let attempt: Result<(), String> = async {
                    let feed = read_feed(&ctx.db, &*http, &url, 15_000).await?.ok_or_else(|| "The feed couldn't be read (check the link in Google Alerts).".to_string())?;
                    let articles = alert_articles(&feed);
                    a.items += articles.len() as u64;
                    let found = signals_for_companies(&articles, &companies, "google_alerts", now(), &json!({ "alert_feed": feed.title }));
                    a.kept += w.save(&ws, found).await.map_err(|e| e.0)?;
                    Ok(())
                }
                .await;
                if let Err(e) = attempt {
                    a.failures += 1;
                    last_error = Some(first_error(e));
                }
            }
        }
        let mut q = ctx.db.as_service().await?;
        record_source_run(&q, "google_alerts", a.failures == 0, last_error.as_deref(), None, &a.json()).await?;
        q.commit().await?;
    }
    ctx.log.info("news watch done", Some(usage.json()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::http::fake::FakeHttp;
    use super::super::super::http::HttpResponse;
    use super::super::super::testkit::{workspace, Kit};
    use super::super::sources::no_sleep;
    use super::*;

    fn answer(body: String) -> HttpResponse {
        HttpResponse { status: 200, headers: vec![], body: body.into_bytes() }
    }

    #[test]
    fn reads_gdelt_topics_and_alert_feeds_once() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "news").await;
            let acme = kit.owner("insert into public.companies (workspace_id, name, domain, city, intent_score) values ($1::uuid, 'Acme Robotics Inc', 'acmerobotics.com', 'Austin', 40) returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner("insert into public.intent_settings (workspace_id, alert_feeds) values ($1::uuid, '{https://www.google.com/alerts/feeds/12345/67890}')", &[json!(ws)]).await;
            // A second workspace monitors a topic (its monitoring rules then watch only that topic's companies).
            let (ws2, _) = workspace(&kit, "news-topics").await;
            let equinor = kit.owner("insert into public.companies (workspace_id, name, city) values ($1::uuid, 'Equinor Energy', 'Stavanger') returning id::text", &[json!(ws2)]).await[0]["id"].as_str().unwrap().to_string();
            let topic = kit.owner("insert into public.intent_topics (workspace_id, kind, slug, name) values ($1::uuid, 'industry', 'energy', 'Energy') returning id::text", &[json!(ws2)]).await[0]["id"].as_str().unwrap().to_string();
            kit.owner("insert into public.intent_settings (workspace_id, monitor) values ($1::uuid, jsonb_build_object('topics', jsonb_build_array($2::text, 'not-an-id')))", &[json!(ws2), json!(topic)]).await;
            let day = (chrono::Utc::now() - chrono::Duration::days(1)).format("%Y%m%dT%H%M%SZ").to_string();
            let iso_day = (chrono::Utc::now() - chrono::Duration::days(1)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
            let company_news = json!({ "articles": [{ "url": "https://news.example.com/acme", "title": "Acme Robotics opens new Austin office", "seendate": day, "domain": "news.example.com" }] }).to_string();
            let topic_news = json!({ "articles": [{ "url": "https://energy.example.com/eq", "title": "Equinor Energy expands in Stavanger", "seendate": day, "domain": "energy.example.com" }] }).to_string();
            let feed = format!(
                r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>Google Alert - Acme</title><entry><title type="html">&lt;b&gt;Acme Robotics&lt;/b&gt; raises $10M in Austin</title><link href="https://www.google.com/url?rct=j&amp;url=https://biz.example.com/raise&amp;ct=ga"/><published>{iso_day}</published></entry></feed>"#
            );
            let http = FakeHttp::new(move |r| {
                Ok(if r.url.starts_with(GDELT_DOC_API) && r.url.contains("Acme") {
                    answer(company_news.clone())
                } else if r.url.starts_with(GDELT_DOC_API) {
                    answer(topic_news.clone())
                } else if r.url.starts_with("https://www.google.com/alerts/feeds/") {
                    answer(feed.clone())
                } else {
                    HttpResponse { status: 404, headers: vec![], body: vec![] }
                })
            });
            http.resolve("www.google.com", &["142.250.1.1"]);
            let (ctx, log) = kit.ctx("news_watch", http.clone(), &[("SERPER_API_KEY", "test-key")]);
            let o = NewsOpts { sleep: no_sleep(), ..Default::default() };
            let run = |p: Value| {
                let (ctx, o) = (ctx.clone(), o.clone());
                async move { track_source_run(&ctx.clone(), "news_watch", &p.clone(), |r| run_news_watch(ctx, p, r, o)).await }
            };
            run(json!({})).await.unwrap();

            let sent = http.requests();
            assert_eq!(sent.len(), 3, "{:?}", sent.iter().map(|r| &r.url).collect::<Vec<_>>());
            assert_eq!(sent[0].url, gdelt_url("Acme Robotics Inc", Some("1month"), None));
            assert!(sent[0].pinned.is_none() && sent[0].headers.contains(&("accept".into(), "application/json".into())));
            assert_eq!(sent[1].url, gdelt_query_url("Energy", None, None));
            assert_eq!(sent[2].pinned, Some("142.250.1.1".parse().unwrap()), "the pasted feed is pinned to the address checked");
            let signals = kit.owner("select kind, source, company_id::text, detail ->> 'topic' as topic, detail ->> 'alert_feed' as feed from public.company_signals order by source, kind", &[]).await;
            assert_eq!(
                signals,
                vec![
                    json!({ "kind": "expansion", "source": "gdelt", "company_id": acme, "topic": null, "feed": null }),
                    json!({ "kind": "expansion", "source": "gdelt", "company_id": equinor, "topic": "Energy", "feed": null }),
                    json!({ "kind": "funding", "source": "google_alerts", "company_id": acme, "topic": null, "feed": "Google Alert - Acme" }),
                ]
            );
            let checks = kit.owner("select detector, error from public.company_intent_checks", &[]).await;
            assert_eq!(checks, vec![json!({ "detector": "gdelt", "error": null })]);
            let status = kit.owner("select source, last_error, usage, requests_today from public.intel_source_status order by source", &[]).await;
            assert_eq!(status[0], json!({ "source": "gdelt", "last_error": null, "usage": { "requests": 2, "items": 2, "kept": 2, "failures": 0 }, "requests_today": 2 }));
            assert_eq!(status[1], json!({ "source": "google_alerts", "last_error": null, "usage": { "requests": 1, "items": 1, "kept": 1, "failures": 0 }, "requests_today": 1 }));
            assert_eq!(kit.owner("select status, percent from public.intel_source_runs", &[]).await, vec![json!({ "status": "done", "percent": 100 })]);
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info news_watch: news watch done {"failures":0,"items":2,"kept":2,"requests":2}"#);

            // Again: the company isn't due, the feed comes from the cache, and nothing is recorded twice.
            run(json!({ "only": ["gdelt"] })).await.unwrap();
            assert_eq!(http.requests().len(), 4, "only the topic is asked again");
            assert_eq!(kit.owner("select count(*)::int as n from public.company_signals", &[]).await[0]["n"], 3);
            run(json!({ "only": ["google_alerts"] })).await.unwrap();
            assert_eq!(http.requests().len(), 4, "the feed is read from the cache");
            assert!(kit.owner("select 1 from public.worker_cache where key = 'feed:v1:https://www.google.com/alerts/feeds/12345/67890'", &[]).await.len() == 1);
        });
    }

    #[test]
    fn gdelt_refusing_twice_stops_the_run() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "news2").await;
            for n in ["Alpha Widgets Ltd", "Beta Widgets Ltd"] {
                kit.owner("insert into public.companies (workspace_id, name, intent_score) values ($1::uuid, $2, 40)", &[json!(ws), json!(n)]).await;
            }
            let http = FakeHttp::status(429);
            let (ctx, _) = kit.ctx("news_watch", http.clone(), &[("SERPER_API_KEY", "k")]);
            let o = NewsOpts { sleep: no_sleep(), ..Default::default() };
            track_source_run(&ctx.clone(), "news_watch", &json!({ "only": ["gdelt"] }), |r| run_news_watch(ctx, json!({ "only": ["gdelt"] }), r, o)).await.unwrap();
            assert_eq!(http.requests().len(), 2, "asked once more after the first refusal, then stopped");
            let checks = kit.owner("select error from public.company_intent_checks", &[]).await;
            assert_eq!(checks, vec![json!({ "error": "GDELT asked us to slow down." })]);
            let s = kit.owner("select last_error, last_ok_at is null as never_ok, usage from public.intel_source_status where source = 'gdelt'", &[]).await;
            assert_eq!(s, vec![json!({ "last_error": "GDELT asked us to slow down.", "never_ok": true, "usage": { "requests": 1, "items": 0, "kept": 0, "failures": 1 } })]);
        });
    }
}
