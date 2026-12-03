//! fingerprints.ts: webappanalyzer's fingerprints (https://github.com/enthec/webappanalyzer, GPL-3.0) read from
//! their JSON (packages/leads/data/webappanalyzer/technologies.json, embedded at build time), with the required
//! text of each pattern (requiredText), the page's trigram index (textIndex), the page's parts (pageParts), one
//! rule's match (matchRule) and implies/requires/excludes (fingerprint). Regular expressions compile on first use.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::OnceLock;

use serde::de::{Deserialize, Deserializer, MapAccess, Visitor};
use serde_json::Value;

use super::jsre::{compile_js, JsRe};
use crate::tasks::intel::{cut, len16, trim};

/// How much of a page the fingerprints read (some patterns are slow on huge pages).
pub const MAX_FINGERPRINT_HTML: usize = 600_000;
const MAX_INLINE: usize = 300_000;
/// How much of a page the index covers (climbOS's own rules read this much).
pub const MAX_INDEXED_HTML: usize = 2_000_000;

/// `s.slice(0, n)` (UTF-16 units) as a borrowed prefix (a split surrogate pair is dropped whole).
pub fn head16(s: &str, n: usize) -> &str {
    if s.len() <= n {
        return s;
    }
    let mut units = 0;
    for (i, ch) in s.char_indices() {
        let w = ch.len_utf16();
        if units + w > n {
            return &s[..i];
        }
        units += w;
    }
    s
}

// ---------------------------------------------------------------- patterns

/// A pattern: its source without Wappalyzer's tags, the text a match needs, the version template and confidence.
pub struct Pattern {
    pub src: String,
    pub need: Option<Vec<Vec<String>>>,
    pub version: Option<String>,
    pub weight: f64,
    re: OnceLock<Option<JsRe>>,
}

impl Pattern {
    /// The pattern compiled (case-insensitive), or `None` when it can't be.
    pub fn compiled(&self) -> Option<&JsRe> {
        self.re.get_or_init(|| compile_js(&self.src, true)).as_ref()
    }
}

/// parsePattern: splits a Wappalyzer pattern into its expression and tags ("\;version:\1", "\;confidence:50").
pub fn parse_pattern(raw: &str) -> Pattern {
    let mut parts = raw.split("\\;");
    let src = parts.next().unwrap_or("").to_string();
    let mut version = None;
    let mut weight = 1.0;
    for t in parts {
        let Some(i) = t.find(':') else { continue };
        let k = trim(&t[..i]);
        let v = &t[i + 1..];
        if k == "version" && !v.is_empty() {
            version = Some(v.to_string());
        } else if k == "confidence" && crate::js_re!(r"^\d{1,3}$").is_match(trim(v)) {
            weight = (trim(v).parse::<f64>().unwrap_or(0.0) / 100.0).clamp(0.0, 1.0);
        }
    }
    Pattern { need: required_text(&src), src, version, weight, re: OnceLock::new() }
}

/// compilePattern: a Wappalyzer pattern as a regular expression (`None` when it doesn't compile).
pub fn compile_pattern(raw: &str) -> Option<JsRe> {
    compile_js(raw.split("\\;").next().unwrap_or(""), true)
}

// ---------------------------------------------------------------- required text (requiredText)

const ESCAPED_LITERAL: &str = "./\\-[]{}()*+?^$|:;,'\"=#&%!@~`<> _";

enum Kind {
    Lit(String, bool),
    Other,
    Group(Vec<Vec<Item>>),
}

struct Item {
    kind: Kind,
    opt: bool,
}

fn index_of(c: &[char], ch: char, from: usize) -> Option<usize> {
    c.iter().skip(from).position(|x| *x == ch).map(|p| p + from)
}

fn starts(c: &[char], i: usize, s: &str) -> bool {
    s.chars().enumerate().all(|(k, x)| c.get(i + k) == Some(&x))
}

