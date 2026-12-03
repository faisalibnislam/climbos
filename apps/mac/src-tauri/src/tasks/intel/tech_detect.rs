//! Tool detection on a home page (packages/leads/src/tools.ts detectTools/detectStack with fingerprints.ts,
//! tech.ts detectTech/detectTechEvidence, tech-rules.ts, tech-versions.ts, tech-lifecycle.ts and webappanalyzer's
//! fingerprints from packages/leads/data/webappanalyzer, GPL-3.0, embedded at build time).
//!
//! - `jsre`: JavaScript regular expressions in Rust (`regex`, `fancy-regex` only for lookaround/backreferences).
//! - `fingerprints`: fingerprints.ts (rules, requiredText, textIndex, pageParts, matchRule, fingerprint).
//! - `own_rules`: tech-rules.ts TECH_RULES/TECH_VENDOR, read from the TypeScript source.
//! - `versions`: tech-versions.ts extractVersions and tech-lifecycle.ts versionStatus.

mod fingerprints;
mod jsre;
mod own_rules;
mod versions;

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

pub use fingerprints::{build_rules, required_text, text_index, RuleSet, TextIndex, MAX_INDEXED_HTML};
pub use jsre::JsRe;
pub use versions::{compare_versions, extract_versions, version_status, VersionReading, VersionVerdict};

use super::jn;
use super::tools::{canonical_tool, group_category, DetectedTool};
use fingerprints::{fingerprint, has_required, head16, meta_tags, page_parts, script_srcs, Text};
use own_rules::{tech_rules, tech_vendor, OwnRule};

/// compilePattern: a Wappalyzer pattern (tags after `\;` dropped) as a case-insensitive regular expression, or
/// `None` when it can't be compiled.
pub fn compile_pattern(raw: &str) -> Option<JsRe> {
    fingerprints::compile_pattern(raw)
}

/// Response headers as the TypeScript's lower-cased record (a repeated header joined with ", ", as fetch does).
pub fn header_map(headers: &[(String, String)]) -> HashMap<String, String> {
    let mut out: HashMap<String, String> = HashMap::new();
    for (k, v) in headers {
        let k = k.to_lowercase();
        match out.get_mut(&k) {
            Some(prev) => {
                prev.push_str(", ");
                prev.push_str(v);
            }
            None => {
                out.insert(k, v.clone());
            }
        }
    }
    out
}

// ---------------------------------------------------------------- tech.ts

const MAX_HTML: usize = 2_000_000;

/// A technology (types.ts Tech without the optional fields).
#[derive(Debug, Clone, PartialEq)]
pub struct Tech {
    pub name: String,
    pub category: String,
}

/// detectTechEvidence's entries: the technology with its vendor, what it rests on and how sure.
#[derive(Debug, Clone, PartialEq)]
pub struct TechEvidence {
    pub name: String,
    pub category: String,
    pub vendor: Option<String>,
    pub evidence: String,
    pub confidence: f64,
}

impl TechEvidence {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "category": self.category, "vendor": self.vendor, "evidence": self.evidence, "confidence": jn(self.confidence) })
    }
}

fn match_evidence(rule: &OwnRule, html: &str, scripts: &[String], meta: &HashMap<String, Vec<String>>, headers: &HashMap<String, String>, cookies: &[String], index: &TextIndex) -> Option<(String, f64)> {
    for re in &rule.scripts {
        if let Some(s) = scripts.iter().find(|x| re.re.is_match(x)) {
            return Some((format!("script {}", super::cut(s, 200)), 0.9));
        }
    }
    for re in &rule.html {
        if !has_required(&re.need, &Text::Index(index)) {
            continue;
        }
        if let Some(m) = re.re.exec(html) {
            return Some((format!("page contains {}", super::cut(m[0].as_deref().unwrap_or(""), 120)), 0.75));
        }
    }
    for (k, re) in &rule.meta {
        if let Some(v) = meta.get(k).and_then(|l| l.iter().find(|x| re.re.is_match(x))) {
            return Some((format!("meta {k}=\"{}\"", super::cut(v, 120)), 0.9));
        }
    }
    for (k, re) in &rule.headers {
        if let Some(v) = headers.get(k).filter(|v| re.re.is_match(v)) {
            return Some((format!("header {k}: {}", super::cut(v, 120)), 0.9));
        }
    }
    for re in &rule.cookies {
        if let Some(c) = cookies.iter().find(|x| re.re.is_match(x)) {
            return Some((format!("cookie {}", super::cut(c, 80)), 0.85));
        }
    }
    None
}

