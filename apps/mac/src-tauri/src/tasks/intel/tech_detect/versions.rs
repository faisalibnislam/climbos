//! tech-versions.ts (extractVersions: the versions a page shows reliably) and tech-lifecycle.ts (versionStatus:
//! current, outdated or past its end of life, from the dated table read from the TypeScript source itself).

use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;

use super::fingerprints::{head16, meta_tags, script_srcs};
use crate::js_re;
use crate::tasks::intel::{cut, round};

/// A version a page shows, with what it rests on and how sure the reading is.
#[derive(Debug, Clone, PartialEq)]
pub struct VersionReading {
    pub name: String,
    pub version: String,
    pub evidence: String,
    pub confidence: f64,
}

macro_rules! v {
    () => {
        r"(\d+\.\d+(?:\.\d+){0,2})"
    };
}

fn decode(u: &str) -> String {
    let a = js_re!(r"&amp;").replace_all(u, "&");
    js_re!(r"&#0?38;").replace_all(&a, "&").into_owned()
}

fn ver_param(u: &str) -> Option<String> {
    js_re!(r"[?&]ver=(\d+\.\d+(?:\.\d+){0,2})(?:&|$)").captures(&decode(u)).map(|c| c[1].to_string())
}

fn wp_plugin(slug: &str) -> Option<&'static str> {
    Some(match slug {
        "woocommerce" => "WooCommerce",
        "elementor" => "Elementor",
        "elementor-pro" => "Elementor Pro",
        "contact-form-7" => "Contact Form 7",
        "wordpress-seo" => "Yoast SEO",
        "gravityforms" => "Gravity Forms",
        "wpforms-lite" | "wpforms" => "WPForms",
        "revslider" => "Slider Revolution",
        "jetpack" => "Jetpack",
        "complianz-gdpr" => "Complianz",
        "js_composer" => "wpBakery",
        _ => return None,
    })
}

fn group1(re: &regex::Regex, s: &str) -> Option<String> {
    re.captures(s).map(|c| c[1].to_string())
}

