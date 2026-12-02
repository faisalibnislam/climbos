//! packages/seo/src/page-analyzer.ts (from OpenSEO, MIT): what one page's HTML says for the audit — title, meta
//! description, headings, images, links, canonicals, robots meta, visible text and its word count, an app-shell
//! signal and contact details — read from htmlparser2's events (html.rs), never a DOM.
//!
//! Word counts: tokens in scripts written without spaces (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar) are
//! split into words by Intl.Segmenter in the TypeScript, which uses ICU's dictionaries; here they use Unicode's
//! word boundaries (unicode-segmentation), counting a segment as a word when it has a letter, mark or digit. That
//! counts Chinese and Japanese text by character rather than by dictionary word, so those counts can be higher;
//! every other token counts as one word, exactly as in the TypeScript.

use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;
use unicode_segmentation::UnicodeSegmentation;

use super::super::js;
use super::super::livoform::insights::{is_js_ws, js_trim};
use super::contact::{collapse_ws, contact_href, phones_in_text, read_json_ld, Contact, Field, Reach};
use super::html::{parse, Handler};
use super::urls::{is_same_origin, normalize_url};

pub use super::contact::contact_is_empty;

/// One outgoing link, deduped by target within a page.
#[derive(Debug, Clone, PartialEq)]
pub struct PageLink {
    pub target_url: String,
    pub anchor: Option<String>,
    pub is_internal: bool,
    pub is_nofollow: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Image {
    pub src: Option<String>,
    pub alt: Option<String>,
}

/// page-analyzer.ts PageAnalysis.
#[derive(Debug, Clone, PartialEq)]
pub struct PageAnalysis {
    pub url: String,
    pub title: String,
    pub meta_description: String,
    pub canonical: Option<String>,
    pub canonicals: Vec<String>,
    pub robots_meta: Option<String>,
    pub h1s: Vec<String>,
    pub heading_order: Vec<u8>,
    pub word_count: usize,
    pub body_text: String,
    pub javascript_shell: bool,
    pub images: Vec<Image>,
    pub links: Vec<PageLink>,
    /// PageContact as the TypeScript stores it: { phones, emails, addresses, names, schemaTypes }.
    pub contact: Value,
}

impl PageAnalysis {
    /// The analysis as the TypeScript returns it (the parity fixture's shape).
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "url": self.url, "title": self.title, "metaDescription": self.meta_description, "canonical": self.canonical,
            "canonicals": self.canonicals, "robotsMeta": self.robots_meta, "h1s": self.h1s, "headingOrder": self.heading_order,
            "wordCount": self.word_count, "bodyText": self.body_text, "javascriptShell": self.javascript_shell,
            "images": self.images.iter().map(|i| serde_json::json!({ "src": i.src, "alt": i.alt })).collect::<Vec<_>>(),
            "links": self.links.iter().map(|l| serde_json::json!({ "targetUrl": l.target_url, "anchor": l.anchor, "isInternal": l.is_internal, "isNofollow": l.is_nofollow })).collect::<Vec<_>>(),
            "contact": self.contact,
        })
    }
}

const MAX_ANCHOR_CHARS: usize = 200;
const MAX_EXTRACTED_LINKS: usize = 1_000;
const MAX_EXTRACTED_IMAGES: usize = 1_000;

fn is_non_content(name: &str) -> bool {
    matches!(name, "script" | "style" | "noscript" | "svg")
}

fn heading_level(name: &str) -> Option<u8> {
    match name {
        "h1" => Some(1),
        "h2" => Some(2),
        "h3" => Some(3),
        "h4" => Some(4),
        "h5" => Some(5),
        "h6" => Some(6),
        _ => None,
    }
}

fn is_block(name: &str) -> bool {
    matches!(
        name,
        "address" | "article" | "aside" | "blockquote" | "br" | "caption" | "dd" | "details" | "dialog" | "div" | "dl" | "dt" | "fieldset" | "figcaption" | "figure" | "footer"
            | "form" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "header" | "hgroup" | "hr" | "li" | "main" | "nav" | "ol" | "p" | "pre" | "section" | "summary" | "table"
            | "td" | "th" | "tr" | "ul"
    )
}

