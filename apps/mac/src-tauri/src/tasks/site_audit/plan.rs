//! @climbos/plan `buildPlan` and `validatePlan` (packages/plan/src/{build,validate,groups,constants}.ts): a site audit,
//! the business profile and PageSpeed turned into a ranked growth plan, and the plan's evidence check. Pure and
//! deterministic; inputs and outputs are the TypeScript's JSON shapes.

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::super::ads::rules::{jnum, js_round};
use super::super::js;

// ---------------------------------------------------------------- constants.ts

fn impact_range(name: &str) -> (f64, f64) {
    match name {
        "brokenPages" => (2.0, 8.0),
        "titles" => (3.0, 10.0),
        "indexing" => (1.0, 10.0),
        "headings" => (0.5, 2.0),
        "altText" => (0.5, 2.0),
        "internalLinks" => (1.0, 4.0),
        "content" => (2.0, 8.0),
        "redirects" => (0.5, 2.0),
        "speed" => (1.0, 4.0),
        "layoutShift" => (0.5, 2.0),
        "businessProfile" => (3.0, 10.0),
        "productPages" => (1.0, 5.0),
        _ => (0.5, 2.0),
    }
}

const MIN_COVERAGE: f64 = 0.1;
const EFFORT_LOW_PAGES: f64 = 5.0;
const EFFORT_MEDIUM_PAGES: f64 = 20.0;
const LCP_MS: f64 = 2500.0;
const CLS: f64 = 0.1;
const INP_MS: f64 = 200.0;
const PERFORMANCE: f64 = 50.0;
const MODULE_ORDER: [&str; 5] = ["cro", "leads", "local", "seo", "content"];

fn coverage_factor(affected: f64, site: f64) -> f64 {
    let share = affected / site.max(1.0);
    share.clamp(MIN_COVERAGE, 1.0)
}

fn round1(n: f64) -> f64 {
    js_round(n * 10.0) / 10.0
}

fn round2(n: f64) -> f64 {
    js_round(n * 100.0) / 100.0
}

fn score_of(low: f64, high: f64, confidence: &str, effort: &str) -> f64 {
    let c = match confidence {
        "high" => 1.0,
        "medium" => 0.7,
        _ => 0.4,
    };
    let e = match effort {
        "low" => 1.0,
        "medium" => 2.0,
        _ => 4.0,
    };
    round2(((low + high) / 2.0 * c) / e)
}

/// `${n}` for a JavaScript number.
pub fn jstr(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.fract() == 0.0 && n.abs() < 1e21 {
        return format!("{}", n as i128);
    }
    format!("{n}")
}

// ---------------------------------------------------------------- groups.ts

#[derive(Clone, Copy, PartialEq)]
enum EffortKind {
    Quick,
    PerPage,
    Technical,
}

struct Group {
    key: &'static str,
    module: &'static str,
    codes: &'static [&'static str],
    title: &'static str,
    why: fn(&str, bool) -> String,
    steps: &'static [&'static str],
    impact: &'static str,
    metric: &'static str,
    confidence: &'static str,
    effort: EffortKind,
    credits: f64,
}

fn pick(pl: bool, many: &'static str, one: &'static str) -> &'static str {
    if pl {
        many
    } else {
        one
    }
}