/// extractVersions: every version the page shows reliably, one per technology (the surest reading wins).
pub fn extract_versions(html: &str, headers: &HashMap<String, String>) -> Vec<VersionReading> {
    let html = head16(html, 2_000_000);
    let scripts = script_srcs(html);
    let links: Vec<String> = js_re!(r#"<link\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)"#, i).captures_iter(html).map(|c| c[1].to_string()).collect();
    let meta = meta_tags(html);
    let assets: Vec<&String> = links.iter().chain(&scripts).collect();
    let mut out: Vec<VersionReading> = Vec::new();
    let mut add = |name: &str, version: Option<String>, evidence: &str, confidence: f64| {
        let Some(version) = version.filter(|v| !v.is_empty()) else { return };
        let r = VersionReading { name: name.into(), version, evidence: cut(evidence, 200), confidence };
        match out.iter_mut().find(|x| x.name.to_lowercase() == name.to_lowercase()) {
            Some(prev) if prev.confidence < confidence => *prev = r,
            Some(_) => {}
            None => out.push(r),
        }
    };
    let generators: &[String] = meta.get("generator").map(Vec::as_slice).unwrap_or_default();

    // WordPress
    let mut wp: Option<String> = None;
    for g in generators {
        if let Some(v) = group1(js_re!(concat!("^WordPress ", v!()), i), g) {
            add("WordPress", Some(v.clone()), &format!("meta generator=\"{g}\""), 0.95);
            wp = Some(v);
        }
    }
    let core = assets.iter().find(|u| js_re!(r"\/wp-includes\/(?:css\/dist\/block-library\/style(?:\.min)?\.css|js\/wp-emoji-release\.min\.js)", i).is_match(u) && ver_param(u).is_some());
    if let Some(core) = core {
        if wp.is_none() {
            add("WordPress", ver_param(core), &format!("asset {core}"), 0.8);
        }
    }
    let wp_version = wp.clone().or_else(|| core.and_then(|c| ver_param(c)));

    // WordPress plugins: their own tags first.
    for g in generators {
        let ev = format!("meta generator=\"{g}\"");
        if let Some(v) = group1(js_re!(concat!("^WooCommerce ", v!()), i), g) {
            add("WooCommerce", Some(v), &ev, 0.95);
        }
        if let Some(v) = group1(js_re!(concat!("^Elementor ", v!()), i), g) {
            add("Elementor", Some(v), &ev, 0.95);
        }
        if let Some(v) = group1(js_re!(concat!("Slider Revolution ", v!()), i), g) {
            add("Slider Revolution", Some(v), &ev, 0.9);
        }
    }
    if let Some(c) = js_re!(concat!("optimized with the Yoast SEO(?: Premium)? plugin v", v!()), i).captures(html) {
        add("Yoast SEO", Some(c[1].to_string()), &c[0], 0.9);
    }
    for u in &assets {
        let plugin = js_re!(r"\/wp-content\/plugins\/([a-z0-9_-]+)\/", i).captures(u).and_then(|c| wp_plugin(&c[1].to_lowercase()));
        let Some(plugin) = plugin else { continue };
        let ver = ver_param(u);
        if ver.is_some() && ver != wp_version {
            add(plugin, ver, &format!("asset {u}"), 0.7);
        }
    }

    // jQuery
    for u in &scripts {
        let d = decode(u);
        if js_re!(r"jquery[-.]?(?:migrate|ui|mobile|cookie|validate|form|easing)", i).is_match(&d) {
            continue;
        }
        let file = group1(js_re!(concat!("/jquery-", v!(), r"(?:\.slim)?(?:\.min)?\.js"), i), &d);
        let cdn = group1(js_re!(concat!("/(?:ajax/libs/)?jquery/", v!(), r"/jquery(?:\.slim)?(?:\.min)?\.js"), i), &d).or_else(|| group1(js_re!(concat!("/jquery@", v!(), "/"), i), &d));
        let wp_jq = if js_re!(r"\/wp-includes\/js\/jquery\/jquery(?:\.min)?\.js", i).is_match(&d) { ver_param(&d) } else { None };
        let ev = format!("script {u}");
        if file.is_some() {
            add("jQuery", file, &ev, 0.9);
        } else if cdn.is_some() {
            add("jQuery", cdn, &ev, 0.9);
        } else if wp_jq.is_some() {
            add("jQuery", wp_jq, &ev, 0.85);
        }
    }

    // Bootstrap
    for u in &assets {
        let d = decode(u);
        let m = group1(js_re!(concat!("/bootstrap@", v!(), "/dist/"), i), &d).or_else(|| group1(js_re!(concat!("/(?:twitter-)?bootstrap/", v!(), "/(?:css|js)/bootstrap"), i), &d));
        if m.is_some() {
            add("Bootstrap", m, &format!("asset {u}"), 0.9);
        }
    }
    if let Some(c) = js_re!(concat!("Bootstrap v", v!(), r" \(https?://getbootstrap\.com"), i).captures(html) {
        add("Bootstrap", Some(c[1].to_string()), &c[0], 0.85);
    }

    // PHP and the web server
    let powered = headers.get("x-powered-by").cloned().unwrap_or_default();
    if let Some(v) = group1(js_re!(concat!("PHP/", v!()), i), &powered) {
        add("PHP", Some(v), &format!("header x-powered-by: {powered}"), 0.95);
    }
    let server = headers.get("server").cloned().unwrap_or_default();
    let servers: [(&regex::Regex, &str); 4] = [
        (js_re!(concat!("^Apache/", v!()), i), "Apache"),
        (js_re!(concat!("^nginx/", v!()), i), "Nginx"),
        (js_re!(concat!("^Microsoft-IIS/", v!()), i), "IIS"),
        (js_re!(concat!("^openresty/", v!()), i), "OpenResty"),
    ];
    for (re, name) in servers {
        if let Some(v) = group1(re, &server) {
            add(name, Some(v), &format!("header server: {server}"), 0.95);
        }
    }
    if let Some(v) = group1(js_re!(concat!("PHP/", v!()), i), &server) {
        add("PHP", Some(v), &format!("header server: {server}"), 0.9);
    }

    // Magento: the major version, from markers only one of them has.
    if js_re!(r#"\/static\/(?:version\d+\/)?frontend\/[^"'\s]+\/[a-z]{2}_[A-Z]{2}\/"#).is_match(html) || js_re!(r"data-mage-init=", i).is_match(html) {
        add("Magento", Some("2".into()), "Magento 2 static files (static/…/frontend/…)", 0.8);
    } else if js_re!(r"\/skin\/frontend\/", i).is_match(html) && js_re!(r"\bMage\.Cookies\b|\/js\/mage\/").is_match(html) {
        add("Magento", Some("1".into()), "Magento 1 skin and Mage scripts (skin/frontend/, Mage.Cookies)", 0.8);
    }

    // Drupal and Joomla
    let x_generator = headers.get("x-generator");
    let mut gens: Vec<&str> = generators.iter().map(String::as_str).collect();
    gens.push(x_generator.map_or("", String::as_str));
    for g in gens {
        if let Some(v) = group1(js_re!(r"^Drupal (\d{1,2})(?:\s|$|\()", i), g) {
            let ev = if Some(g) == x_generator.map(String::as_str) { format!("header x-generator: {g}") } else { format!("meta generator=\"{g}\"") };
            add("Drupal", Some(v), &ev, 0.9);
        }
        if let Some(v) = group1(js_re!(concat!("^Joomla!? ", v!()), i), g) {
            add("Joomla", Some(v), &format!("meta generator=\"{g}\""), 0.9);
        }
    }

    // React and Next.js, only when exposed.
    for u in &scripts {
        let d = decode(u);
        let m = group1(js_re!(concat!("/react@", v!(), "/umd/react"), i), &d).or_else(|| group1(js_re!(concat!("/react/", v!(), "/umd/react"), i), &d));
        if m.is_some() {
            add("React", m, &format!("script {u}"), 0.9);
        }
    }
    for g in generators {
        if let Some(v) = group1(js_re!(concat!(r"^Next\.js ", v!()), i), g) {
            add("Next.js", Some(v), &format!("meta generator=\"{g}\""), 0.9);
        }
    }
    if let Some(v) = group1(js_re!(concat!(r"Next\.js ", v!()), i), &powered) {
        add("Next.js", Some(v), &format!("header x-powered-by: {powered}"), 0.9);
    }
    out
}

// ---------------------------------------------------------------- tech-lifecycle.ts

const LIFECYCLE_TS: &str = include_str!("../../../../../../../packages/leads/src/tech-lifecycle.ts");

/// [cycle, end of life ("YYYY-MM-DD", "yes", or None while supported), newest release in the cycle].
type Row = (String, Option<String>, String);

struct Lifecycle {
    as_of: String,
    source: String,
    table: HashMap<String, Vec<Row>>,
}

fn lifecycle() -> &'static Lifecycle {
    static L: OnceLock<Lifecycle> = OnceLock::new();
    L.get_or_init(|| {
        let konst = |name: &str| -> String {
            let re = regex::Regex::new(&format!(r#"export const {name} = "([^"]*)""#)).unwrap();
            re.captures(LIFECYCLE_TS).unwrap_or_else(|| panic!("tech-lifecycle.ts {name}"))[1].to_string()
        };
        let start = LIFECYCLE_TS.find("const TABLE").expect("TABLE");
        let end = start + LIFECYCLE_TS[start..].find("\n};").expect("end of TABLE");
        let mut table = HashMap::new();
        for line in LIFECYCLE_TS[start..end].lines().skip(1) {
            let line = line.trim();
            let Some(rest) = line.strip_prefix('"') else { continue };
            let close = rest.find("\": ").expect("TABLE key");
            let rows: Vec<Value> = serde_json::from_str(rest[close + 3..].trim_end_matches(',')).expect("TABLE rows");
            let rows = rows.iter().map(|r| (r[0].as_str().unwrap().to_string(), r[1].as_str().map(String::from), r[2].as_str().unwrap().to_string())).collect();
            table.insert(rest[..close].to_string(), rows);
        }
        Lifecycle { as_of: konst("LIFECYCLE_AS_OF"), source: konst("LIFECYCLE_SOURCE"), table }
    })
}

/// LIFECYCLE_PRODUCT: climbOS's technology names (lower case) for each product in the table.
fn lifecycle_product(lower: &str) -> Option<&'static str> {
    Some(match lower {
        "wordpress" => "wordpress",
        "php" => "php",
        "jquery" => "jquery",
        "bootstrap" => "bootstrap",
        "magento" => "magento",
        "drupal" => "drupal",
        "joomla" => "joomla",
        "react" => "react",
        "next.js" => "nextjs",
        "nginx" => "nginx",
        "apache" | "apache http server" => "apache-http-server",
        _ => return None,
    })
}

/// Current, outdated or end of life, with how sure, the newest release, the cycle's end of life and why.
#[derive(Debug, Clone, PartialEq)]
pub struct VersionVerdict {
    pub status: &'static str,
    pub confidence: f64,
    pub latest: String,
    pub eol: Option<String>,
    pub why: String,
}

/// `Number.parseInt(x, 10)` (None for NaN).
fn parse_int(x: &str) -> Option<f64> {
    let t = crate::tasks::intel::trim(x);
    let (sign, body) = match t.strip_prefix('-') {
        Some(r) => (-1.0, r),
        None => (1.0, t.strip_prefix('+').unwrap_or(t)),
    };
    let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<f64>().ok().map(|n| n * sign)
    }
}