/// page-analyzer.ts `countWords`.
pub fn count_words(text: &str) -> usize {
    static SPACELESS: OnceLock<Regex> = OnceLock::new();
    let spaceless = SPACELESS.get_or_init(|| Regex::new(r"[\p{Han}\p{Hiragana}\p{Katakana}\p{Thai}\p{Lao}\p{Khmer}\p{Myanmar}]").unwrap());
    let mut count = 0;
    for token in text.split(is_js_ws) {
        if token.is_empty() {
            continue;
        }
        if !spaceless.is_match(token) {
            count += 1;
            continue;
        }
        count += token.split_word_bounds().filter(|w| w.chars().any(char::is_alphanumeric)).count();
    }
    count
}

struct OpenAnchor {
    href: String,
    rel: String,
    text: Vec<String>,
}

#[derive(Default)]
struct State<'a> {
    page_url: &'a str,
    title: Option<String>,
    title_depth: usize,
    title_done: bool,
    noscript_depth: usize,
    meta_description: Option<String>,
    canonicals: Vec<String>,
    robots_meta: Option<String>,
    has_app_root: bool,
    has_executable_script: bool,
    h1s: Vec<String>,
    heading_order: Vec<u8>,
    open_h1: Option<Vec<String>>,
    images: Vec<Image>,
    links: Vec<PageLink>,
    link_targets: HashMap<String, ()>,
    open_anchor: Option<OpenAnchor>,
    contact: Contact,
    json_ld: Option<Vec<String>>,
    open_address: Option<Vec<String>>,
    suppress_depth: usize,
    body_depth: usize,
    head_depth: usize,
    saw_body: bool,
    body_parts: Vec<String>,
    fallback_parts: Vec<String>,
}

fn attr<'b>(attribs: &'b [(String, String)], name: &str) -> Option<&'b str> {
    attribs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

impl State<'_> {
    fn add_visible_text(&mut self, text: &str) {
        if self.suppress_depth > 0 {
            return;
        }
        if self.body_depth > 0 {
            self.body_parts.push(text.to_string());
        } else if self.head_depth == 0 {
            self.fallback_parts.push(text.to_string());
        }
    }

    fn close_anchor(&mut self) {
        let Some(OpenAnchor { href, rel, text }) = self.open_anchor.take() else { return };
        if self.link_targets.len() >= MAX_EXTRACTED_LINKS {
            return;
        }
        let Some(resolved) = normalize_url(&href, Some(self.page_url), false) else { return };
        if self.link_targets.contains_key(&resolved) {
            return;
        }
        let anchor = js::slice(&collapse_ws(&text.concat()), MAX_ANCHOR_CHARS);
        self.link_targets.insert(resolved.clone(), ());
        self.links.push(PageLink {
            is_internal: is_same_origin(&resolved, self.page_url),
            is_nofollow: rel.split(is_js_ws).any(|r| r == "nofollow"),
            target_url: resolved,
            anchor: (!anchor.is_empty()).then_some(anchor),
        });
    }
}