const GROUPS: &[Group] = &[
    Group {
        key: "seo-broken-pages",
        module: "seo",
        codes: &["broken-page", "server-error", "redirect-loop", "broken-internal-link"],
        title: "Fix pages that don't load",
        why: |p, pl| format!("{p} {} to load or {} to a page that doesn't. Visitors who reach a dead end leave, and Google stops showing those pages.", pick(pl, "fail", "fails"), pick(pl, "link", "links")),
        steps: &[
            "Open each page in the list and check that it loads.",
            "Bring back any page that was removed by mistake, or point its old address to the closest live page.",
            "Update or remove links that lead to missing pages.",
        ],
        impact: "brokenPages",
        metric: "visits from search",
        confidence: "high",
        effort: EffortKind::Technical,
        credits: 0.0,
    },
    Group {
        key: "seo-titles-descriptions",
        module: "seo",
        codes: &["missing-title", "title-too-long", "title-too-short", "duplicate-title", "missing-meta-description", "meta-description-too-long", "meta-description-too-short", "duplicate-meta-description"],
        title: "Fix page titles and descriptions",
        why: |p, pl| format!("{p} {} that are missing, the wrong length or repeated. They are what people read in Google before they click, so clear ones bring more visits.", pick(pl, "have titles or descriptions", "has a title or description")),
        steps: &[
            "Give each page its own title of about 50 to 60 characters that says what the page offers.",
            "Write a description of about 120 to 155 characters that tells people why to click.",
            "Put your main service or product and your town near the start where it fits.",
        ],
        impact: "titles",
        metric: "clicks from search",
        confidence: "medium",
        effort: EffortKind::PerPage,
        credits: 1.0,
    },
    Group {
        key: "seo-indexing",
        module: "seo",
        codes: &["noindex", "canonical-conflict"],
        title: "Check pages hidden from Google",
        why: |p, pl| {
            format!(
                "{p} {} Google not to show {}, or {} Google to a different page. If that isn't on purpose, {} can't bring you any search visits.",
                pick(pl, "tell", "tells"),
                pick(pl, "them", "it"),
                pick(pl, "point", "points"),
                pick(pl, "they", "it")
            )
        },
        steps: &[
            "Look at each page in the list and decide if it should appear in Google.",
            "Remove the \"noindex\" setting in your website builder from pages that should show up.",
            "Make sure each page's main address (canonical) points to itself unless it really is a copy.",
        ],
        impact: "indexing",
        metric: "visits from search",
        confidence: "low",
        effort: EffortKind::Quick,
        credits: 0.0,
    },
    Group {
        key: "content-thin-duplicate",
        module: "content",
        codes: &["thin-content", "duplicate-content"],
        title: "Add useful, original text to thin pages",
        why: |p, pl| format!("{p} {} very little text or the same text as another page. Pages like this rarely show up in Google, and visitors don't get enough to decide.", pick(pl, "have", "has")),
        steps: &[
            "Add the details customers ask about: what it is, who it's for, price or how to get a quote, and what happens next.",
            "Rewrite copied text so each page says something of its own.",
            "Merge pages that cover the same thing into one stronger page.",
        ],
        impact: "content",
        metric: "visits from search",
        confidence: "medium",
        effort: EffortKind::PerPage,
        credits: 3.0,
    },
    Group {
        key: "seo-internal-links",
        module: "seo",
        codes: &["orphan-page", "no-outgoing-links"],
        title: "Link your pages to each other",
        why: |p, pl| format!("{p} {} no links to or from the rest of your site. Google and visitors find pages by following links, so these are easy to miss.", pick(pl, "have", "has")),
        steps: &["Add a link to each listed page from a related page or your menu.", "On each listed page, link to one or two related pages and to your contact page."],
        impact: "internalLinks",
        metric: "visits from search",
        confidence: "medium",
        effort: EffortKind::PerPage,
        credits: 0.0,
    },
    Group {
        key: "seo-headings",
        module: "seo",
        codes: &["missing-h1", "multiple-h1", "heading-order-skip"],
        title: "Give each page one clear main heading",
        why: |p, pl| format!("{p} {} a missing, repeated or out-of-order heading. A clear main heading helps visitors and Google see what the page is about.", pick(pl, "have", "has")),
        steps: &["Give each page one main heading that says what the page is about.", "Use smaller headings in order underneath it to break up the text."],
        impact: "headings",
        metric: "visits from search",
        confidence: "low",
        effort: EffortKind::PerPage,
        credits: 0.0,
    },
    Group {
        key: "seo-image-alt",
        module: "seo",
        codes: &["images-missing-alt"],
        title: "Describe your images",
        why: |p, pl| format!("{p} {} images with no description. Descriptions help people using screen readers and help your images show up in Google Images.", pick(pl, "have", "has")),
        steps: &["Add a short description to each image that says what it shows.", "Skip descriptions for purely decorative images."],
        impact: "altText",
        metric: "visits from search",
        confidence: "low",
        effort: EffortKind::PerPage,
        credits: 1.0,
    },
    Group {
        key: "seo-redirects",
        module: "seo",
        codes: &["redirect-chain"],
        title: "Shorten redirect chains",
        why: |p, pl| format!("{p} {} visitors through more than one redirect before the page opens. Each hop adds waiting time.", pick(pl, "send", "sends")),
        steps: &["Point each old address straight to the final page in one step.", "Update links on your site to use the final address."],
        impact: "redirects",
        metric: "visits from search",
        confidence: "medium",
        effort: EffortKind::Technical,
        credits: 0.0,
    },
];

const SPEED_CODES: &[&str] = &["slow-response"];
const PRODUCT_PAGE_CODES: &[&str] = &["thin-content", "duplicate-content", "images-missing-alt", "missing-meta-description", "duplicate-meta-description", "missing-h1"];

