//! The page facts a profile reads (packages/leads/src/extract.ts `extractPage`: title, description, links and a postal
//! address; JSON-LD and microdata included) and website.ts's `isHtml` and `looksLikeBotWall`. People, emails, phones
//! and socials (the rest of extractPage) belong to enrichment's port of extract.ts, which can grow from this file.

use serde_json::Value;

use super::dom::{parse_document, Element, Node};
use crate::tasks::outreach::js;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PageLink {
    pub href: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PageBasics {
    pub title: Option<String>,
    pub description: Option<String>,
    pub links: Vec<PageLink>,
    pub address: Option<String>,
}

const SKIP_TEXT_TAGS: &[&str] = &["script", "style", "noscript", "template", "svg", "head", "iframe", "object"];
const BLOCK_TAGS: &[&str] = &[
    "p", "div", "section", "article", "li", "ul", "ol", "br", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "address", "header", "footer", "nav", "aside", "main", "figure", "figcaption", "dd", "dt", "table", "form",
    "label", "span",
];

/// `s.replace(/\s+/g, " ").trim()`.
pub fn collapse(s: &str) -> String {
    js::trim(&js::collapse_spaces(s)).to_string()
}

fn visible_text(n: &Node, out: &mut Vec<String>) {
    match n {
        Node::Text(t) => out.push(t.clone()),
        Node::Other => {}
        Node::Element(e) => {
            let tag = e.name.to_lowercase();
            if SKIP_TEXT_TAGS.contains(&tag.as_str()) {
                return;
            }
            let block = BLOCK_TAGS.contains(&tag.as_str());
            if block {
                out.push("\n".into());
            }
            for c in &e.children {
                visible_text(c, out);
            }
            if block {
                out.push("\n".into());
            }
        }
    }
}

/// extract.ts `textOf`: an element's visible text, collapsed.
pub fn text_of(e: &Element) -> String {
    let mut out = Vec::new();
    for c in &e.children {
        visible_text(c, &mut out);
    }
    let tag = e.name.to_lowercase();
    if SKIP_TEXT_TAGS.contains(&tag.as_str()) {
        return String::new();
    }
    if BLOCK_TAGS.contains(&tag.as_str()) {
        out.insert(0, "\n".into());
        out.push("\n".into());
    }
    collapse(&out.join(" "))
}

fn walk<'a>(nodes: &'a [Node], f: &mut dyn FnMut(&'a Element)) {
    for n in nodes {
        if let Node::Element(e) = n {
            f(e);
            walk(&e.children, f);
        }
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

// ---------------------------------------------------------------- JSON with JavaScript's key order

/// A JSON value as JSON.parse builds it: objects keep JavaScript's key order (integer keys ascending first, then
/// the rest as written; a repeated key keeps its first place and its last value).
#[derive(Debug, Clone, PartialEq)]
pub enum Js {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Js>),
    Obj(Vec<(String, Js)>),
}

impl Js {
    pub fn get(&self, k: &str) -> Option<&Js> {
        match self {
            Js::Obj(kv) => kv.iter().find(|(a, _)| a == k).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Js::Str(s) => Some(s),
            _ => None,
        }
    }
    fn truthy(&self) -> bool {
        match self {
            Js::Null => false,
            Js::Bool(b) => *b,
            Js::Num(n) => *n != 0.0 && !n.is_nan(),
            Js::Str(s) => !s.is_empty(),
            _ => true,
        }
    }
    fn is_object(&self) -> bool {
        matches!(self, Js::Arr(_) | Js::Obj(_))
    }
    /// `String(v)`.
    fn to_js_string(&self) -> String {
        match self {
            Js::Null => "null".into(),
            Js::Bool(b) => b.to_string(),
            Js::Num(n) => crate::tasks::intel::jn(*n).to_string(),
            Js::Str(s) => s.clone(),
            Js::Arr(a) => a.iter().map(|x| if matches!(x, Js::Null) { String::new() } else { x.to_js_string() }).collect::<Vec<_>>().join(","),
            Js::Obj(_) => "[object Object]".into(),
        }
    }
}

struct P<'a> {
    s: &'a [u8],
    i: usize,
}

impl P<'_> {
    fn ws(&mut self) {
        while self.i < self.s.len() && matches!(self.s[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }
    fn value(&mut self, depth: usize) -> Option<Js> {
        if depth > 512 {
            return None;
        }
        self.ws();
        match *self.s.get(self.i)? {
            b'{' => {
                self.i += 1;
                let mut kv: Vec<(String, Js)> = Vec::new();
                self.ws();
                if self.s.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Some(Js::Obj(kv));
                }
                loop {
                    self.ws();
                    let k = self.string()?;
                    self.ws();
                    if self.s.get(self.i) != Some(&b':') {
                        return None;
                    }
                    self.i += 1;
                    let v = self.value(depth + 1)?;
                    match kv.iter_mut().find(|(a, _)| *a == k) {
                        Some(slot) => slot.1 = v,
                        None => kv.push((k, v)),
                    }
                    self.ws();
                    match self.s.get(self.i)? {
                        b',' => self.i += 1,
                        b'}' => {
                            self.i += 1;
                            break;
                        }
                        _ => return None,
                    }
                }
                // Integer-like keys first, ascending (Object.entries' order).
                let index = |k: &str| (!k.is_empty() && k.bytes().all(|b| b.is_ascii_digit()) && (k == "0" || !k.starts_with('0')) && k.len() < 10).then(|| k.parse::<u64>().ok()).flatten();
                let mut ints: Vec<(String, Js)> = kv.iter().filter(|(k, _)| index(k).is_some()).cloned().collect();
                ints.sort_by_key(|(k, _)| index(k));
                ints.extend(kv.into_iter().filter(|(k, _)| index(k).is_none()));
                Some(Js::Obj(ints))
            }
            b'[' => {
                self.i += 1;
                let mut a = Vec::new();
                self.ws();
                if self.s.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Some(Js::Arr(a));
                }
                loop {
                    a.push(self.value(depth + 1)?);
                    self.ws();
                    match self.s.get(self.i)? {
                        b',' => self.i += 1,
                        b']' => {
                            self.i += 1;
                            break;
                        }
                        _ => return None,
                    }
                }
                Some(Js::Arr(a))
            }
            b'"' => self.string().map(Js::Str),
            b't' => self.lit("true", Js::Bool(true)),
            b'f' => self.lit("false", Js::Bool(false)),
            b'n' => self.lit("null", Js::Null),
            _ => {
                let start = self.i;
                while self.i < self.s.len() && matches!(self.s[self.i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                    self.i += 1;
                }
                let t = std::str::from_utf8(&self.s[start..self.i]).ok()?;
                // JSON's number grammar (serde_json checks it).
                serde_json::from_str::<serde_json::Number>(t).ok().and_then(|n| n.as_f64()).map(Js::Num)
            }
        }
    }
    fn lit(&mut self, word: &str, v: Js) -> Option<Js> {
        if self.s[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Some(v)
        } else {
            None
        }
    }
    fn string(&mut self) -> Option<String> {
        if self.s.get(self.i) != Some(&b'"') {
            return None;
        }
        let start = self.i;
        self.i += 1;
        while self.i < self.s.len() {
            match self.s[self.i] {
                b'\\' => self.i += 2,
                b'"' => {
                    self.i += 1;
                    let raw = std::str::from_utf8(&self.s[start..self.i]).ok()?;
                    return serde_json::from_str::<String>(raw).ok();
                }
                c if c < 0x20 => return None,
                _ => self.i += 1,
            }
        }
        None
    }
}

/// `JSON.parse(s)`, keeping JavaScript's key order; None when it throws.
pub fn parse_js(s: &str) -> Option<Js> {
    let mut p = P { s: s.as_bytes(), i: 0 };
    let v = p.value(0)?;
    p.ws();
    (p.i == p.s.len()).then_some(v)
}

// ---------------------------------------------------------------- JSON-LD (the business's name, description, address)

const BUSINESS_SKIP_TYPES: &[&str] = &["Person", "PostalAddress", "WebSite", "WebPage", "BreadcrumbList", "ListItem", "ImageObject", "SearchAction", "Review", "Rating", "AggregateRating", "Article", "BlogPosting", "Offer", "Product"];

fn as_array(v: Option<&Js>) -> Vec<&Js> {
    match v {
        None | Some(Js::Null) => vec![],
        Some(Js::Arr(a)) => a.iter().collect(),
        Some(x) => vec![x],
    }
}

fn types_of(o: &Js) -> Vec<String> {
    as_array(o.get("@type")).into_iter().map(|t| {
        let s = t.to_js_string();
        s.strip_prefix("https://schema.org/").or_else(|| s.strip_prefix("http://schema.org/")).map(str::to_string).unwrap_or(s)
    }).collect()
}

fn postal_text(a: Option<&Js>) -> Option<String> {
    match a? {
        Js::Str(s) => Some(collapse(s)).filter(|t| !t.is_empty()),
        o @ Js::Obj(_) => {
            let country = match o.get("addressCountry") {
                Some(c @ (Js::Obj(_) | Js::Arr(_))) => c.get("name"),
                other => other,
            };
            let parts: Vec<String> = [o.get("streetAddress"), o.get("addressLocality"), o.get("addressRegion"), o.get("postalCode"), country]
                .into_iter()
                .map(|p| p.and_then(Js::as_str).map(collapse).unwrap_or_default())
                .filter(|p| !p.is_empty())
                .collect();
            (!parts.is_empty()).then(|| parts.join(", "))
        }
        _ => None,
    }
}

#[derive(Default)]
struct LdFacts {
    name: Option<String>,
    description: Option<String>,
    address: Option<String>,
}

fn visit(node: &Js, parent_key: &str, depth: usize, f: &mut LdFacts) {
    if depth > 8 || matches!(node, Js::Null) {
        return;
    }
    let kv = match node {
        Js::Arr(a) => {
            for n in a {
                visit(n, parent_key, depth + 1, f);
            }
            return;
        }
        Js::Obj(kv) => kv,
        _ => return,
    };
    let types = types_of(node);
    if types.iter().any(|t| t == "Person") {
        return;
    }
    if matches!(parent_key, "review" | "author" | "creator") {
        return;
    }
    let business = !types.is_empty() && !types.iter().any(|t| BUSINESS_SKIP_TYPES.contains(&t.as_str()));
    if business {
        if f.name.as_deref().is_none_or(str::is_empty) {
            if let Some(n) = node.get("name").and_then(Js::as_str) {
                f.name = Some(collapse(n));
            }
        }
        if f.description.as_deref().is_none_or(str::is_empty) {
            if let Some(d) = node.get("description").and_then(Js::as_str) {
                f.description = Some(collapse(d));
            }
        }
        if f.address.is_none() && node.get("address").is_some_and(Js::truthy) {
            f.address = postal_text(as_array(node.get("address")).first().copied());
        }
    }
    for (k, v) in kv {
        if k == "address" || k == "sameAs" || k == "@context" {
            continue;
        }
        if v.truthy() && v.is_object() {
            visit(v, k, depth + 1, f);
        }
    }
}

fn parse_json_ld(blocks: &[String]) -> LdFacts {
    let mut f = LdFacts::default();
    for raw in blocks {
        let t = js::trim(raw);
        let t = t.strip_prefix("<!--").unwrap_or(t);
        let t = t.strip_suffix("-->").unwrap_or(t);
        if let Some(v) = parse_js(t) {
            visit(&v, "", 0, &mut f);
        }
    }
    f
}

// ---------------------------------------------------------------- the page

const MICRO: &[&str] = &["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry", "telephone", "email"];

/// `extractPage(html, pageUrl, null)`'s title, description, links and address.
pub fn page_basics(html_text: &str, page_url: &str) -> PageBasics {
    let doc = parse_document(html_text);
    let base = url::Url::parse(page_url).ok();
    let mut title: Option<String> = None;
    let mut meta: Vec<(String, String)> = Vec::new();
    let mut links = Vec::new();
    let mut json_ld = Vec::new();
    let mut address_blocks = Vec::new();
    let mut micro: Vec<(String, String)> = Vec::new();
    walk(&doc, &mut |el| {
        let tag = el.name.as_str();
        if tag == "title" && title.is_none() {
            title = Some(text_of(el)).filter(|t| !t.is_empty());
        }
        if tag == "meta" {
            let key = el.attr("name").or_else(|| el.attr("property")).map(str::to_lowercase);
            if let (Some(key), Some(content)) = (key.filter(|k| !k.is_empty()), el.attr("content").filter(|c| !c.is_empty())) {
                if !meta.iter().any(|(k, _)| *k == key) {
                    meta.push((key, collapse(content)));
                }
            }
        }
        if tag == "script" && el.attr("type").unwrap_or("").to_lowercase().contains("ld+json") {
            json_ld.push(el.children.iter().map(|c| if let Node::Text(t) = c { t.as_str() } else { "" }).collect::<String>());
        }
        if tag == "a" {
            if let Some(href) = el.attr("href").filter(|h| !h.is_empty()) {
                let lower = href.to_ascii_lowercase();
                let cf = js_re_cf().is_match(href);
                if !lower.starts_with("mailto:") && !lower.starts_with("tel:") && !cf {
                    let text = text_of(el);
                    if let Some(u) = base.as_ref().and_then(|b| b.join(href).ok()).or_else(|| url::Url::parse(href).ok()) {
                        links.push(PageLink { href: u.to_string(), text });
                    }
                }
            }
        }
        if tag == "address" {
            address_blocks.push(text_of(el));
        }
        if let Some(prop) = el.attr("itemprop") {
            let p = prop.to_lowercase();
            if MICRO.contains(&p.as_str()) {
                let v = el.attr("content").map(str::to_string).unwrap_or_else(|| text_of(el));
                if !v.is_empty() && !micro.iter().any(|(k, _)| *k == p) {
                    micro.push((p, v));
                }
            }
        }
    });
    let ld = parse_json_ld(&json_ld);
    let micro_of = |k: &str| micro.iter().find(|(a, _)| a == k).map(|(_, v)| collapse(v)).filter(|v| !v.is_empty());
    let micro_address = ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry"].iter().filter_map(|k| micro_of(k)).collect::<Vec<_>>().join(", ");
    let meta_of = |k: &str| meta.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    let address = ld.address.clone().or_else(|| Some(micro_address).filter(|m| !m.is_empty())).or_else(|| address_blocks.iter().map(|a| collapse(a)).find(|a| utf16_len(a) > 8 && utf16_len(a) < 300));
    PageBasics {
        title: title.or_else(|| meta_of("og:title")).or_else(|| ld.name.clone().filter(|n| !n.is_empty())),
        description: meta_of("description").or_else(|| meta_of("og:description")).or_else(|| ld.description.clone().filter(|d| !d.is_empty())),
        links,
        address,
    }
}

fn js_re_cf() -> &'static regex::Regex {
    crate::js_re!(r"/cdn-cgi/l/email-protection#([0-9a-f]+)", i)
}