impl Handler for State<'_> {
    fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
        if is_non_content(name) {
            self.suppress_depth += 1;
        }
        if name == "noscript" {
            self.noscript_depth += 1;
        }
        if self.noscript_depth > 0 {
            return;
        }
        if is_block(name) {
            self.add_visible_text(" ");
        }
        if self.head_depth == 0 && self.suppress_depth == 0 {
            let id = attr(attribs, "id").unwrap_or("");
            self.has_app_root = self.has_app_root || matches!(id, "root" | "app" | "__next" | "__nuxt") || name == "app-root";
        }
        if name == "address" && self.suppress_depth == 0 && self.open_address.is_none() {
            self.open_address = Some(Vec::new());
        }
        match name {
            "title" => {
                if !self.title_done && self.suppress_depth == 0 {
                    self.title_depth += 1;
                    if self.title.is_none() {
                        self.title = Some(String::new());
                    }
                }
            }
            "head" => self.head_depth += 1,
            "body" => {
                self.body_depth += 1;
                self.saw_body = true;
            }
            "meta" => {
                let content = attr(attribs, "content");
                match attr(attribs, "name").map(str::to_lowercase).as_deref() {
                    Some("description") => {
                        if self.meta_description.is_none() {
                            self.meta_description = Some(content.map(|c| js_trim(c).to_string()).unwrap_or_default());
                        }
                    }
                    Some("robots") => {
                        // `robotsMeta ??= content ?? null`: a robots tag without content leaves room for a later one.
                        self.robots_meta = self.robots_meta.take().or_else(|| content.map(String::from));
                    }
                    _ => {}
                }
            }
            "link" => {
                let rel = attr(attribs, "rel").map(str::to_lowercase).unwrap_or_default();
                let canonical = rel.split(is_js_ws).any(|r| r == "canonical");
                if let Some(href) = attr(attribs, "href").map(js_trim).filter(|h| !h.is_empty()) {
                    if canonical {
                        self.canonicals.push(href.to_string());
                    }
                }
            }
            "img" => {
                if self.images.len() < MAX_EXTRACTED_IMAGES {
                    self.images.push(Image { src: attr(attribs, "src").map(String::from), alt: attr(attribs, "alt").map(String::from) });
                }
            }
            "script" => {
                let ty = attr(attribs, "type");
                if ty.map(|t| js_trim(t).to_lowercase()).as_deref() == Some("application/ld+json") {
                    self.json_ld = Some(Vec::new());
                }
                let lower = ty.map(str::to_lowercase).unwrap_or_default();
                self.has_executable_script = self.has_executable_script || ["", "module", "text/javascript", "application/javascript"].contains(&lower.as_str());
            }
            "a" => {
                self.close_anchor();
                let href = attr(attribs, "href");
                if let Some(reach) = href.filter(|h| !h.is_empty()).and_then(contact_href) {
                    match reach {
                        Reach::Phone(v) => self.contact.add(Field::Phones, Some(&v)),
                        Reach::Email(v) => self.contact.add(Field::Emails, Some(&v)),
                    }
                }
                if let Some(h) = href.filter(|h| !h.is_empty()) {
                    let skipped = h.starts_with("javascript:") || h.starts_with("mailto:") || h.starts_with("tel:") || h.starts_with('#');
                    if !skipped {
                        self.open_anchor = Some(OpenAnchor { href: h.to_string(), rel: attr(attribs, "rel").map(str::to_lowercase).unwrap_or_default(), text: Vec::new() });
                    }
                }
            }
            _ => {}
        }
        if let Some(level) = heading_level(name) {
            self.heading_order.push(level);
            if level == 1 && self.open_h1.is_none() {
                self.open_h1 = Some(Vec::new());
            }
        }
    }

    fn text(&mut self, text: &str) {
        if let Some(j) = self.json_ld.as_mut() {
            j.push(text.to_string());
        }
        if self.suppress_depth > 0 {
            return;
        }
        if let Some(a) = self.open_address.as_mut() {
            a.push(text.to_string());
        }
        if self.title_depth > 0 {
            if let Some(t) = self.title.as_mut() {
                t.push_str(text);
            }
            return;
        }
        if let Some(h) = self.open_h1.as_mut() {
            h.push(text.to_string());
        }
        if let Some(a) = self.open_anchor.as_mut() {
            a.text.push(text.to_string());
        }
        self.add_visible_text(text);
    }

    fn close_tag(&mut self, name: &str) {
        if name == "script" {
            if let Some(j) = self.json_ld.take() {
                read_json_ld(&j.concat(), &mut self.contact);
            }
        }
        if name == "address" {
            if let Some(a) = self.open_address.take() {
                self.contact.add(Field::Addresses, Some(&a.join(" ")));
            }
        }
        if is_non_content(name) && self.suppress_depth > 0 {
            self.suppress_depth -= 1;
        }
        if name == "noscript" && self.noscript_depth > 0 {
            self.noscript_depth -= 1;
            return;
        }
        if self.noscript_depth > 0 {
            return;
        }
        if is_block(name) {
            self.add_visible_text(" ");
        }
        if name == "title" && self.title_depth > 0 {
            self.title_depth -= 1;
            if self.title_depth == 0 {
                self.title_done = true;
            }
        }
        if name == "head" && self.head_depth > 0 {
            self.head_depth -= 1;
        }
        if name == "body" && self.body_depth > 0 {
            self.body_depth -= 1;
        }
        if name == "a" {
            self.close_anchor();
        }
        if name == "h1" {
            if let Some(h) = self.open_h1.take() {
                self.h1s.push(js_trim(&h.concat()).to_string());
            }
        }
    }
}