// ---------------------------------------------------------------- helpers

#[derive(Clone, Debug)]
struct Issue {
    code: String,
    severity: String,
    title: String,
    description: String,
    how_to_fix: String,
    pages: Vec<String>,
    count: f64,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn strs(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

/// `Array#sort()` on strings: by UTF-16 code units.
fn utf16_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn unique_sorted(pages: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out: Vec<String> = pages.into_iter().filter(|p| seen.insert(p.clone())).collect();
    out.sort_by(|a, b| utf16_cmp(a, b));
    out
}

fn worse(a: &str, b: &str) -> String {
    let rank = |s: &str| match s {
        "critical" => 0,
        "warning" => 1,
        _ => 2,
    };
    if rank(a) <= rank(b) { a } else { b }.to_string()
}

/// build.ts `mergeIssues`, in first-seen order.
fn merge_issues(list: &[Value]) -> Vec<Issue> {
    let mut out: Vec<Issue> = Vec::new();
    for v in list {
        let issue = Issue {
            code: s(v, "code"),
            severity: s(v, "severity"),
            title: s(v, "title"),
            description: s(v, "description"),
            how_to_fix: s(v, "howToFix"),
            pages: strs(v.get("pages")),
            count: v.get("count").and_then(Value::as_f64).unwrap_or(f64::NAN),
        };
        if issue.count <= 0.0 && issue.pages.is_empty() {
            continue;
        }
        match out.iter_mut().find(|i| i.code == issue.code) {
            None => out.push(Issue { pages: unique_sorted(issue.pages.clone()), ..issue }),
            Some(prev) => {
                prev.severity = worse(&prev.severity, &issue.severity);
                prev.pages = unique_sorted(prev.pages.iter().cloned().chain(issue.pages));
                prev.count += issue.count;
            }
        }
    }
    out
}

fn plural(n: f64, one: &str, many: &str) -> String {
    if n == 1.0 {
        format!("1 {one}")
    } else {
        format!("{} {many}", jstr(n))
    }
}

fn pages_phrase(n: f64, site: f64) -> (String, bool) {
    if site > 1.0 && n <= site {
        return (format!("{} of the {} pages we checked", jstr(n), jstr(site)), n != 1.0);
    }
    (plural(n, "page", "pages"), n != 1.0)
}

fn issue_evidence(i: &Issue) -> Value {
    let n = if i.pages.is_empty() { i.count } else { i.pages.len() as f64 };
    let where_ = if i.pages.is_empty() { plural(n, "place", "places") } else { plural(n, "page", "pages") };
    let mut e = json!({ "kind": "issue", "ref": i.code, "detail": format!("{} on {where_}", i.title), "figures": [jnum(n)] });
    if !i.pages.is_empty() {
        e["pages"] = json!(i.pages);
    }
    e
}

fn effort_for(kind: EffortKind, pages: f64) -> &'static str {
    match kind {
        EffortKind::Quick => "low",
        EffortKind::Technical => {
            if pages > EFFORT_MEDIUM_PAGES {
                "high"
            } else {
                "medium"
            }
        }
        EffortKind::PerPage => {
            if pages <= EFFORT_LOW_PAGES {
                "low"
            } else if pages <= EFFORT_MEDIUM_PAGES {
                "medium"
            } else {
                "high"
            }
        }
    }
}

fn scaled_impact(range: &str, metric: &str, factor: f64) -> Value {
    let (low, high) = impact_range(range);
    json!({ "metric": metric, "low": jnum(round1(low * factor)), "high": jnum(round1(high * factor)), "unit": "%" })
}

struct Draft {
    key: String,
    module: &'static str,
    title: String,
    why: String,
    steps: Vec<String>,
    evidence: Vec<Value>,
    effort: &'static str,
    impact: Value,
    confidence: &'static str,
    cost: f64,
}

struct Item {
    score: f64,
    module: &'static str,
    key: String,
    json: Value,
}

fn finish(d: Draft) -> Item {
    let low = d.impact["low"].as_f64().unwrap_or(0.0);
    let high = d.impact["high"].as_f64().unwrap_or(0.0);
    let score = score_of(low, high, d.confidence, d.effort);
    let json = json!({
        "key": d.key, "module": d.module, "title": d.title, "why": d.why, "steps": d.steps, "evidence": d.evidence,
        "effort": d.effort, "impact": d.impact, "confidence": d.confidence, "costCredits": jnum(d.cost),
        "score": jnum(score), "needsApproval": d.cost > 0.0,
    });
    Item { score, module: d.module, key: d.key, json }
}

fn by_rank(a: &Item, b: &Item) -> Ordering {
    if b.score != a.score {
        return b.score.partial_cmp(&a.score).unwrap_or(Ordering::Equal);
    }
    let m = |x: &str| MODULE_ORDER.iter().position(|y| *y == x).map(|p| p as i64).unwrap_or(-1);
    m(a.module).cmp(&m(b.module)).then_with(|| utf16_cmp(&a.key, &b.key))
}

fn seconds(ms: f64) -> String {
    format!("{} seconds", jstr(round1(ms / 1000.0)))
}

fn device_word(strategy: &str) -> &'static str {
    if strategy == "mobile" {
        "phones"
    } else {
        "computers"
    }
}

