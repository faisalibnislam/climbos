//! The `compliance` detector: packages/leads/src/intel-sources/compliance.ts (readCompliance, complianceSignals,
//! competitorToolSignals), the worker's intel-sources.ts workspaceCompetitors and intent-watch.ts's compliance entry.
//!
//! Certifications a company's own site states (ISO 27001, SOC 2, Cyber Essentials, PCI DSS...), whether it publishes a
//! security.txt, the cookie consent tool on its home page, the workspace's competitors named or linked on its site,
//! and competitors' products in its detected stack. Only what the site says, with the page it says it on: a stated
//! certification is "observed", not verified. Pages are read within robots.txt and a second apart, at most four per
//! company (home, up to two trust or security pages it links, and /.well-known/security.txt).

use std::collections::BTreeMap;

use regex::Regex;
use serde_json::{json, Value};
use url::Url;

use super::extract::{extract_page, is_html, PageLink};
use super::intent_watch::{DetectResult, Target};
use super::leads_http::{load_robots, normalise_start, safe_fetch, same_site, FetchError, Robots, SafeOpts, SafeResponse};
use super::signals::SignalDraft;
use super::tech_detect::detect_tech;
use super::watch_http::Sleep;
use super::{cut, len16, squash, strings, text_of, trim};
use crate::db::DbError;
use crate::js_re;
use crate::tasks::db::{Db, Tx};
use crate::tasks::http::Http;
use crate::tasks::js::iso;

// ---------------------------------------------------------------- the workspace's competitors

/// `domain.replace(/^www\./, "").split(".")[0].replace(/-/g, " ")`.
fn name_from_domain(d: &str) -> String {
    let d = d.strip_prefix("www.").unwrap_or(d);
    d.split('.').next().unwrap_or_default().replace('-', " ")
}

/// intel-sources.ts workspaceCompetitors: the workspace's competitors as `{domain, name}`: its SEO competitors' sites
/// and the business profile's competitors (a name that looks like a site is its domain; a plain name has domain "").
pub async fn workspace_competitors(q: &Tx, ws: &str) -> Result<Vec<Value>, DbError> {
    let rows = q.query("select domain from public.seo_competitors where workspace_id = $1 order by created_at limit 10", &[json!(ws)]).await?;
    // (domain, name)
    let sites: Vec<(String, String)> = rows.iter().filter_map(|r| text_of(&r["domain"])).map(|d| (d.clone(), name_from_domain(&d))).collect();
    let profile = q
        .query(
            "select array(select jsonb_array_elements_text(case when jsonb_typeof(profile -> 'competitors') = 'array' then profile -> 'competitors' else '[]' end)) as names from public.business_profiles where workspace_id = $1",
            &[json!(ws)],
        )
        .await?;
    let names = profile.first().map(|r| strings(&r["names"])).unwrap_or_default();
    let have: Vec<String> = sites.iter().map(|(_, n)| n.to_lowercase()).collect();
    let mut out: Vec<Value> = sites.iter().map(|(d, n)| json!({ "domain": d, "name": n })).collect();
    for n in names {
        let l = n.to_lowercase();
        if have.contains(&l) || have.contains(&name_from_domain(&l)) {
            continue;
        }
        out.push(if js_re!(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$", i).is_match(&n) { json!({ "domain": l, "name": name_from_domain(&n) }) } else { json!({ "domain": "", "name": n }) });
    }
    out.truncate(20);
    Ok(out)
}

/// A competitor (`{domain, name}`).
#[derive(Debug, Clone, PartialEq)]
pub struct Competitor {
    pub domain: String,
    pub name: String,
}

impl Competitor {
    pub fn from_json(v: &Value) -> Self {
        Competitor { domain: v["domain"].as_str().unwrap_or_default().into(), name: v["name"].as_str().unwrap_or_default().into() }
    }
}

// ---------------------------------------------------------------- reading the pages

#[derive(Debug, Clone, PartialEq)]
pub struct Certification {
    pub name: String,
    pub evidence: String,
    pub url: String,
}

impl Certification {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "evidence": self.evidence, "url": self.url })
    }
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        Certification { name: s("name"), evidence: s("evidence"), url: s("url") }
    }
}