/// page-analyzer.ts `analyzeHtml`.
pub fn analyze_html(html: &str, page_url: &str) -> PageAnalysis {
    let mut s = State { page_url, ..Default::default() };
    parse(html, &mut s);
    let raw = if s.saw_body { s.body_parts.concat() } else { s.fallback_parts.concat() };
    let body_text = collapse_ws(&raw);
    let word_count = count_words(&body_text);
    for phone in phones_in_text(&body_text, 5) {
        s.contact.add(Field::Phones, Some(&phone));
    }
    let javascript_shell = s.has_app_root && s.has_executable_script && word_count < 20 && s.heading_order.is_empty() && s.links.is_empty() && s.images.is_empty();
    PageAnalysis {
        url: page_url.to_string(),
        title: js_trim(s.title.as_deref().unwrap_or("")).to_string(),
        meta_description: s.meta_description.unwrap_or_default(),
        canonical: s.canonicals.first().cloned(),
        canonicals: s.canonicals,
        robots_meta: s.robots_meta,
        h1s: s.h1s,
        heading_order: s.heading_order,
        word_count,
        body_text,
        javascript_shell,
        images: s.images,
        links: s.links,
        contact: s.contact.to_json(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_and_contacts_match_the_typescript() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/seo-html.json")).unwrap();
        for c in f["analyzeHtml"].as_array().unwrap() {
            let got = analyze_html(c["in"]["html"].as_str().unwrap(), c["in"]["url"].as_str().unwrap()).to_json();
            assert_eq!(got, c["out"], "analyzeHtml({})", c["in"]["url"]);
        }
        for c in f["phonesInText"].as_array().unwrap() {
            assert_eq!(serde_json::json!(phones_in_text(c["in"].as_str().unwrap(), 5)), c["out"], "phonesInText({})", c["in"]);
        }
        for c in f["contactHref"].as_array().unwrap() {
            let got = match contact_href(c["in"].as_str().unwrap()) {
                Some(Reach::Phone(v)) => serde_json::json!({ "kind": "phone", "value": v }),
                Some(Reach::Email(v)) => serde_json::json!({ "kind": "email", "value": v }),
                None => Value::Null,
            };
            assert_eq!(got, c["out"], "contactHref({})", c["in"]);
        }
        for c in f["readJsonLd"].as_array().unwrap() {
            let mut into = Contact::default();
            read_json_ld(c["in"].as_str().unwrap(), &mut into);
            assert_eq!(into.to_json(), c["out"], "readJsonLd({})", c["in"]);
        }
        for c in f["phoneDigits"].as_array().unwrap() {
            assert_eq!(serde_json::json!(super::super::contact::phone_digits(c["in"].as_str().unwrap())), c["out"]);
        }
        for c in f["contactIsEmpty"].as_array().unwrap() {
            assert_eq!(serde_json::json!(contact_is_empty(&c["in"])), c["out"]);
        }
    }
}