/// `/^\?<[A-Za-z_]\w*>/`'s length at `c[i]`.
fn named_len(c: &[char], i: usize) -> Option<usize> {
    if !starts(c, i, "?<") || !c.get(i + 2).is_some_and(|x| x.is_ascii_alphabetic() || *x == '_') {
        return None;
    }
    let mut j = i + 3;
    while c.get(j).is_some_and(|x| x.is_ascii_alphanumeric() || *x == '_') {
        j += 1;
    }
    (c.get(j) == Some(&'>')).then_some(j + 1 - i)
}

/// `/^\{(\d*)(,?)(\d*)\}/` at `c[i]`: its length and the first number's text.
fn brace(c: &[char], i: usize) -> Option<(usize, String)> {
    let mut j = i + 1;
    let s = j;
    while c.get(j).is_some_and(|x| x.is_ascii_digit()) {
        j += 1;
    }
    let first: String = c[s..j].iter().collect();
    if c.get(j) == Some(&',') {
        j += 1;
    }
    while c.get(j).is_some_and(|x| x.is_ascii_digit()) {
        j += 1;
    }
    (c.get(j) == Some(&'}')).then(|| (j + 1 - i, first))
}

fn parse_alts(c: &[char], at: &mut usize) -> Vec<Vec<Item>> {
    let mut alts: Vec<Vec<Item>> = vec![Vec::new()];
    while *at < c.len() {
        let ch = c[*at];
        if ch == ')' {
            break;
        }
        *at += 1;
        if ch == '|' {
            alts.push(Vec::new());
            continue;
        }
        let mut item;
        if ch == '\\' {
            let Some(&next) = c.get(*at) else { break };
            *at += 1;
            item = if ESCAPED_LITERAL.contains(next) { Item { kind: Kind::Lit(next.to_lowercase().collect(), false), opt: false } } else { Item { kind: Kind::Other, opt: false } };
            if next == 'x' {
                *at += 2;
            } else if next == 'u' {
                if c.get(*at) == Some(&'{') {
                    *at = index_of(c, '}', *at).map_or(c.len(), |p| p + 1);
                } else {
                    *at += 4;
                }
            } else if (next == 'p' || next == 'P') && c.get(*at) == Some(&'{') {
                *at = index_of(c, '}', *at).map_or(c.len(), |p| p + 1);
            }
        } else if ch == '[' {
            while *at < c.len() && c[*at] != ']' {
                *at += if c[*at] == '\\' { 2 } else { 1 };
            }
            *at += 1;
            item = Item { kind: Kind::Other, opt: false };
        } else if ch == '(' {
            let look = starts(c, *at, "?=") || starts(c, *at, "?!") || starts(c, *at, "?<=") || starts(c, *at, "?<!");
            if c.get(*at) == Some(&'?') {
                *at += match named_len(c, *at) {
                    Some(n) => n,
                    None if look && c.get(*at + 1) == Some(&'<') => 3,
                    None => 2,
                };
            }
            let inner = parse_alts(c, at);
            *at += 1;
            item = if look { Item { kind: Kind::Other, opt: true } } else { Item { kind: Kind::Group(inner), opt: false } };
        } else if ch == '.' || ch == '^' || ch == '$' {
            item = Item { kind: Kind::Other, opt: false };
        } else {
            item = Item { kind: Kind::Lit(ch.to_lowercase().collect(), false), opt: false };
        }
        let q = c.get(*at).copied();
        match q {
            Some('?') | Some('*') => {
                item.opt = true;
                *at += 1;
            }
            Some('+') => {
                if let Kind::Lit(_, rep) = &mut item.kind {
                    *rep = true;
                }
                *at += 1;
            }
            Some('{') => {
                if let Some((len, first)) = brace(c, *at) {
                    if first.is_empty() || first == "0" {
                        item.opt = true;
                    } else if let Kind::Lit(_, rep) = &mut item.kind {
                        *rep = true;
                    }
                    *at += len;
                }
            }
            _ => {}
        }
        if c.get(*at) == Some(&'?') && matches!(q, Some('?') | Some('*') | Some('+') | Some('{')) {
            *at += 1;
        }
        alts.last_mut().unwrap().push(item);
    }
    alts
}

fn min_len(clause: &[String]) -> usize {
    clause.iter().map(|x| len16(x)).min().unwrap_or(usize::MAX)
}