/// compareVersions: dotted versions numerically ("6.10" > "6.9"); missing parts count as 0.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let pa: Vec<Option<f64>> = a.split(['.', '-']).map(parse_int).collect();
    let pb: Vec<Option<f64>> = b.split(['.', '-']).map(parse_int).collect();
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).copied().flatten().unwrap_or(0.0);
        let y = pb.get(i).copied().flatten().unwrap_or(0.0);
        if x != y {
            return if x < y { Ordering::Less } else { Ordering::Greater };
        }
    }
    Ordering::Equal
}

/// versionStatus: current, outdated or end of life for a version read with the given confidence, on the day of
/// `now_ms`; `None` when the table doesn't know the technology or the version is too vague to say.
pub fn version_status(name: &str, version: &str, confidence: f64, now_ms: f64) -> Option<VersionVerdict> {
    let l = lifecycle();
    let rows = lifecycle_product(&name.to_lowercase()).and_then(|p| l.table.get(p))?;
    let v = js_re!(r"^\d+(?:\.\d+)*").find(version).map_or("", |m| m.as_str());
    if rows.is_empty() || v.is_empty() {
        return None;
    }
    let today = cut(&crate::tasks::js::iso(now_ms), 10);
    let ended = |r: &Row| r.1.as_deref() == Some("yes") || r.1.as_deref().is_some_and(|d| d <= today.as_str());
    let exact: Vec<usize> = (0..rows.len()).filter(|&i| v == rows[i].0 || v.starts_with(&format!("{}.", rows[i].0))).collect();
    let vague: Vec<usize> = if exact.is_empty() { (0..rows.len()).filter(|&i| rows[i].0.starts_with(&format!("{v}."))).collect() } else { Vec::new() };
    let matched: Vec<usize> = if exact.is_empty() { vague } else { exact[..1].to_vec() };
    if matched.is_empty() {
        return None;
    }
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by(|&a, &b| compare_versions(&rows[b].0, &rows[a].0));
    let newest = order[0];
    let latest = rows[newest].2.clone();
    let as_of = format!("({}, {})", l.source, l.as_of);
    let conf = round(confidence * if exact.is_empty() { 0.8 } else { 1.0 } * 100.0) / 100.0;
    let eol_of = |r: &Row| if r.1.as_deref() == Some("yes") { None } else { r.1.clone() };
    if matched.iter().all(|&i| ended(&rows[i])) {
        let mut dates: Vec<&str> = matched.iter().filter_map(|&i| rows[i].1.as_deref()).filter(|d| *d != "yes").collect();
        dates.sort_by(|a, b| crate::tasks::intel::cmp16(a, b));
        let eol = dates.last().map(|d| d.to_string());
        let when = eol.as_ref().map(|d| format!(" ({d})")).unwrap_or_default();
        return Some(VersionVerdict { status: "eol", confidence: conf, latest, eol, why: format!("{name} {version} is past its end of life{when} {as_of}") });
    }
    if !matched.contains(&newest) {
        return Some(VersionVerdict { status: "outdated", confidence: conf, eol: eol_of(&rows[matched[0]]), why: format!("{name} {version} is behind the newest release, {latest} {as_of}"), latest });
    }
    let &row_i = exact.first()?;
    let row = &rows[row_i];
    if v.split('.').count() > row.0.split('.').count() && compare_versions(v, &row.2) == Ordering::Less {
        return Some(VersionVerdict { status: "outdated", confidence: conf, eol: eol_of(row), why: format!("{name} {version} is behind the newest release, {latest} {as_of}"), latest });
    }
    Some(VersionVerdict { status: "current", confidence: conf, eol: eol_of(row), why: format!("{name} {version} is the newest release line {as_of}"), latest })
}