fn num(ps: Option<&Value>, k: &str) -> Option<f64> {
    ps.and_then(|p| p.get(k)).and_then(Value::as_f64)
}

fn capitalise(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

// ---------------------------------------------------------------- speed items

fn speed_item(issues: &[Issue], ps: Option<&Value>, site: f64) -> Option<Draft> {
    let mut evidence = Vec::new();
    let mut reasons: Vec<String> = Vec::new();
    let device = ps.map(|p| device_word(p.get("strategy").and_then(Value::as_str).unwrap_or(""))).unwrap_or("");
    if let Some(lcp) = num(ps, "lcpMs").filter(|v| *v > LCP_MS) {
        evidence.push(json!({ "kind": "pagespeed", "ref": "lcpMs", "detail": format!("Main content appears after {} on {device} (good is under {})", seconds(lcp), seconds(LCP_MS)), "figures": [jnum(round1(lcp / 1000.0)), jnum(round1(LCP_MS / 1000.0))] }));
        reasons.push(format!("Your main content takes {} to appear on {device}; under {} is good.", seconds(lcp), seconds(LCP_MS)));
    }
    if let Some(perf) = num(ps, "performance").filter(|v| *v < PERFORMANCE) {
        evidence.push(json!({ "kind": "pagespeed", "ref": "performance", "detail": format!("Google speed score {} out of 100 on {device}", jstr(perf)), "figures": [jnum(perf), 100] }));
        reasons.push(format!("Google scores your speed on {device} at {} out of 100.", jstr(perf)));
    }
    if let Some(inp) = num(ps, "inpMs").filter(|v| *v > INP_MS) {
        evidence.push(json!({ "kind": "pagespeed", "ref": "inpMs", "detail": format!("Pages take {} ms to react to a tap or click (good is under {} ms)", jstr(inp), jstr(INP_MS)), "figures": [jnum(inp), jnum(INP_MS)] }));
        reasons.push(format!("Pages take {} ms to react when someone taps or clicks.", jstr(inp)));
    }
    let from_ps = !evidence.is_empty();
    let mut n = 0.0;
    if let Some(slow) = issues.iter().find(|i| i.code == "slow-response") {
        evidence.push(issue_evidence(slow));
        n = if slow.pages.is_empty() { 1.0 } else { slow.pages.len() as f64 };
        reasons.push(format!("{} took a long time to start loading.", capitalise(&pages_phrase(n, site).0)));
    }
    if evidence.is_empty() {
        return None;
    }
    let factor = if from_ps { 1.0 } else { coverage_factor(n, site) };
    Some(Draft {
        key: "cro-page-speed".into(),
        module: "cro",
        title: "Make your pages load faster".into(),
        why: format!("{} Slow pages lose visitors before they see what you offer.", reasons.join(" ")),
        steps: vec![
            "Shrink large images and use modern formats such as WebP.".into(),
            "Remove apps, plugins and scripts you no longer use.".into(),
            "Ask your web host or developer to turn on caching and a content delivery network.".into(),
        ],
        evidence,
        effort: "medium",
        impact: scaled_impact("speed", "sales or enquiries", factor),
        confidence: "medium",
        cost: 0.0,
    })
}

fn layout_shift_item(ps: Option<&Value>) -> Option<Draft> {
    let cls = num(ps, "cls").filter(|c| *c > CLS)?;
    let device = device_word(ps?.get("strategy").and_then(Value::as_str).unwrap_or(""));
    Some(Draft {
        key: "cro-layout-shift".into(),
        module: "cro",
        title: "Stop your pages jumping while they load".into(),
        why: format!("Things on your pages move around as they load on {device} (a shift score of {}; under {} is good). People tap the wrong thing and lose trust.", jstr(cls), jstr(CLS)),
        steps: vec![
            "Set a fixed width and height for images, videos and ads.".into(),
            "Don't push content down with banners that appear after the page loads.".into(),
            "Check the page again with Google PageSpeed Insights after each change.".into(),
        ],
        evidence: vec![json!({ "kind": "pagespeed", "ref": "cls", "detail": format!("Layout shift score {} on {device} (good is under {})", jstr(cls), jstr(CLS)), "figures": [jnum(cls), jnum(CLS)] })],
        effort: "medium",
        impact: scaled_impact("layoutShift", "sales or enquiries", 1.0),
        confidence: "medium",
        cost: 0.0,
    })
}

// ---------------------------------------------------------------- unknown issues

fn slug(code: &str) -> String {
    static NON: OnceLock<Regex> = OnceLock::new();
    let lower = code.to_lowercase();
    let out = NON.get_or_init(|| Regex::new("[^a-z0-9]+").unwrap()).replace_all(&lower, "-");
    let out = out.trim_matches('-');
    if out.is_empty() {
        "unknown".into()
    } else {
        out.into()
    }
}

fn unknown_issue_item(i: &Issue, site: f64) -> Draft {
    let n = if i.pages.is_empty() { 1.0 } else { i.pages.len() as f64 };
    let (phrase, _) = pages_phrase(n, site);
    let description = i.description.trim();
    let title = i.title.trim();
    let fix = i.how_to_fix.trim();
    Draft {
        key: format!("issue-{}", slug(&i.code)),
        module: "seo",
        title: if title.is_empty() { format!("Fix \"{}\"", i.code) } else { title.to_string() },
        why: format!("We found this on {phrase}.{}", if description.is_empty() { String::new() } else { format!(" {description}") }),
        steps: vec![if fix.is_empty() { "Open the pages listed and fix the problem described.".to_string() } else { fix.to_string() }],
        evidence: vec![issue_evidence(i)],
        effort: effort_for(EffortKind::PerPage, n),
        impact: scaled_impact("unknown", "visits from search", coverage_factor(n, site)),
        confidence: if i.severity == "critical" { "medium" } else { "low" },
        cost: 0.0,
    }
}

// ---------------------------------------------------------------- business-model items

fn list_of(items: &[String]) -> String {
    if items.len() <= 1 {
        return items.join("");
    }
    format!("{} and {}", items[..items.len() - 1].join(", "), items[items.len() - 1])
}

fn business_profile_item(profile: &Value) -> Option<Draft> {
    if profile.get("businessModel").and_then(Value::as_str) != Some("local_services") {
        return None;
    }
    let mut evidence = vec![json!({ "kind": "profile", "ref": "businessModel", "detail": "You told us you run a local service business", "figures": [] })];
    let places: Vec<String> = strs(profile.get("locations")).iter().map(|l| super::super::livoform::insights::js_trim(l).to_string()).filter(|l| !l.is_empty()).collect();
    if !places.is_empty() {
        evidence.push(json!({ "kind": "profile", "ref": "locations", "detail": format!("You serve {}", list_of(&places)), "figures": [] }));
    }
    let where_ = if places.is_empty() { String::new() } else { format!(" in {}", list_of(&places)) };
    Some(Draft {
        key: "local-google-business-profile".into(),
        module: "local",
        title: "Complete your Google Business Profile".into(),
        why: format!("Many people looking for a local service{where_} start on Google Maps and in local search results. A complete profile with hours, photos and services gets more calls and visits."),
        steps: vec![
            "Claim or sign in to your profile at business.google.com.".into(),
            "Fill in your category, services, opening hours, service area and phone number.".into(),
            "Add recent photos of your work, your team and your premises.".into(),
            "Ask a few happy customers to leave a review.".into(),
        ],
        evidence,
        effort: "low",
        impact: scaled_impact("businessProfile", "calls and enquiries", 1.0),
        confidence: "medium",
        cost: 0.0,
    })
}

fn path_of(u: &str) -> String {
    url::Url::parse(u).map(|x| x.path().to_string()).unwrap_or_else(|_| u.to_string())
}

fn host_of(u: &str) -> String {
    match url::Url::parse(u) {
        Ok(x) => {
            let h = x.host_str().unwrap_or("");
            h.strip_prefix("www.").unwrap_or(h).to_string()
        }
        Err(_) => u.to_string(),
    }
}

/// The audit's product page URLs (2xx/3xx pages on a product-like path), in page order.
fn product_pages(audit: &Value) -> Vec<String> {
    static PRODUCT: OnceLock<Regex> = OnceLock::new();
    let re = PRODUCT.get_or_init(|| Regex::new(r"(?i)/(products?|shop|store|item|p)/[^/]+").unwrap());
    let mut out: Vec<String> = Vec::new();
    for p in audit.get("pages").and_then(Value::as_array).into_iter().flatten() {
        let status = p.get("status").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let u = s(p, "url");
        if (200.0..400.0).contains(&status) && re.is_match(&path_of(&u)) && !out.contains(&u) {
            out.push(u);
        }
    }
    out
}

fn product_pages_item(profile: &Value, audit: &Value, issues: &[Issue]) -> Option<Draft> {
    if profile.get("businessModel").and_then(Value::as_str) != Some("ecommerce") {
        return None;
    }
    let urls: HashSet<String> = product_pages(audit).into_iter().collect();
    if urls.is_empty() {
        return None;
    }
    let mut evidence = Vec::new();
    let mut affected: HashSet<String> = HashSet::new();
    for code in PRODUCT_PAGE_CODES {
        let Some(issue) = issues.iter().find(|i| i.code == *code) else { continue };
        let pages: Vec<String> = issue.pages.iter().filter(|p| urls.contains(*p)).cloned().collect();
        if pages.is_empty() {
            continue;
        }
        affected.extend(pages.iter().cloned());
        evidence.push(json!({ "kind": "issue", "ref": issue.code, "detail": format!("{} on {}", issue.title, plural(pages.len() as f64, "product page", "product pages")), "figures": [pages.len()], "pages": pages }));
    }
    if evidence.is_empty() {
        return None;
    }
    let n = affected.len() as f64;
    let total = urls.len() as f64;
    let phrase = if n <= total && total > 1.0 { format!("{} of your {} product pages", jstr(n), jstr(total)) } else { plural(n, "product page", "product pages") };
    Some(Draft {
        key: "cro-product-pages".into(),
        module: "cro",
        title: "Improve your product pages".into(),
        why: format!("{} {} missing text, image descriptions or headings. Shoppers decide on these pages, so fuller ones sell more.", capitalise(&phrase), if n == 1.0 { "is" } else { "are" }),
        steps: vec![
            "Write a description that answers what it is, who it's for, sizes or options, and delivery.".into(),
            "Describe each product photo in a few words.".into(),
            "Give each product page a clear heading with the product name.".into(),
        ],
        evidence,
        effort: effort_for(EffortKind::PerPage, n),
        impact: scaled_impact("productPages", "online sales", coverage_factor(n, total)),
        confidence: "medium",
        cost: 2.0 * n,
    })
}

// ---------------------------------------------------------------- summary and notes

fn summary_for(audit: &Value, site: f64, items: &[Item]) -> String {
    let host = host_of(&s(audit, "url"));
    if site == 0.0 {
        return if items.is_empty() {
            format!("We couldn't check any pages on {host} yet, so there is nothing to fix so far.")
        } else {
            format!("We couldn't check any pages on {host} yet, so this plan starts with {} from your business profile.", plural(items.len() as f64, "step", "steps"))
        };
    }
    let checked = format!("We checked {} on {host}", plural(site, "page", "pages"));
    match items.first() {
        None => format!("{checked} and found nothing that needs fixing right now."),
        Some(top) => format!("{checked} and found {} worth doing. Start with \"{}\".", plural(items.len() as f64, "thing", "things"), top.json["title"].as_str().unwrap_or("")),
    }
}

fn notes_for(audit: &Value, profile: &Value, ps: Option<&Value>, site: f64, issues: &[Issue]) -> Vec<String> {
    let trim = super::super::livoform::insights::js_trim;
    let mut notes = Vec::new();
    if site == 0.0 {
        let why = audit.get("stats").map(|st| s(st, "stoppedBecause")).unwrap_or_default();
        let why = trim(&why);
        notes.push(format!("We couldn't read any pages on your site{}. Check the address and try again.", if why.is_empty() { String::new() } else { format!(" (the check stopped because: {why})") }));
    }
    if profile.get("goal").and_then(Value::as_str).map(|g| trim(g).is_empty()).unwrap_or(true) {
        notes.push("You haven't told us your main goal yet. Add it to your business profile so we can rank the plan around it.".into());
    }
    let model = profile.get("businessModel").and_then(Value::as_str).filter(|m| !m.is_empty());
    if model.is_none() {
        notes.push("Tell us what kind of business you run so we can add steps that fit it, such as local listings or product pages.".into());
    }
    if model == Some("ecommerce") && site > 0.0 && product_pages(audit).is_empty() {
        notes.push("We didn't find any product pages in this check, so product page advice isn't included yet.".into());
    }
    if ps.is_none() {
        notes.push("We haven't measured your page speed yet, so speed fixes may be missing from this plan.".into());
    }
    if issues.iter().any(|i| !GROUPS.iter().any(|g| g.codes.contains(&i.code.as_str())) && !SPEED_CODES.contains(&i.code.as_str())) {
        notes.push("Some problems are new to us, so their estimates are rough.".into());
    }
    notes.push("All impact figures are estimates for a site like yours. They get more accurate once you connect your traffic and sales data.".into());
    notes
}

// ---------------------------------------------------------------- buildPlan

/// build.ts `buildPlan` at the current time.
pub fn build_plan(audit: &Value, profile: &Value, page_speed: Option<&Value>) -> Value {
    build_plan_at(audit, profile, page_speed, &js::now_iso())
}

/// build.ts `buildPlan` with `now` (an ISO time) as generatedAt.
pub fn build_plan_at(audit: &Value, profile: &Value, page_speed: Option<&Value>, now: &str) -> Value {
    let ps = page_speed.filter(|p| !p.is_null());
    let issues = merge_issues(audit.get("issues").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]));
    let crawled = audit.get("stats").and_then(|s| s.get("pagesCrawled")).and_then(Value::as_f64).unwrap_or(f64::NAN);
    let pages_len = audit.get("pages").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0) as f64;
    // Math.max with NaN is NaN.
    let site = if crawled.is_nan() { f64::NAN } else { crawled.max(pages_len).max(0.0) };
    let mut drafts: Vec<Draft> = Vec::new();
    let mut handled: HashSet<&str> = SPEED_CODES.iter().copied().collect();

    for g in GROUPS {
        handled.extend(g.codes.iter().copied());
        let found: Vec<&Issue> = g.codes.iter().filter_map(|c| issues.iter().find(|i| i.code == *c)).collect();
        if found.is_empty() {
            continue;
        }
        let pages = unique_sorted(found.iter().flat_map(|i| i.pages.iter().cloned()));
        let n = if pages.is_empty() { 1.0 } else { pages.len() as f64 };
        let (text, pl) = pages_phrase(n, site);
        drafts.push(Draft {
            key: g.key.into(),
            module: g.module,
            title: g.title.into(),
            why: (g.why)(&text, pl),
            steps: g.steps.iter().map(|x| x.to_string()).collect(),
            evidence: found.iter().map(|i| issue_evidence(i)).collect(),
            effort: effort_for(g.effort, n),
            impact: scaled_impact(g.impact, g.metric, coverage_factor(n, site)),
            confidence: g.confidence,
            cost: g.credits * n,
        });
    }
    if let Some(d) = speed_item(&issues, ps, site) {
        drafts.push(d);
    }
    if let Some(d) = layout_shift_item(ps) {
        drafts.push(d);
    }
    let mut sorted: Vec<&Issue> = issues.iter().collect();
    sorted.sort_by(|a, b| js::locale_compare(&a.code, &b.code));
    for i in sorted {
        if !handled.contains(i.code.as_str()) {
            drafts.push(unknown_issue_item(i, site));
        }
    }
    if let Some(d) = business_profile_item(profile) {
        drafts.push(d);
    }
    if let Some(d) = product_pages_item(profile, audit, &issues) {
        drafts.push(d);
    }
    let mut items: Vec<Item> = drafts.into_iter().map(finish).collect();
    items.sort_by(by_rank);
    json!({
        "generatedAt": now,
        "summary": summary_for(audit, site, &items),
        "items": items.iter().map(|i| i.json.clone()).collect::<Vec<_>>(),
        "notes": notes_for(audit, profile, ps, site, &issues),
    })
}