/// The clauses sorted most selective first (the longest shortest choice), as the TypeScript's stable sort.
fn by_selectivity(clauses: &[Vec<String>]) -> Vec<Vec<String>> {
    let mut v = clauses.to_vec();
    v.sort_by_key(|c| std::cmp::Reverse(min_len(c)));
    v
}

fn best_of(clauses: &[Vec<String>]) -> Option<Vec<String>> {
    by_selectivity(clauses).into_iter().next()
}

fn uniq(list: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    list.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

fn union_of(alts: &[Vec<Item>]) -> Option<Vec<String>> {
    let best: Vec<Option<Vec<String>>> = alts.iter().map(|a| best_of(&seq_clauses(a))).collect();
    if best.iter().all(Option::is_some) {
        Some(uniq(best.into_iter().flatten().flatten()))
    } else {
        None
    }
}

fn seq_clauses(items: &[Item]) -> Vec<Vec<String>> {
    let mut out: Vec<Vec<String>> = Vec::new();
    let mut run = String::new();
    fn end(run: &mut String, out: &mut Vec<Vec<String>>) {
        if len16(run) >= 3 {
            out.push(vec![std::mem::take(run)]);
        }
        run.clear();
    }
    for it in items {
        if it.opt || matches!(it.kind, Kind::Other) {
            end(&mut run, &mut out);
            continue;
        }
        match &it.kind {
            Kind::Lit(ch, rep) => {
                run.push_str(ch);
                if *rep {
                    end(&mut run, &mut out);
                }
            }
            Kind::Group(alts) => {
                end(&mut run, &mut out);
                if alts.len() == 1 {
                    out.extend(seq_clauses(&alts[0]));
                } else if let Some(u) = union_of(alts) {
                    out.push(u);
                }
            }
            Kind::Other => {}
        }
    }
    end(&mut run, &mut out);
    out
}

/// requiredText: the lower-case text any match must contain (up to three clauses, each satisfied by any one of
/// its strings), or `None` when nothing could be found.
pub fn required_text(src: &str) -> Option<Vec<Vec<String>>> {
    let c: Vec<char> = src.chars().collect();
    let alts = parse_alts(&c, &mut 0);
    let clauses = if alts.len() == 1 { seq_clauses(&alts[0]) } else { union_of(&alts).map(|u| vec![u]).unwrap_or_default() };
    let mut picked = by_selectivity(&clauses);
    picked.truncate(3);
    (!picked.is_empty()).then_some(picked)
}

// ---------------------------------------------------------------- the page index (textIndex)

/// A lower-cased text with a bitmap of its three-character sequences (16M bits), so most strings a page doesn't
/// contain are ruled out without scanning it. Characters past Latin-1 share one slot (still a sound test).
pub struct TextIndex {
    pub lower: String,
    grams: Vec<u8>,
}

fn gram(a: u16, b: u16, c: u16) -> usize {
    ((a.min(255) as usize) << 16) | ((b.min(255) as usize) << 8) | c.min(255) as usize
}

/// textIndex.
pub fn text_index(lower: String) -> TextIndex {
    let mut grams = vec![0u8; 1 << 21];
    let mut it = lower.encode_utf16();
    if let (Some(mut a), Some(mut b)) = (it.next(), it.next()) {
        for c in it {
            let g = gram(a, b, c);
            grams[g >> 3] |= 1 << (g & 7);
            a = b;
            b = c;
        }
    }
    TextIndex { lower, grams }
}

/// indexHas: whether the indexed text contains a (lower-case) string.
pub fn index_has(ix: &TextIndex, s: &str) -> bool {
    let mut it = s.encode_utf16();
    if let (Some(mut a), Some(mut b)) = (it.next(), it.next()) {
        for c in it {
            let g = gram(a, b, c);
            if ix.grams[g >> 3] & (1 << (g & 7)) == 0 {
                return false;
            }
            a = b;
            b = c;
        }
    }
    ix.lower.contains(s)
}

/// What hasRequired tests against: a lower-cased text or an index.
pub enum Text<'a> {
    Str(&'a str),
    Index(&'a TextIndex),
}

/// hasRequired: whether a text holds everything a pattern needs.
pub fn has_required(need: &Option<Vec<Vec<String>>>, text: &Text) -> bool {
    let Some(need) = need else { return true };
    match text {
        Text::Str(s) => need.iter().all(|c| c.iter().any(|x| s.contains(x.as_str()))),
        Text::Index(ix) => need.iter().all(|c| c.iter().any(|x| index_has(ix, x))),
    }
}

// ---------------------------------------------------------------- rules (buildFingerprints)

/// webappanalyzer category ids per climbOS group (CATEGORY_GROUP).
fn category_group(c: i64) -> Option<&'static str> {
    Some(match c {
        53 => "crm",
        6 | 108 => "ecommerce",
        72 | 93 | 104 => "booking",
        10 => "analytics",
        36 | 77 => "ads",
        32 | 75 => "email",
        52 => "chat",
        62 | 63 | 88 => "hosting",
        1 | 11 | 51 => "cms",
        41 | 91 => "payments",
        31 => "cdn",
        16 => "security",
        67 => "consent",
        _ => return None,
    })
}

const GROUP_ORDER: [&str; 15] = ["crm", "ecommerce", "booking", "analytics", "ads", "email", "chat", "hosting", "cms", "payments", "cdn", "security", "consent", "support", "other"];

/// groupsFor: the climbOS groups for a technology's categories, main group first ("other" when none applies).
pub fn groups_for(cats: &[i64], explicit: &[String]) -> Vec<&'static str> {
    let mut set: HashSet<&'static str> = HashSet::new();
    for g in explicit {
        if let Some(x) = GROUP_ORDER.iter().find(|x| **x == g) {
            set.insert(x);
        }
    }
    if explicit.is_empty() {
        for c in cats {
            if let Some(g) = category_group(*c) {
                set.insert(g);
            }
        }
    }
    let out: Vec<&'static str> = GROUP_ORDER.iter().copied().filter(|g| set.contains(g)).collect();
    if out.is_empty() {
        vec!["other"]
    } else {
        out
    }
}