fn certs() -> &'static [(&'static str, Regex)] {
    static R: std::sync::OnceLock<Vec<(&'static str, Regex)>> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        [
            ("ISO 27001", r"\bISO(?:/IEC)?[\s-]?27001\b"),
            ("ISO 27701", r"\bISO(?:/IEC)?[\s-]?27701\b"),
            ("ISO 27017", r"\bISO(?:/IEC)?[\s-]?27017\b"),
            ("ISO 27018", r"\bISO(?:/IEC)?[\s-]?27018\b"),
            ("ISO 22301", r"\bISO[\s-]?22301\b"),
            ("ISO 9001", r"\bISO[\s-]?9001\b"),
            ("ISO 14001", r"\bISO[\s-]?14001\b"),
            ("ISO 45001", r"\bISO[\s-]?45001\b"),
            ("ISO 13485", r"\bISO[\s-]?13485\b"),
            ("SOC 2", r"\bSOC[\s-]?2\b"),
            ("SOC 1", r"\bSOC[\s-]?1\b"),
            ("Cyber Essentials Plus", r"\bCyber Essentials Plus\b"),
            // `(?!\s+Plus)` is checked by hand (detect_certifications).
            ("Cyber Essentials", r"\bCyber Essentials\b"),
            ("PCI DSS", r"\bPCI[\s-]?DSS\b"),
            ("HIPAA", r"\bHIPAA[\s-](?:compliant|compliance|certified)\b"),
            ("HITRUST", r"\bHITRUST\b"),
            ("FedRAMP", r"\bFedRAMP\b"),
            ("CSA STAR", r"\bCSA STAR\b"),
            ("TISAX", r"\bTISAX\b"),
            ("B Corp", r"\bCertified B Corp(?:oration)?\b|\bB Corp(?:oration)? certified\b"),
        ]
        .into_iter()
        .map(|(n, p)| (n, super::js_regex(p, true)))
        .collect()
    })
}

/// `s.slice(from, to)` in UTF-16 units.
fn slice16(s: &str, from: usize, to: usize) -> String {
    let u: Vec<u16> = s.encode_utf16().collect();
    let to = to.min(u.len());
    String::from_utf16_lossy(&u[from.min(to)..to])
}

/// The words around a match at byte range `start..end` of `flat` (`flat.slice(max(0, i - 60), i + len + 60).trim().slice(0, 200)`).
fn around(flat: &str, start: usize, end: usize) -> String {
    let i = len16(&flat[..start]);
    let n = len16(&flat[start..end]);
    cut(trim(&slice16(flat, i.saturating_sub(60), i + n + 60)), 200)
}

/// detectCertifications: certifications a page's visible text states, each with the words around it.
pub fn detect_certifications(text: &str, url: &str) -> Vec<Certification> {
    let mut out: Vec<Certification> = Vec::new();
    let flat = squash(text);
    for (name, re) in certs() {
        let m = if *name == "Cyber Essentials" { re.find_iter(&flat).find(|m| !js_re!(r"^\s+Plus", i).is_match(&flat[m.end()..])) } else { re.find(&flat) };
        let Some(m) = m else { continue };
        // "Cyber Essentials" inside "Cyber Essentials Plus" is the same claim.
        if *name == "Cyber Essentials" && out.iter().any(|c| c.name == "Cyber Essentials Plus") {
            continue;
        }
        out.push(Certification { name: name.to_string(), evidence: around(&flat, m.start(), m.end()), url: url.to_string() });
    }
    out
}

/// isSecurityTxt: a plain-text file (RFC 9116) with at least one Contact field.
pub fn is_security_txt(body: &str, content_type: Option<&str>) -> bool {
    if let Some(ct) = content_type.filter(|c| !c.is_empty()) {
        if !js_re!(r"text/plain", i).is_match(ct) {
            return false;
        }
    }
    js_re!(r"(?m)^\s*Contact:\s*\S+", i).is_match(body) && !js_re!(r"<html|<!doctype", i).is_match(&cut(body, 500))
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompetitorMention {
    pub domain: String,
    /// "link" or "name".
    pub how: String,
    pub evidence: String,
    /// The page it's on (readCompliance fills it in).
    pub url: String,
}

impl CompetitorMention {
    pub fn to_json(&self) -> Value {
        json!({ "domain": self.domain, "how": self.how, "evidence": self.evidence, "url": self.url })
    }
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        CompetitorMention { domain: s("domain"), how: s("how"), evidence: s("evidence"), url: s("url") }
    }
}