/// website.ts `isHtml(headers, body)`.
pub fn is_html(headers: &std::collections::BTreeMap<String, String>, body: &str) -> bool {
    match headers.get("content-type") {
        Some(ct) if !ct.is_empty() => crate::js_re!(r"html|xml", i).is_match(ct),
        _ => crate::js_re!(r"<html|<body|<!doctype html", i).is_match(&crate::tasks::js::slice(body, 2000)),
    }
}

/// website.ts `looksLikeBotWall(status, html)`.
pub fn looks_like_bot_wall(status: u16, html_text: &str) -> bool {
    if utf16_len(html_text) > 60_000 {
        return false;
    }
    let head = crate::tasks::js::slice(html_text, 6000);
    crate::js_re!(r"<title>\s*(just a moment|attention required|access denied|checking your browser|please wait|security check|ddos-guard)", i).is_match(&head)
        || (status == 202 && crate::js_re!(r"captcha|challenge", i).is_match(&head))
        || crate::js_re!(r"cf-browser-verification|_cf_chl_opt|perimeterx|px-captcha|datadome", i).is_match(&head)
}

/// The JSON values the parity fixture compares.
pub fn basics_json(b: &PageBasics) -> Value {
    serde_json::json!({ "title": b.title, "description": b.description, "links": b.links, "address": b.address })
}