/// One webappanalyzer technology's rules.
pub struct Rule {
    pub name: String,
    pub cats: Vec<i64>,
    pub groups: Vec<&'static str>,
    pub category: Option<String>,
    pub html: Vec<Pattern>,
    pub script_src: Vec<Pattern>,
    pub scripts: Vec<Pattern>,
    pub url: Vec<Pattern>,
    pub meta: Vec<(String, Pattern)>,
    pub headers: Vec<(String, Pattern)>,
    pub cookies: Vec<(String, Pattern)>,
    pub js: Vec<String>,
    pub implies: Vec<(String, f64)>,
    pub excludes: Vec<String>,
    pub requires: Vec<String>,
    pub requires_category: Vec<i64>,
}

impl Rule {
    /// Whether it has any pattern a page can show (ruleCounts' "readable").
    pub fn readable(&self) -> bool {
        !(self.html.is_empty() && self.script_src.is_empty() && self.scripts.is_empty() && self.url.is_empty() && self.meta.is_empty() && self.headers.is_empty() && self.cookies.is_empty() && self.js.is_empty())
    }

    /// Every pattern of the rule (for counting the ones that don't compile).
    pub fn patterns(&self) -> impl Iterator<Item = &Pattern> {
        self.html.iter().chain(&self.script_src).chain(&self.scripts).chain(&self.url).chain(self.meta.iter().chain(&self.headers).chain(&self.cookies).map(|(_, p)| p))
    }
}

/// A rule set with its lookups by name.
pub struct RuleSet {
    pub rules: Vec<Rule>,
    pub by_name: HashMap<String, usize>,
    /// canonicalTool(name) in lower case → the last rule with it.
    pub by_canonical: HashMap<String, usize>,
}