fn add_own(rule: &OwnRule, ev: (String, f64), found: &mut Vec<TechEvidence>, by_name: &HashMap<&str, &OwnRule>) {
    if found.iter().any(|t| t.name == rule.name) {
        return;
    }
    let conf = ev.1;
    found.push(TechEvidence { name: rule.name.clone(), category: rule.category.clone(), vendor: tech_vendor(&rule.name).map(String::from), evidence: ev.0, confidence: conf });
    for implied in &rule.implies {
        if let Some(r) = by_name.get(implied.as_str()) {
            add_own(r, (format!("implied by {}", rule.name), conf.min(0.7)), found, by_name);
        }
    }
}

fn detect_tech_indexed(html: &str, headers: &HashMap<String, String>, index: &TextIndex) -> Vec<TechEvidence> {
    let page = head16(html, MAX_HTML);
    let scripts = script_srcs(page);
    let meta = meta_tags(page);
    let cookies: Vec<String> = headers.get("set-cookie").map(|sc| crate::js_re!(r"(?:^|,\s*)([^=;,\s]+)=").captures_iter(sc).map(|c| c[1].to_string()).collect()).unwrap_or_default();
    let rules = tech_rules();
    // new Map(TECH_RULES.map(…)): the last rule of a name wins.
    let by_name: HashMap<&str, &OwnRule> = rules.iter().map(|r| (r.name.as_str(), r)).collect();
    let mut found: Vec<TechEvidence> = Vec::new();
    for rule in rules {
        if let Some(ev) = match_evidence(rule, page, &scripts, &meta, headers, &cookies, index) {
            add_own(rule, ev, &mut found, &by_name);
        }
    }
    found
}

/// detectTechEvidence: climbOS's own rules on a page, with the evidence for each technology (implied ones say
/// what implied them).
pub fn detect_tech_evidence(html: &str, headers: &[(String, String)]) -> Vec<TechEvidence> {
    let index = text_index(head16(html, MAX_HTML).to_lowercase());
    detect_tech_indexed(html, &header_map(headers), &index)
}

/// detectTech: the common small-business website technologies a page's HTML and response headers show.
pub fn detect_tech(html: &str, headers: &[(String, String)]) -> Vec<Tech> {
    detect_tech_evidence(html, headers).into_iter().map(|t| Tech { name: t.name, category: t.category }).collect()
}

// ---------------------------------------------------------------- tools.ts

/// climbOS's own rule categories, in the signal groups (OWN_GROUP).
fn own_group(category: &str) -> Option<&'static str> {
    Some(match category {
        "CRM" => "crm",
        "Ecommerce" => "ecommerce",
        "Scheduling" | "Reservations" => "booking",
        "Analytics" => "analytics",
        "Advertising" => "ads",
        "Email marketing" | "Marketing automation" => "email",
        "Live chat" => "chat",
        "Hosting" => "hosting",
        "CMS" | "Website builder" | "Page builder" => "cms",
        "Payments" => "payments",
        "CDN" => "cdn",
        "Security" => "security",
        "Cookie consent" => "consent",
        "Helpdesk" => "support",
        _ => return None,
    })
}

/// Whether a name is one of the ad tags (AD_TAGS).
fn is_ad_tag(name: &str) -> bool {
    matches!(name.to_lowercase().as_str(), "google ads" | "google ads conversion tracking" | "google adsense" | "meta pixel" | "facebook pixel" | "linkedin insight tag" | "linkedin ads" | "tiktok pixel")
}

/// toolGroupFor: the group for a technology by its category (public.tech_tool_group()).
pub fn tool_group_for(name: &str, category: &str) -> &'static str {
    if is_ad_tag(name) {
        return "ads";
    }
    own_group(category).unwrap_or("other")
}