/// `/^\p{L}|\p{N}/u`: a letter or number.
fn alnum(c: char) -> bool {
    js_re!(r"^[\p{L}\p{N}]").is_match(c.encode_utf8(&mut [0; 4]))
}

/// The first `(^|[^\p{L}\p{N}])(name)(?=$|[^\p{L}\p{N}])` match (case-insensitive): (whole match range, name range).
fn find_name(flat: &str, name: &str) -> Option<((usize, usize), (usize, usize))> {
    let re = Regex::new(&format!(r"(?i)(^|[^\p{{L}}\p{{N}}])({})", regex::escape(name))).ok()?;
    let mut at = 0;
    while at <= flat.len() {
        let c = re.captures_at(flat, at)?;
        let (whole, n) = (c.get(0)?, c.get(2)?);
        // The lookahead: the end of the text, or anything but a letter or number.
        if flat[n.end()..].chars().next().is_none_or(|ch| !alnum(ch)) {
            return Some(((whole.start(), whole.end()), (n.start(), n.end())));
        }
        // JavaScript tries again one character on.
        at = whole.start() + flat[whole.start()..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// competitorMentions: competitors (by domain) the page links to or names in its text.
pub fn competitor_mentions(text: &str, links: &[PageLink], competitors: &[Competitor], own_domain: &str) -> Vec<CompetitorMention> {
    let mut out: Vec<CompetitorMention> = Vec::new();
    let flat = squash(text);
    for c in competitors {
        // A competitor from the business profile may be a name only (no site): it's found by name.
        if !c.domain.is_empty() && (c.domain == own_domain || own_domain.ends_with(&format!(".{}", c.domain))) {
            continue;
        }
        let id = if c.domain.is_empty() { c.name.clone() } else { c.domain.clone() };
        let link = (!c.domain.is_empty())
            .then(|| {
                links.iter().find(|l| {
                    Url::parse(&l.href).ok().and_then(|u| u.host_str().map(str::to_lowercase)).is_some_and(|h| {
                        let h = h.strip_prefix("www.").unwrap_or(&h);
                        h == c.domain || h.ends_with(&format!(".{}", c.domain))
                    })
                })
            })
            .flatten();
        if let Some(l) = link {
            out.push(CompetitorMention { domain: id, how: "link".into(), evidence: cut(&l.href, 300), url: String::new() });
            continue;
        }
        // A name of five or more letters, as a whole word, written with a capital (a brand, not an ordinary word).
        if len16(&c.name) < 5 {
            continue;
        }
        if let Some(((ws, we), (ns, ne))) = find_name(&flat, &c.name) {
            if js_re!(r"^\p{Lu}").is_match(&flat[ns..ne]) {
                out.push(CompetitorMention { domain: id, how: "name".into(), evidence: around(&flat, ws, we), url: String::new() });
            }
        }
    }
    out
}

/// compliance.ts ComplianceReading.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ComplianceReading {
    pub certifications: Vec<Certification>,
    pub security_txt: Option<String>,
    pub consent_tools: Vec<String>,
    pub competitors: Vec<CompetitorMention>,
    pub pages_read: usize,
}

impl ComplianceReading {
    pub fn to_json(&self) -> Value {
        json!({
            "certifications": self.certifications.iter().map(Certification::to_json).collect::<Vec<_>>(),
            "securityTxt": self.security_txt,
            "consentTools": self.consent_tools,
            "competitors": self.competitors.iter().map(CompetitorMention::to_json).collect::<Vec<_>>(),
            "pagesRead": self.pages_read,
        })
    }
    pub fn from_json(v: &Value) -> Self {
        let arr = |k: &str| v[k].as_array().cloned().unwrap_or_default();
        ComplianceReading {
            certifications: arr("certifications").iter().map(Certification::from_json).collect(),
            security_txt: v["securityTxt"].as_str().map(str::to_string),
            consent_tools: strings(&v["consentTools"]),
            competitors: arr("competitors").iter().map(CompetitorMention::from_json).collect(),
            pages_read: v["pagesRead"].as_u64().unwrap_or(0) as usize,
        }
    }
}

/// readCompliance's `text`: the HTML without scripts, styles and tags, with &nbsp; and &amp; read.
pub fn page_text(h: &str) -> String {
    let s = js_re!(r"(?s)<script\b.*?</script>|<style\b.*?</style>", i).replace_all(h, " ");
    let s = js_re!(r"<[^>]+>").replace_all(&s, " ");
    let s = js_re!(r"&nbsp;|&#160;").replace_all(&s, " ");
    s.replace("&amp;", "&")
}

/// A trust or security page's path.
fn trust_link(path: &str) -> bool {
    js_re!(r"(^|/)(security|trust|trust-center|compliance|certifications?|privacy-and-security|gdpr|accreditations?|quality)(/|$|\.)", i).is_match(path)
}

fn header_pairs(h: &BTreeMap<String, String>) -> Vec<(String, String)> {
    h.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
}

/// readCompliance's `read`: a page robots.txt allows (None otherwise, or when it couldn't be read); an address
/// climbOS never reads is an error.
async fn read_page(http: &dyn Http, robots: &Robots, url: &str, pages_read: &mut usize) -> Result<Option<SafeResponse>, String> {
    if !robots.is_allowed(url) {
        return Ok(None);
    }
    match safe_fetch(http, url, &SafeOpts { timeout_ms: 10_000, max_bytes: 1_500_000, ..Default::default() }).await {
        Ok(res) => {
            *pages_read += 1;
            Ok(Some(res))
        }
        Err(FetchError::Blocked(m)) => Err(m),
        Err(FetchError::Failed(_)) => Ok(None),
    }
}

/// readCompliance: the company's home page, up to two security or trust pages it links and
/// /.well-known/security.txt, within robots.txt and a second (or its crawl delay) apart.
pub async fn read_compliance(http: &dyn Http, website: &str, competitors: &[Competitor], sleep: &Sleep) -> Result<ComplianceReading, String> {
    let timeout_ms = 10_000;
    let start = Url::parse(&normalise_start(website)).map_err(|_| "Invalid URL".to_string())?;
    let mut out = ComplianceReading::default();
    let robots: Robots = load_robots(http, &start.origin().ascii_serialization(), timeout_ms).await.map_err(|e| e.message().to_string())?;
    let gap = robots.crawl_delay_ms().max(1_000.0) as u64;
    let host = start.host_str().unwrap_or("").to_lowercase();
    let own = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let home = read_page(http, &robots, start.as_str(), &mut out.pages_read).await?;
    let Some(home) = home.filter(|h| h.status < 400 && is_html(&h.headers, &h.body) && Url::parse(&h.url).is_ok_and(|u| same_site(&u, &start))) else {
        return Ok(out);
    };
    let home_url = Url::parse(&home.url).map_err(|_| "Invalid URL".to_string())?;
    let page = extract_page(&home.body, home_url.as_str(), None);
    let home_text = page_text(&home.body);
    let mut certs: Vec<Certification> = detect_certifications(&home_text, home_url.as_str());
    out.consent_tools = detect_tech(&home.body, &header_pairs(&home.headers)).into_iter().filter(|t| t.category == "Cookie consent").map(|t| t.name).collect();
    for m in competitor_mentions(&home_text, &page.links, competitors, &own) {
        out.competitors.push(CompetitorMention { url: home_url.to_string(), ..m });
    }
    let mut trust: Vec<String> = Vec::new();
    for l in &page.links {
        let h = l.href.split('#').next().unwrap_or_default().to_string();
        if trust.contains(&h) {
            continue;
        }
        if Url::parse(&h).is_ok_and(|u| same_site(&u, &home_url) && trust_link(u.path()) && u.as_str() != home_url.as_str()) {
            trust.push(h);
        }
    }
    trust.truncate(2);
    for url in &trust {
        sleep(gap).await;
        let Some(res) = read_page(http, &robots, url, &mut out.pages_read).await? else { continue };
        if res.status >= 400 || !is_html(&res.headers, &res.body) {
            continue;
        }
        for c in detect_certifications(&page_text(&res.body), &res.url) {
            if !certs.iter().any(|x| x.name == c.name) {
                certs.push(c);
            }
        }
    }
    out.certifications = certs;
    sleep(gap).await;
    let origin = home_url.origin().ascii_serialization();
    if let Some(sec) = read_page(http, &robots, &format!("{origin}/.well-known/security.txt"), &mut out.pages_read).await? {
        if sec.status == 200 && is_security_txt(&sec.body, sec.headers.get("content-type").map(String::as_str)) {
            out.security_txt = Some(sec.url);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- signals

/// complianceSignals: on the first reading each stated certification and competitor is recorded once as an observed
/// fact (weaker); later a newly stated certification, a new security.txt, a consent tool appearing and a newly named
/// competitor are stronger. Returns (signals, state).
pub fn compliance_signals(r: &ComplianceReading, prev: Option<&Value>, at: &str) -> (Vec<SignalDraft>, Value) {
    let first = prev.is_none();
    let prev_list = |k: &str| prev.map(|p| strings(&p[k])).unwrap_or_default();
    let (prev_certs, prev_consent, prev_competitors) = (prev_list("certs"), prev_list("consent"), prev_list("competitors"));
    let mut signals: Vec<SignalDraft> = Vec::new();
    let day = cut(at, 10);
    let observed = |s: &mut SignalDraft, strength: f64, url: Option<String>, key: String| {
        s.strength = Some(strength);
        s.event_at = Some(at.to_string());
        s.source = Some("website".into());
        s.source_url = url;
        s.dedupe_key = Some(key);
    };
    for c in &r.certifications {
        if prev_certs.contains(&c.name) {
            continue;
        }
        let mut s = SignalDraft::new(
            "compliance",
            if first { format!("States {} on their site", c.name) } else { format!("Now states {} on their site", c.name) },
            json!({ "certification": c.name, "evidence": c.evidence, "verification": "observed", "change": if first { "listed" } else { "added" } }),
        );
        s.reason = Some(if first { format!("States {}", c.name) } else { format!("New: {}", c.name) });
        observed(&mut s, if first { 0.3 } else { 0.55 }, Some(c.url.clone()), format!("cert:{}", c.name.to_lowercase()));
        signals.push(s);
    }
    if let (Some(url), Some(p)) = (&r.security_txt, prev) {
        if !is_truthy(&p["security_txt"]) {
            let mut s = SignalDraft::new("compliance", "Published a security.txt (vulnerability disclosure contact)", json!({ "change": "added", "verification": "observed" }));
            s.reason = Some("Published a security.txt".into());
            observed(&mut s, 0.4, Some(url.clone()), format!("security_txt:{day}"));
            signals.push(s);
        }
    }
    for t in &r.consent_tools {
        if prev.is_none() || prev_consent.contains(t) {
            continue;
        }
        let mut s = SignalDraft::new("compliance", format!("Added a cookie consent tool: {t}"), json!({ "tool": t, "change": "added", "verification": "observed" }));
        s.reason = Some(format!("Added cookie consent ({t})"));
        observed(&mut s, 0.4, None, format!("consent:{}:{day}", t.to_lowercase()));
        signals.push(s);
    }
    for c in &r.competitors {
        if prev_competitors.contains(&c.domain) {
            continue;
        }
        let mut s = SignalDraft::new(
            "competitor",
            format!("{} your competitor {} on their site", if c.how == "link" { "Links to" } else { "Names" }, c.domain),
            json!({ "competitor": c.domain, "how": c.how, "evidence": c.evidence, "verification": "observed" }),
        );
        s.reason = Some(format!("Mentions competitor {}", c.domain));
        observed(&mut s, if first { 0.45 } else { 0.6 }, Some(c.url.clone()), format!("competitor:{}", c.domain));
        signals.push(s);
    }
    let mut competitors: Vec<String> = Vec::new();
    for d in prev_competitors.into_iter().chain(r.competitors.iter().map(|c| c.domain.clone())) {
        if !competitors.contains(&d) {
            competitors.push(d);
        }
    }
    competitors.truncate(20);
    let state = json!({
        "certs": r.certifications.iter().map(|c| c.name.clone()).collect::<Vec<_>>(),
        "security_txt": r.security_txt.is_some(),
        "consent": r.consent_tools,
        "competitors": competitors,
        "at": at,
    });
    (signals, state)
}

/// JavaScript truthiness of a stored value.
fn is_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `s.toLowerCase().replace(/[^a-z0-9]+/g, "")`.
fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

/// competitorToolSignals: a competitor's product in the company's detected stack (tools as `{name, vendor}`).
pub fn competitor_tool_signals(tools: &[Value], competitors: &[Competitor], at: &str) -> Vec<SignalDraft> {
    let mut out: Vec<SignalDraft> = Vec::new();
    for c in competitors {
        let key = norm(&c.name);
        if len16(&key) < 4 {
            continue;
        }
        let Some(t) = tools.iter().find(|x| norm(x["name"].as_str().unwrap_or_default()).starts_with(&key) || x["vendor"].as_str().filter(|v| !v.is_empty()).is_some_and(|v| norm(v).starts_with(&key))) else { continue };
        let name = t["name"].as_str().unwrap_or_default();
        let id = if c.domain.is_empty() { c.name.clone() } else { c.domain.clone() };
        let mut s = SignalDraft::new("competitor", format!("Uses {name}, from your competitor {id}"), json!({ "competitor": id, "tool": name, "how": "stack", "verification": "observed" }));
        s.reason = Some(format!("Uses competitor's {name}"));
        s.strength = Some(0.65);
        s.event_at = Some(at.to_string());
        s.source = Some("website".into());
        s.dedupe_key = Some(format!("competitor_tool:{id}:{}", norm(name)));
        out.push(s);
    }
    out
}

// ---------------------------------------------------------------- the detector

/// intent-watch.ts's compliance entry: the site's reading compared with the last one, and competitors' products in
/// the company's stack (read only when the workspace has competitors).
pub async fn detect(db: &Db, http: &dyn Http, t: &Target, competitors: &[Value], sleep: &Sleep, now: f64) -> Result<DetectResult, String> {
    let comps: Vec<Competitor> = competitors.iter().map(Competitor::from_json).collect();
    let reading = read_compliance(http, t.website.as_deref().unwrap_or_default(), &comps, sleep).await?;
    let prev = t.state["certs"].is_array().then_some(&t.state);
    let at = iso(now);
    let (mut signals, state) = compliance_signals(&reading, prev, &at);
    if !comps.is_empty() {
        let q = db.as_service().await.map_err(|e| e.message)?;
        let tools = q
            .query("select name, vendor from public.company_tools where company_id = $1 and workspace_id = $2 and removed_at is null", &[json!(t.company_id), json!(t.workspace_id)])
            .await
            .map_err(|e| e.message)?;
        signals.extend(competitor_tool_signals(&tools, &comps, &at));
    }
    Ok(DetectResult { signals, state: Some(state), ..Default::default() })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::super::intent_watch::{run_intent_watch, Deps};
    use super::*;
    use crate::tasks::http::fake::FakeHttp;
    use crate::tasks::http::{HttpRequest, HttpResponse};
    use crate::tasks::testkit::{workspace, Kit};

    const HOME: &str = r#"<html><head><script>var x = "SOC 1";</script></head><body>
        <p>We are ISO/IEC 27001 certified &amp; hold Cyber Essentials Plus.</p>
        <p>Teams switching from Hubspot love us.</p>
        <a href="/security#top">Security</a> <a href="/trust">Trust</a> <a href="/compliance">Compliance</a>
        <a href="https://www.rival.example/pricing">Compare with Rival</a>
        <script src="https://consent.cookiebot.com/uc.js"></script></body></html>"#;

    fn site(r: &HttpRequest) -> (u16, &'static str, String) {
        match r.url.as_str() {
            "https://acme.example/" => (200, "text/html", HOME.into()),
            "https://acme.example/security" => (200, "text/html; charset=utf-8", "<html><body>Our platform is SOC 2 Type II audited and ISO 27001 certified.</body></html>".into()),
            "https://acme.example/trust" => (200, "text/html", "<html><body>PCI-DSS level 1</body></html>".into()),
            "https://acme.example/.well-known/security.txt" => (200, "text/plain", "Contact: mailto:security@acme.example\nExpires: 2027-01-01T00:00:00Z\n".into()),
            _ => (404, "text/plain", String::new()),
        }
    }

    fn fake() -> Arc<FakeHttp> {
        let http = FakeHttp::new(|r: &HttpRequest| {
            let (status, ct, body) = site(r);
            Ok(HttpResponse { status, headers: vec![("Content-Type".into(), ct.into())], body: body.into_bytes() })
        });
        http.resolve("acme.example", &["93.184.216.34"]);
        http
    }

    fn comps() -> Vec<Competitor> {
        vec![Competitor { domain: "rival.example".into(), name: "rival".into() }, Competitor { domain: "".into(), name: "Hubspot".into() }, Competitor { domain: "acme.example".into(), name: "acme".into() }]
    }

    #[test]
    fn the_site_is_read_within_robots_and_a_second_apart() {
        tauri::async_runtime::block_on(async {
            let http = fake();
            let waits = Arc::new(Mutex::new(Vec::new()));
            let w = waits.clone();
            let sleep: Sleep = Arc::new(move |ms| {
                w.lock().unwrap().push(ms);
                Box::pin(async {})
            });
            let r = read_compliance(&*http, "acme.example", &comps(), &sleep).await.unwrap();
            let urls: Vec<String> = http.requests().iter().map(|r| r.url.clone()).collect();
            assert_eq!(urls, vec!["https://acme.example/robots.txt", "https://acme.example/", "https://acme.example/security", "https://acme.example/trust", "https://acme.example/.well-known/security.txt"]);
            assert_eq!(*waits.lock().unwrap(), vec![1_000, 1_000, 1_000]);
            assert_eq!(r.pages_read, 4);
            let names: Vec<&str> = r.certifications.iter().map(|c| c.name.as_str()).collect();
            assert_eq!(names, vec!["ISO 27001", "Cyber Essentials Plus", "SOC 2", "PCI DSS"]);
            assert_eq!(r.certifications[2].url, "https://acme.example/security");
            assert_eq!(r.security_txt.as_deref(), Some("https://acme.example/.well-known/security.txt"));
            assert_eq!(r.consent_tools, vec!["Cookiebot"]);
            let found: Vec<(&str, &str)> = r.competitors.iter().map(|c| (c.domain.as_str(), c.how.as_str())).collect();
            assert_eq!(found, vec![("rival.example", "link"), ("Hubspot", "name")]);

            // First reading: facts recorded once; then a new certification and consent tool are stronger signals.
            let (signals, state) = compliance_signals(&r, None, "2026-11-20T10:00:00.000Z");
            assert_eq!(signals.len(), 6);
            assert_eq!(signals[0].title, "States ISO 27001 on their site");
            assert_eq!(state["certs"], json!(["ISO 27001", "Cyber Essentials Plus", "SOC 2", "PCI DSS"]));
            let prev = json!({ "certs": ["ISO 27001"], "security_txt": false, "consent": [], "competitors": ["rival.example", "Hubspot"], "at": "x" });
            let (signals, _) = compliance_signals(&r, Some(&prev), "2026-11-27T10:00:00.000Z");
            let keys: Vec<String> = signals.iter().map(|s| s.dedupe_key.clone().unwrap()).collect();
            assert_eq!(keys, vec!["cert:cyber essentials plus", "cert:soc 2", "cert:pci dss", "security_txt:2026-11-27", "consent:cookiebot:2026-11-27"]);
            assert_eq!(signals[0].title, "Now states Cyber Essentials Plus on their site");
        });
    }

    #[test]
    fn robots_and_other_sites_are_respected() {
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::new(|r: &HttpRequest| Ok(HttpResponse { status: 200, headers: vec![], body: if r.url.ends_with("robots.txt") { b"User-agent: *\nDisallow: /".to_vec() } else { vec![] } }));
            http.resolve("acme.example", &["93.184.216.34"]);
            let sleep: Sleep = Arc::new(|_| Box::pin(async {}));
            let r = read_compliance(&*http, "https://acme.example", &[], &sleep).await.unwrap();
            assert_eq!(r, ComplianceReading::default());
            assert_eq!(http.requests().len(), 1);
            // A private address is never read.
            let private = FakeHttp::status(200);
            private.resolve("intranet.example", &["10.0.0.1"]);
            assert!(read_compliance(&*private, "intranet.example", &[], &sleep).await.is_err());
        });
    }

    #[test]
    fn competitor_rules() {
        let flat = "Acmex and acme, then Acme!";
        assert_eq!(find_name(flat, "acme").map(|(_, (s, e))| &flat[s..e]), Some("acme"));
        let m = competitor_mentions("We beat hubspot daily", &[], &[Competitor { domain: "".into(), name: "Hubspot".into() }], "x.example");
        assert!(m.is_empty(), "a lowercase word isn't the brand");
        let tools = vec![json!({ "name": "HubSpot CRM", "vendor": null }), json!({ "name": "Stripe", "vendor": "Stripe, Inc." })];
        let s = competitor_tool_signals(&tools, &[Competitor { domain: "".into(), name: "Hubspot".into() }, Competitor { domain: "x.example".into(), name: "Pay".into() }], "2026-11-20T10:00:00.000Z");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].title, "Uses HubSpot CRM, from your competitor Hubspot");
        assert_eq!(s[0].dedupe_key.as_deref(), Some("competitor_tool:Hubspot:hubspotcrm"));
        assert!(is_security_txt("Contact: https://x", None) && !is_security_txt("Contact: x", Some("text/html")) && !is_security_txt("<html>Contact: x", None));
    }

    #[test]
    fn the_watch_checks_compliance_and_competitors_in_the_stack() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, _) = workspace(&kit, "compliance-watch").await;
            let acme = kit.owner("insert into public.companies (workspace_id, name, website, domain, intent_score) values ($1::uuid, 'Acme', 'https://acme.example', 'acme.example', 40) returning id::text", &[json!(ws)]).await[0]["id"]
                .as_str()
                .unwrap()
                .to_string();
            kit.owner("insert into public.seo_competitors (workspace_id, domain) values ($1::uuid, 'www.rival.example')", &[json!(ws)]).await;
            kit.owner(
                "insert into public.business_profiles (workspace_id, profile) values ($1::uuid, '{\"competitors\": [\"Hubspot\", \"Rival\", \"other-co.example\"]}'::jsonb)
                 on conflict (workspace_id) do update set profile = excluded.profile",
                &[json!(ws)],
            )
            .await;
            kit.owner("insert into public.company_tools (company_id, workspace_id, name, grp, vendor) values ($1::uuid, $2::uuid, 'HubSpot CRM', 'crm', 'HubSpot')", &[json!(acme), json!(ws)]).await;

            {
                let q = kit.db().as_service().await.unwrap();
                let c = workspace_competitors(&q, &ws).await.unwrap();
                assert_eq!(c, vec![json!({ "domain": "www.rival.example", "name": "rival" }), json!({ "domain": "", "name": "Hubspot" }), json!({ "domain": "other-co.example", "name": "other co" })]);
            }

            let http = fake();
            let (ctx, _log) = kit.ctx("intent_watch", http.clone(), &[]);
            let fixed = super::super::date_parse("2026-11-20T10:00:00.000Z").unwrap();
            let deps = Deps { sleep: Arc::new(|_| Box::pin(async {})), now: Arc::new(move || fixed), gaps: Some(0.0), ..Deps::default() };
            run_intent_watch(&ctx, &json!({ "only": ["compliance"] }), deps).await.unwrap();

            let sigs = kit.owner("select kind, dedupe_key from public.company_signals where company_id = $1::uuid order by dedupe_key", &[json!(acme)]).await;
            let keys: Vec<&str> = sigs.iter().map(|s| s["dedupe_key"].as_str().unwrap()).collect();
            assert_eq!(keys, vec!["cert:cyber essentials plus", "cert:iso 27001", "cert:pci dss", "cert:soc 2", "competitor:Hubspot", "competitor:www.rival.example", "competitor_tool:Hubspot:hubspotcrm"], "{sigs:?}");
            let check = kit.owner("select state, error from public.company_intent_checks where company_id = $1::uuid and detector = 'compliance'", &[json!(acme)]).await;
            assert_eq!(check[0]["error"], Value::Null);
            assert_eq!(
                check[0]["state"],
                json!({ "certs": ["ISO 27001", "Cyber Essentials Plus", "SOC 2", "PCI DSS"], "security_txt": true, "consent": ["Cookiebot"], "competitors": ["www.rival.example", "Hubspot"], "at": "2026-11-20T10:00:00.000Z" })
            );
        });
    }
}