/// A JSON object read in its own key order (serde_json's map sorts keys; Object.entries doesn't).
struct Ordered<T>(Vec<(String, T)>);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Ordered<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for V<T> {
            type Value = Ordered<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some((k, v)) = m.next_entry::<String, T>()? {
                    out.push((k, v));
                }
                Ok(Ordered(out))
            }
        }
        d.deserialize_map(V(std::marker::PhantomData))
    }
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct RawTech {
    cats: Option<Value>,
    groups: Option<Value>,
    html: Option<Value>,
    #[serde(rename = "scriptSrc")]
    script_src: Option<Value>,
    scripts: Option<Value>,
    url: Option<Value>,
    meta: Option<Ordered<Value>>,
    headers: Option<Ordered<Value>>,
    cookies: Option<Ordered<Value>>,
    js: Option<Ordered<Value>>,
    implies: Option<Value>,
    excludes: Option<Value>,
    requires: Option<Value>,
    #[serde(rename = "requiresCategory")]
    requires_category: Option<Value>,
}

#[derive(serde::Deserialize)]
struct RawData {
    #[serde(default)]
    categories: HashMap<String, Value>,
    technologies: Ordered<RawTech>,
}

fn ints(v: &Option<Value>) -> Vec<i64> {
    v.as_ref().and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)).collect()).unwrap_or_default()
}

fn str_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        other => other.to_string(),
    }
}

/// `list`: a pattern list (a string or an array of strings).
fn list(v: &Option<Value>) -> Vec<Pattern> {
    match v {
        Some(Value::String(s)) => vec![parse_pattern(s)],
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(parse_pattern).collect(),
        _ => Vec::new(),
    }
}

/// `pairs`: name → pattern, names lower-cased, skipping the given names.
fn pairs(v: &Option<Ordered<Value>>, skip: &[&str]) -> Vec<(String, Pattern)> {
    let Some(Ordered(entries)) = v else { return Vec::new() };
    entries.iter().filter(|(k, _)| !skip.contains(&k.to_lowercase().as_str())).map(|(k, p)| (k.to_lowercase(), parse_pattern(&str_of(p)))).collect()
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `implies`/`excludes`/`requires`: an array, or one (truthy) value.
fn names(v: &Option<Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a.iter().map(str_of).collect(),
        Some(x) if truthy(x) => vec![str_of(x)],
        _ => Vec::new(),
    }
}

/// jsReadable: a dotted path, or a single name of at least five characters.
fn js_readable(key: &str) -> bool {
    crate::js_re!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").is_match(key) && (key.contains('.') || len16(key) >= 5)
}

/// Headers that only list domains a site allows (a security policy), not tools it runs.
const WEAK_HEADERS: [&str; 3] = ["content-security-policy", "content-security-policy-report-only", "link"];

/// buildFingerprints: the rules from a data file's JSON text.
pub fn build_rules(json: &str) -> Result<RuleSet, String> {
    let data: RawData = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let mut rules = Vec::with_capacity(data.technologies.0.len());
    for (name, t) in data.technologies.0 {
        let ids = ints(&t.cats);
        let explicit = t.groups.as_ref().map(crate::tasks::intel::strings).unwrap_or_default();
        let category = ids.first().and_then(|id| data.categories.get(&id.to_string())).and_then(|c| match c {
            Value::String(s) if !s.is_empty() => Some(s.clone()),
            _ => None,
        });
        let pat_names = |v: &Option<Value>| names(v).into_iter().map(|x| parse_pattern(&x).src).collect::<Vec<_>>();
        rules.push(Rule {
            groups: groups_for(&ids, &explicit),
            cats: ids,
            category,
            html: list(&t.html),
            script_src: list(&t.script_src),
            scripts: list(&t.scripts),
            url: list(&t.url),
            meta: pairs(&t.meta, &[]),
            headers: pairs(&t.headers, &WEAK_HEADERS),
            cookies: pairs(&t.cookies, &[]),
            js: t.js.map(|Ordered(e)| e.into_iter().map(|(k, _)| k).filter(|k| js_readable(k)).collect()).unwrap_or_default(),
            implies: names(&t.implies)
                .into_iter()
                .map(|x| {
                    let p = parse_pattern(&x);
                    (p.src, p.weight)
                })
                .collect(),
            excludes: pat_names(&t.excludes),
            requires: pat_names(&t.requires),
            requires_category: ints(&t.requires_category),
            name,
        });
    }
    let mut by_name = HashMap::new();
    let mut by_canonical = HashMap::new();
    for (i, r) in rules.iter().enumerate() {
        by_name.insert(r.name.clone(), i);
        by_canonical.insert(super::super::tools::canonical_tool(&r.name).to_lowercase(), i);
    }
    Ok(RuleSet { rules, by_name, by_canonical })
}