// ---------------------------------------------------------------- validatePlan

const PAGESPEED_FIELDS: [&str; 5] = ["performance", "seo", "lcpMs", "cls", "inpMs"];
const PROFILE_FIELDS: [&str; 7] = ["websiteUrl", "businessModel", "offerings", "customers", "locations", "channels", "goal"];

fn finite(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// `String(v).trim() !== ""` for a filled-in profile value.
fn filled(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::String(s)) => !super::super::livoform::insights::js_trim(s).is_empty(),
        Some(_) => true,
    }
}

/// validate.ts `validatePlan` with the pageSpeed and profile context given (as site-audit.ts passes them).
pub fn validate_plan(plan: &Value, audit: &Value, page_speed: Option<&Value>, profile: &Value) -> Result<(), Vec<String>> {
    let mut problems: Vec<String> = Vec::new();
    let mut issue_pages: HashMap<String, BTreeSet<String>> = HashMap::new();
    for i in audit.get("issues").and_then(Value::as_array).into_iter().flatten() {
        issue_pages.entry(s(i, "code")).or_default().extend(strs(i.get("pages")));
    }
    let trim = super::super::livoform::insights::js_trim;
    if trim(&s(plan, "summary")).is_empty() {
        problems.push("summary is empty".into());
    }
    if super::super::commerce::rules::parse_ms(&s(plan, "generatedAt")).is_none() {
        problems.push("generatedAt is not a date".into());
    }
    let items: Vec<Value> = plan.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut keys: HashSet<String> = HashSet::new();
    let empty = Map::new();
    for (index, item) in items.iter().enumerate() {
        let key = item.get("key").and_then(Value::as_str).unwrap_or("undefined").to_string();
        let at = format!("item {index} ({key})");
        if !keys.insert(key.clone()) {
            problems.push(format!("{at}: duplicate key"));
        }
        if trim(&s(item, "title")).is_empty() {
            problems.push(format!("{at}: empty title"));
        }
        if trim(&s(item, "why")).is_empty() {
            problems.push(format!("{at}: empty why"));
        }
        if item.get("steps").and_then(Value::as_array).is_none_or(|a| a.is_empty()) {
            problems.push(format!("{at}: no steps"));
        }
        let impact = item.get("impact").and_then(Value::as_object).unwrap_or(&empty);
        let low = finite(impact.get("low"));
        let high = finite(impact.get("high"));
        if low.is_none() || high.is_none() {
            problems.push(format!("{at}: impact is not a number"));
        }
        let lo = impact.get("low").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let hi = impact.get("high").and_then(Value::as_f64).unwrap_or(f64::NAN);
        if lo < 0.0 {
            problems.push(format!("{at}: impact low is negative"));
        }
        if lo > hi {
            problems.push(format!("{at}: impact low {} is above high {}", jstr(lo), jstr(hi)));
        }
        if finite(item.get("score")).is_none() {
            problems.push(format!("{at}: score is not a number"));
        }
        let cost = item.get("costCredits").and_then(Value::as_f64);
        if !cost.is_some_and(|c| c.is_finite() && c.fract() == 0.0 && c >= 0.0) {
            problems.push(format!("{at}: bad costCredits"));
        }
        let evidence: Vec<Value> = item.get("evidence").and_then(Value::as_array).cloned().unwrap_or_default();
        if evidence.is_empty() {
            problems.push(format!("{at}: cites no evidence"));
        }
        for ev in &evidence {
            let r = s(ev, "ref");
            match ev.get("kind").and_then(Value::as_str) {
                Some("issue") => {
                    let Some(pages) = issue_pages.get(&r) else {
                        problems.push(format!("{at}: evidence issue \"{r}\" is not in the audit"));
                        continue;
                    };
                    for p in strs(ev.get("pages")) {
                        if !pages.contains(&p) {
                            problems.push(format!("{at}: page {p} is not listed for issue \"{r}\""));
                        }
                    }
                }
                Some("pagespeed") => {
                    if !PAGESPEED_FIELDS.contains(&r.as_str()) {
                        problems.push(format!("{at}: unknown PageSpeed field \"{r}\""));
                    } else if page_speed.and_then(|p| p.get(&r)).is_none_or(Value::is_null) {
                        problems.push(format!("{at}: PageSpeed field \"{r}\" was not measured"));
                    }
                }
                Some("profile") => {
                    if !PROFILE_FIELDS.contains(&r.as_str()) {
                        problems.push(format!("{at}: unknown profile field \"{r}\""));
                    } else if !filled(profile.get(&r)) {
                        problems.push(format!("{at}: profile field \"{r}\" is empty"));
                    }
                }
                _ => problems.push(format!("{at}: unknown evidence kind")),
            }
        }
        if index > 0 {
            // `<` reads null as 0 and a missing score as NaN.
            let score = |v: &Value| match v.get("score") {
                Some(Value::Null) => 0.0,
                x => x.and_then(Value::as_f64).unwrap_or(f64::NAN),
            };
            let (prev, cur) = (score(&items[index - 1]), score(item));
            if prev < cur {
                problems.push(format!("{at}: not sorted by score"));
            }
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}