/// How many rules each set has (ruleCounts).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RuleCounts {
    pub climbos: usize,
    pub webappanalyzer: usize,
    pub webappanalyzer_readable: usize,
}

/// ruleCounts.
pub fn rule_counts() -> RuleCounts {
    let rules = &fingerprints::bundled().rules;
    RuleCounts { climbos: tech_rules().len(), webappanalyzer: rules.len(), webappanalyzer_readable: rules.iter().filter(|r| r.readable()).count() }
}

/// The bundled webappanalyzer patterns neither `regex` nor `fancy-regex` compiles, how many need fancy-regex,
/// and how many there are (compiles every pattern: tests and diagnostics only).
pub fn pattern_compile_report() -> (Vec<String>, usize, usize) {
    let (mut failed, mut fancy, mut total) = (Vec::new(), 0, 0);
    for r in &fingerprints::bundled().rules {
        for p in r.patterns() {
            total += 1;
            match p.compiled() {
                None => failed.push(p.src.clone()),
                Some(re) if re.is_fancy() => fancy += 1,
                Some(_) => {}
            }
        }
    }
    (failed, fancy, total)
}

/// What detectStack answers: the tools (company_tools) and companies.tech.
#[derive(Debug, Clone, PartialEq)]
pub struct SiteStack {
    pub tools: Vec<DetectedTool>,
    pub tech: Vec<Value>,
}

/// The tools found so far, in insertion order, keyed by canonical name in lower case.
#[derive(Default)]
struct Found {
    list: Vec<DetectedTool>,
    at: HashMap<String, usize>,
}