/// The bundled webappanalyzer rules, built once.
pub fn bundled() -> &'static RuleSet {
    static R: OnceLock<RuleSet> = OnceLock::new();
    R.get_or_init(|| build_rules(include_str!("../../../../../../../packages/leads/data/webappanalyzer/technologies.json")).expect("webappanalyzer technologies.json"))
}

// ---------------------------------------------------------------- the page (pageParts)

/// The parts of a page the rules read.
pub struct PageParts<'a> {
    pub page: &'a str,
    pub index: &'a TextIndex,
    pub url: String,
    pub script_src: Vec<String>,
    pub script_src_lower: String,
    pub inline: String,
    pub meta: HashMap<String, Vec<String>>,
    pub headers: HashMap<String, String>,
    pub cookies: HashMap<String, String>,
    pub paths: HashSet<String>,
    pub defined: HashSet<String>,
}

/// `<script src=…>` URLs.
pub fn script_srcs(page: &str) -> Vec<String> {
    crate::js_re!(r#"<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)"#, i).captures_iter(page).map(|c| c[1].to_string()).collect()
}

/// `<meta>` tags by name/property/http-equiv (lower case) → their contents, in order.
pub fn meta_tags(page: &str) -> HashMap<String, Vec<String>> {
    let mut meta: HashMap<String, Vec<String>> = HashMap::new();
    for m in crate::js_re!(r"<meta\b[^>]*>", i).find_iter(page) {
        let tag = m.as_str();
        let key = crate::js_re!(r#"\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']"#, i).captures(tag).map(|c| c[1].to_lowercase());
        let content = crate::js_re!(r#"\bcontent\s*=\s*["']([^"']*)["']"#, i).captures(tag).map(|c| c[1].to_string());
        if let (Some(k), Some(v)) = (key, content) {
            meta.entry(k).or_default().push(v);
        }
    }
    meta
}

/// The inline scripts' text: `/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi`, joined with newlines.
fn inline_scripts(page: &str) -> String {
    let open = crate::js_re!(r"<script\b([^>]*)>", i);
    let close = crate::js_re!(r"</script>", i);
    let has_src = crate::js_re!(r"\bsrc\s*=", i);
    let mut out: Vec<&str> = Vec::new();
    let mut at = 0;
    while let Some(c) = open.captures_at(page, at) {
        let whole = c.get(0).unwrap();
        // The lookahead reads the tag up to its first ">" (which is where [^>]* stops).
        if has_src.is_match(&c[1]) {
            at = whole.start() + 1;
            continue;
        }
        let Some(end) = close.find_at(page, whole.end()) else { break };
        out.push(&page[whole.end()..end.start()]);
        at = end.end();
    }
    out.join("\n")
}

/// pageParts.
pub fn page_parts<'a>(html: &'a str, headers: &HashMap<String, String>, url: &str, index: &'a TextIndex) -> PageParts<'a> {
    let page = head16(html, MAX_FINGERPRINT_HTML);
    let script_src = script_srcs(page);
    let inline = cut(&inline_scripts(page), MAX_INLINE);
    let meta = meta_tags(page);
    let mut cookies = HashMap::new();
    if let Some(sc) = headers.get("set-cookie") {
        for c in crate::js_re!(r"(?:^|,\s*)([^=;,\s]+)=([^;,]*)").captures_iter(sc) {
            cookies.insert(c[1].to_lowercase(), c[2].to_string());
        }
    }
    let mut paths = HashSet::new();
    for m in crate::js_re!(r"[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+").find_iter(&inline) {
        let parts: Vec<&str> = m.as_str().split('.').collect();
        for i in 2..=parts.len() {
            paths.insert(parts[..i].join("."));
        }
    }
    let mut defined = HashSet::new();
    for c in crate::js_re!(r"(?:\bwindow\.|\bself\.|\bvar\s+|\blet\s+|\bconst\s+)([A-Za-z_$][\w$]*)\s*=[^=]").captures_iter(&inline) {
        defined.insert(c[1].to_string());
    }
    let script_src_lower = script_src.join("\n").to_lowercase();
    PageParts { page, index, url: url.to_string(), script_src, script_src_lower, inline, meta, headers: headers.clone(), cookies, paths, defined }
}

// ---------------------------------------------------------------- matching (matchRule, fingerprint)

/// versionFrom: a version from a match and a Wappalyzer template ("\1", "\1?\1:2.x"); `None` unless it looks like
/// a version.
pub fn version_from(template: Option<&str>, m: &[Option<String>]) -> Option<String> {
    let template = template?;
    let group = |n: &str| -> String { n.parse::<usize>().ok().and_then(|i| m.get(i).cloned().flatten()).unwrap_or_default() };
    let out = crate::js_re!(r"\\(\d)\?([^:]*):(.*)$").replacen(template, 1, |c: &regex::Captures| if group(&c[1]).is_empty() { c[3].to_string() } else { c[2].to_string() });
    let out = crate::js_re!(r"\\(\d)").replace_all(&out, |c: &regex::Captures| group(&c[1]));
    let out = trim(&out);
    (crate::js_re!(r"^\d+(?:\.\d+){0,3}(?:[-.]?[a-z0-9]+)?$", i).is_match(out) && len16(out) <= 30).then(|| out.to_string())
}

/// What one rule matched.
#[derive(Debug, Clone)]
pub struct Hit {
    pub evidence: String,
    pub confidence: f64,
    pub version: Option<String>,
}

fn test(p: &Pattern, text: &str, filter: Option<&TextIndex>) -> Option<Vec<Option<String>>> {
    if let Some(ix) = filter {
        if !has_required(&p.need, &Text::Index(ix)) {
            return None;
        }
    }
    p.compiled()?.exec(text)
}

fn take(hit: &mut Option<Hit>, evidence: impl FnOnce() -> String, base: f64, pat: &Pattern, m: &[Option<String>]) {
    let version = version_from(pat.version.as_deref(), m);
    match hit {
        None => *hit = Some(Hit { evidence: evidence(), confidence: base * pat.weight, version }),
        Some(h) if h.version.is_none() && version.is_some() => h.version = version,
        _ => {}
    }
}

fn m0(m: &[Option<String>]) -> &str {
    m.first().and_then(|x| x.as_deref()).unwrap_or("")
}

/// matchRule: what one rule matched on the page, or `None`.
pub fn match_rule(r: &Rule, p: &PageParts) -> Option<Hit> {
    let mut hit: Option<Hit> = None;
    for pat in &r.script_src {
        if !has_required(&pat.need, &Text::Str(&p.script_src_lower)) {
            continue;
        }
        for s in &p.script_src {
            if let Some(m) = test(pat, s, None) {
                take(&mut hit, || format!("script {}", cut(s, 200)), 0.85, pat, &m);
                break;
            }
        }
        if hit.as_ref().is_some_and(|h| h.version.is_some()) {
            return hit;
        }
    }
    for pat in &r.html {
        if let Some(m) = test(pat, p.page, Some(p.index)) {
            take(&mut hit, || format!("page contains {}", cut(m0(&m), 120)), 0.7, pat, &m);
        }
    }
    if !p.inline.is_empty() {
        for pat in &r.scripts {
            if let Some(m) = test(pat, &p.inline, Some(p.index)) {
                take(&mut hit, || "inline script".into(), 0.65, pat, &m);
            }
        }
    }
    for (k, pat) in &r.meta {
        for v in p.meta.get(k).map(Vec::as_slice).unwrap_or_default() {
            if let Some(m) = test(pat, v, None) {
                take(&mut hit, || format!("meta {k}=\"{}\"", cut(v, 120)), 0.85, pat, &m);
                break;
            }
        }
    }
    for (k, pat) in &r.headers {
        let Some(v) = p.headers.get(k) else { continue };
        if let Some(m) = test(pat, v, None) {
            take(&mut hit, || format!("header {k}: {}", cut(v, 120)), 0.85, pat, &m);
        }
    }
    for (k, pat) in &r.cookies {
        let Some(v) = p.cookies.get(k) else { continue };
        if let Some(m) = test(pat, v, None) {
            take(&mut hit, || format!("cookie {k}"), 0.8, pat, &m);
        }
    }
    if hit.is_none() && !p.url.is_empty() {
        for pat in &r.url {
            if let Some(m) = test(pat, &p.url, None) {
                take(&mut hit, || format!("address {}", cut(&p.url, 120)), 0.7, pat, &m);
            }
        }
    }
    if hit.is_none() {
        for key in &r.js {
            if if key.contains('.') { p.paths.contains(key) } else { p.defined.contains(key) } {
                hit = Some(Hit { evidence: format!("inline script mentions {key}"), confidence: 0.5, version: None });
                break;
            }
        }
    }
    hit
}

/// A technology the rules saw.
#[derive(Debug, Clone)]
pub struct Fingerprinted {
    pub name: String,
    pub groups: Vec<&'static str>,
    pub category: Option<String>,
    pub evidence: String,
    pub confidence: f64,
    pub version: Option<String>,
    rule: usize,
}

/// fingerprint: every technology the rules see on a page, after implies, requires/requiresCategory and excludes.
pub fn fingerprint(set: &RuleSet, parts: &PageParts) -> Vec<Fingerprinted> {
    // An insertion-ordered map: entries (None once deleted) and name → position.
    let mut entries: Vec<Option<Fingerprinted>> = Vec::new();
    let mut pos: HashMap<String, usize> = HashMap::new();
    for (i, r) in set.rules.iter().enumerate() {
        if let Some(h) = match_rule(r, parts) {
            pos.insert(r.name.clone(), entries.len());
            entries.push(Some(Fingerprinted { name: r.name.clone(), groups: r.groups.clone(), category: r.category.clone(), evidence: h.evidence, confidence: h.confidence, version: h.version, rule: i }));
        }
    }
    // Implies (transitively).
    let mut queue: std::collections::VecDeque<usize> = (0..entries.len()).collect();
    while let Some(qi) = queue.pop_front() {
        let t = entries[qi].clone().unwrap();
        for (imp, weight) in &set.rules[t.rule].implies {
            let Some(&ri) = set.by_name.get(imp) else { continue };
            let r = &set.rules[ri];
            if pos.contains_key(&r.name) {
                continue;
            }
            pos.insert(r.name.clone(), entries.len());
            queue.push_back(entries.len());
            entries.push(Some(Fingerprinted { name: r.name.clone(), groups: r.groups.clone(), category: r.category.clone(), evidence: format!("implied by {}", t.name), confidence: t.confidence.min(0.6) * weight, version: None, rule: ri }));
        }
    }
    // Requires: drop until nothing changes.
    let mut changed = true;
    while changed {
        changed = false;
        let cats: HashSet<i64> = entries.iter().flatten().flat_map(|t| set.rules[t.rule].cats.iter().copied()).collect();
        let snapshot: Vec<usize> = (0..entries.len()).filter(|i| entries[*i].is_some()).collect();
        for i in snapshot {
            let Some(t) = &entries[i] else { continue };
            let r = &set.rules[t.rule];
            let missing = r.requires.iter().any(|n| !pos.contains_key(n)) || (!r.requires_category.is_empty() && !r.requires_category.iter().any(|c| cats.contains(c)));
            if missing {
                let name = t.name.clone();
                pos.remove(&name);
                entries[i] = None;
                changed = true;
            }
        }
    }
    // Excludes, over a copy taken first (a technology excluded on the way still excludes its own).
    let rules: Vec<usize> = entries.iter().flatten().map(|t| t.rule).collect();
    for rule in rules {
        for x in &set.rules[rule].excludes {
            if let Some(p) = pos.remove(x) {
                entries[p] = None;
            }
        }
    }
    entries.into_iter().flatten().collect()
}