fn uniq(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

impl Found {
    fn get_mut(&mut self, key: &str) -> Option<&mut DetectedTool> {
        self.at.get(key).map(|&i| &mut self.list[i])
    }

    fn add(&mut self, name: &str, group: &str, source: &str, extra: DetectedTool) {
        let canonical = canonical_tool(name);
        let key = canonical.to_lowercase();
        if let Some(prev) = self.get_mut(&key) {
            // Own rules win; the other set's groups and version capture are added.
            let base = prev.groups.clone().unwrap_or_else(|| vec![prev.group.clone()]);
            prev.groups = Some(uniq(base.into_iter().chain(extra.groups.unwrap_or_default())));
            prev.version = prev.version.take().or(extra.version);
            prev.version_evidence = prev.version_evidence.take().or(extra.version_evidence);
            prev.version_confidence = prev.version_confidence.or(extra.version_confidence);
            return;
        }
        let g = if is_ad_tag(name) { "ads".to_string() } else { group.to_string() };
        let groups = uniq(std::iter::once(g.clone()).chain(extra.groups.clone().unwrap_or_default()));
        self.at.insert(key, self.list.len());
        self.list.push(DetectedTool { name: canonical, group: g, source: source.into(), groups: Some(groups), ..extra });
    }
}

/// detectStack with a rule set: climbOS's rules plus every webappanalyzer fingerprint in one pass, then the
/// versions (with their lifecycle status on the day of `now_ms`); `url` is the page's address ("" when unknown).
pub fn detect_stack_with(set: &RuleSet, html: &str, headers: &[(String, String)], url: &str, now_ms: f64) -> SiteStack {
    let headers = header_map(headers);
    let page_index = text_index(head16(html, MAX_INDEXED_HTML).to_lowercase());
    let own = detect_tech_indexed(html, &headers, &page_index);
    let mut found = Found::default();
    for t in &own {
        let g = own_group(&t.category).unwrap_or("other");
        let wapp = set.by_canonical.get(&canonical_tool(&t.name).to_lowercase()).map(|&i| &set.rules[i]);
        let groups: Vec<String> = std::iter::once(g).chain(wapp.map(|r| r.groups.iter().copied().filter(|x| *x != "other").collect::<Vec<_>>()).unwrap_or_default()).map(String::from).collect();
        found.add(&t.name, g, "climbos", DetectedTool { category: Some(t.category.clone()), vendor: t.vendor.clone(), evidence: Some(t.evidence.clone()), confidence: Some(t.confidence), groups: Some(groups), ..Default::default() });
    }
    let parts = page_parts(html, &headers, url, &page_index);
    for f in fingerprint(set, &parts) {
        let conf = super::round(f.confidence * 100.0) / 100.0;
        let main = f.groups.first().copied();
        let category = match main {
            None | Some("other") => f.category.clone().unwrap_or_else(|| "Other".into()),
            Some(g) => group_category(g).to_string(),
        };
        let has_version = f.version.is_some();
        found.add(
            &f.name,
            main.unwrap_or("other"),
            "webappanalyzer",
            DetectedTool {
                category: Some(category),
                vendor: None,
                evidence: Some(f.evidence.clone()),
                confidence: Some(conf),
                groups: Some(f.groups.iter().map(|g| g.to_string()).collect()),
                version_evidence: has_version.then(|| f.evidence.clone()),
                version_confidence: has_version.then_some(conf.min(0.7)),
                version: f.version,
                ..Default::default()
            },
        );
    }
    // climbOS's version readings win over webappanalyzer's captures; only for tools seen.
    for v in extract_versions(html, &headers) {
        if let Some(t) = found.get_mut(&canonical_tool(&v.name).to_lowercase()) {
            t.version = Some(v.version);
            t.version_evidence = Some(v.evidence);
            t.version_confidence = Some(v.confidence);
        }
    }
    for t in &mut found.list {
        let Some(version) = t.version.clone().filter(|v| !v.is_empty()) else { continue };
        let verdict = version_status(&t.name, &version, t.version_confidence.unwrap_or(0.5), now_ms);
        t.version_status = verdict.as_ref().map(|v| v.status.to_string());
        t.version_why = verdict.as_ref().map(|v| v.why.clone());
        if let Some(v) = &verdict {
            t.version_confidence = Some(v.confidence);
        }
    }
    let mut tools = found.list;
    tools.sort_by(|a, b| crate::tasks::js::locale_compare(&a.group, &b.group).then_with(|| crate::tasks::js::locale_compare(&a.name, &b.name)));
    let tech = stack_tech_with_own(&own, &tools);
    SiteStack { tools, tech }
}

/// stackTech(own, tools): climbOS's own entries, then each tool not already named (with versions).
fn stack_tech_with_own(own: &[TechEvidence], tools: &[DetectedTool]) -> Vec<Value> {
    let version: HashMap<String, &DetectedTool> = tools.iter().filter(|t| t.version.as_deref().is_some_and(|v| !v.is_empty())).map(|t| (t.name.to_lowercase(), t)).collect();
    let with_version = |name: &str, category: &str| {
        let mut e = json!({ "name": name, "category": category });
        if let Some(v) = version.get(&name.to_lowercase()) {
            e["version"] = json!(v.version);
            if let Some(s) = v.version_status.as_deref().filter(|s| !s.is_empty()) {
                e["versionStatus"] = json!(s);
            }
            if let Some(c) = v.version_confidence {
                e["versionConfidence"] = jn(c);
            }
        }
        e
    };
    let mut keys: Vec<String> = Vec::new();
    let mut entries: HashMap<String, Value> = HashMap::new();
    for t in own {
        let name = canonical_tool(&t.name);
        let key = name.to_lowercase();
        if !entries.contains_key(&key) {
            keys.push(key.clone());
        }
        entries.insert(key, with_version(&name, &t.category));
    }
    for t in tools {
        let key = t.name.to_lowercase();
        if entries.contains_key(&key) {
            continue;
        }
        let category = match (t.group.as_str(), t.category.as_deref().filter(|c| !c.is_empty())) {
            ("other", Some(c)) => c.to_string(),
            (g, _) => group_category(g).to_string(),
        };
        keys.push(key.clone());
        entries.insert(key, with_version(&t.name, &category));
    }
    keys.into_iter().filter_map(|k| entries.remove(&k)).collect()
}

/// detectStack with the bundled rules (lifecycle verdicts on the day of `now_ms`).
pub fn detect_stack(html: &str, headers: &[(String, String)], url: &str, now_ms: f64) -> SiteStack {
    detect_stack_with(fingerprints::bundled(), html, headers, url, now_ms)
}

/// tools.ts detectTools: climbOS's rules plus webappanalyzer's, with versions and their lifecycle status, one
/// entry per tool (ad tags under one canonical name), sorted by group then name.
pub fn detect_tools(html: &str, headers: &[(String, String)]) -> Vec<DetectedTool> {
    detect_stack(html, headers, "", super::now_ms()).tools
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_load_and_own_rules_compile() {
        let c = rule_counts();
        assert!(c.climbos > 150, "{c:?}");
        assert!(c.webappanalyzer > 7000, "{c:?}");
        assert!(c.webappanalyzer_readable > 5000, "{c:?}");
        assert!(tech_rules().iter().all(|r| r.html.iter().chain(&r.scripts).chain(&r.cookies).all(|x| !x.re.is_fancy())));
        assert_eq!(tech_vendor("Marketo"), Some("Adobe"));
        assert_eq!(tech_vendor("Square"), Some("Block"));
        assert_eq!(tech_vendor("Shopify"), None);
    }

    #[test]
    fn ruleset_version_matches_the_data() {
        let data: Value = serde_json::from_str(include_str!("../../../../../../packages/leads/data/webappanalyzer/technologies.json")).unwrap();
        let commit = data["commit"].as_str().unwrap();
        assert_eq!(super::super::tools::RULESET_VERSION, format!("2026-12-01:{}", &commit[..12]));
    }

    #[test]
    fn webappanalyzer_patterns_compile() {
        let (failed, fancy, total) = pattern_compile_report();
        eprintln!("webappanalyzer patterns: {total}, fancy-regex {fancy}, not compiled {}: {failed:?}", failed.len());
        assert!(failed.len() * 200 < total, "{failed:?} of {total} patterns don't compile");
    }

    #[test]
    fn detects_a_wordpress_shop() {
        let html = r#"<html><head><meta name="generator" content="WordPress 6.4.2"><meta name="generator" content="WooCommerce 8.5.1">
<script src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>
<script src="/wp-includes/js/jquery/jquery.min.js?ver=3.7.1"></script>
<link rel="stylesheet" href="/wp-content/plugins/woocommerce/assets/css/woocommerce.css?ver=8.5.1">
</head><body class="woocommerce"><script>gtag('config', 'G-ABC123');</script></body></html>"#;
        let tools = detect_stack(html, &[("Server".into(), "nginx/1.18.0".into())], "", 1_764_547_200_000.0).tools;
        let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
        for n in ["WordPress", "WooCommerce", "Google Analytics", "jQuery", "Nginx"] {
            assert!(names.contains(&n), "{n} missing from {names:?}");
        }
        let wp = tools.iter().find(|t| t.name == "WordPress").unwrap();
        assert_eq!(wp.version.as_deref(), Some("6.4.2"));
        assert_eq!(wp.version_status.as_deref(), Some("outdated"));
        let nginx = tools.iter().find(|t| t.name == "Nginx").unwrap();
        assert_eq!(nginx.version_status.as_deref(), Some("eol"));
    }

    #[test]
    fn a_big_page_is_read_in_one_pass() {
        // ~1.5 MB: markup, inline scripts and script tags, as large home pages have.
        let block = r#"<div class="product-card"><a href="/p/1">Item</a><img src="/img/a.jpg" alt="x"><span>$10.00</span></div>
<script>window.dataLayer = window.dataLayer || []; var config = { page: "home", items: [1,2,3] };</script>
<script src="/static/js/chunk-123.js"></script>
"#;
        let html = format!("<html><head><meta name=\"generator\" content=\"WordPress 6.4.2\"></head><body>{}</body></html>", block.repeat(1_500_000 / block.len()));
        detect_stack(&html, &[], "", 0.0);
        let t = std::time::Instant::now();
        let tools = detect_stack(&html, &[("server".into(), "nginx".into())], "", 0.0).tools;
        eprintln!("1.5 MB page: {} tools in {:?}", tools.len(), t.elapsed());
        assert!(tools.iter().any(|t| t.name == "WordPress"));
    }

    #[test]
    fn a_blank_page_has_no_tech() {
        assert!(detect_tech("<html><body><h1>Hello</h1></body></html>", &[]).is_empty());
    }
}
