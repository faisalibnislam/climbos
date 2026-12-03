//! A page's technology by climbOS's own rules (packages/leads/src/tech.ts detectTech over tech-rules.ts): script
//! URLs, HTML snippets, meta tags, response headers and cookie names, with the technologies each implies. The rules
//! are read from tech-rules.ts itself (its regular expressions translated once), so both sides always hold the same
//! list. This is the reader's detector when no other is given (enrichFromWebsite's default); the shared detector
//! (tools.ts detectStack with the webappanalyzer fingerprints) plugs in through `website::StackFn`.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use fancy_regex::Regex;
use serde_json::{json, Value};

use crate::ejs;
use crate::tasks::outreach::js;

pub struct TechRule {
    pub name: String,
    pub category: String,
    pub scripts: Vec<Regex>,
    pub html: Vec<Regex>,
    /// The html patterns' JavaScript sources (fingerprints.ts requiredText reads `re.source`).
    pub html_src: Vec<String>,
    pub meta: Vec<(String, Regex)>,
    pub headers: Vec<(String, Regex)>,
    pub cookies: Vec<Regex>,
    pub implies: Vec<String>,
    pub vendor: Option<String>,
}

// ---------------------------------------------------------------- reading tech-rules.ts

/// The JavaScript literals tech-rules.ts uses.
enum Lit {
    Str(String),
    Re(String, String),
    Arr(Vec<Lit>),
    Obj(Vec<(String, Lit)>),
}

struct P<'a> {
    s: &'a [u8],
    i: usize,
}

impl P<'_> {
    fn skip(&mut self) {
        loop {
            while self.i < self.s.len() && (self.s[self.i] as char).is_whitespace() {
                self.i += 1;
            }
            if self.s[self.i..].starts_with(b"//") {
                while self.i < self.s.len() && self.s[self.i] != b'\n' {
                    self.i += 1;
                }
                continue;
            }
            break;
        }
    }
    fn eat(&mut self, c: u8) -> bool {
        self.skip();
        if self.s.get(self.i) == Some(&c) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn string(&mut self) -> String {
        let q = self.s[self.i];
        self.i += 1;
        let start = self.i;
        let mut out = Vec::new();
        while self.s[self.i] != q {
            if self.s[self.i] == b'\\' {
                self.i += 1;
            }
            out.push(self.s[self.i]);
            self.i += 1;
        }
        let _ = start;
        self.i += 1;
        String::from_utf8(out).unwrap()
    }
    fn regex(&mut self) -> Lit {
        self.i += 1;
        let start = self.i;
        let mut in_class = false;
        loop {
            match self.s[self.i] {
                b'\\' => self.i += 1,
                b'[' => in_class = true,
                b']' => in_class = false,
                b'/' if !in_class => break,
                _ => {}
            }
            self.i += 1;
        }
        let src = std::str::from_utf8(&self.s[start..self.i]).unwrap().to_string();
        self.i += 1;
        let fstart = self.i;
        while self.s[self.i].is_ascii_alphabetic() {
            self.i += 1;
        }
        Lit::Re(src, std::str::from_utf8(&self.s[fstart..self.i]).unwrap().to_string())
    }
    fn key(&mut self) -> String {
        self.skip();
        if matches!(self.s[self.i], b'"' | b'\'') {
            return self.string();
        }
        let start = self.i;
        while self.s[self.i].is_ascii_alphanumeric() || self.s[self.i] == b'_' || self.s[self.i] == b'-' {
            self.i += 1;
        }
        std::str::from_utf8(&self.s[start..self.i]).unwrap().to_string()
    }
    fn value(&mut self) -> Lit {
        self.skip();
        match self.s[self.i] {
            b'"' | b'\'' => Lit::Str(self.string()),
            b'/' => self.regex(),
            b'[' => {
                self.i += 1;
                let mut v = Vec::new();
                while !self.eat(b']') {
                    v.push(self.value());
                    self.eat(b',');
                }
                Lit::Arr(v)
            }
            b'{' => {
                self.i += 1;
                let mut v = Vec::new();
                while !self.eat(b'}') {
                    let k = self.key();
                    assert!(self.eat(b':'), "tech-rules.ts: ':' expected after {k}");
                    v.push((k, self.value()));
                    self.eat(b',');
                }
                Lit::Obj(v)
            }
            c => panic!("tech-rules.ts: unexpected {}", c as char),
        }
    }
}

fn re_of(l: &Lit) -> Regex {
    match l {
        Lit::Re(s, f) => js::regex(s, f),
        _ => panic!("tech-rules.ts: a regular expression expected"),
    }
}

fn res(l: Option<&Lit>) -> Vec<Regex> {
    match l {
        Some(Lit::Arr(a)) => a.iter().map(re_of).collect(),
        _ => vec![],
    }
}

fn srcs(l: Option<&Lit>) -> Vec<String> {
    match l {
        Some(Lit::Arr(a)) => a.iter().filter_map(|x| if let Lit::Re(s, _) = x { Some(s.clone()) } else { None }).collect(),
        _ => vec![],
    }
}

fn pairs(l: Option<&Lit>) -> Vec<(String, Regex)> {
    match l {
        Some(Lit::Obj(o)) => o.iter().map(|(k, v)| (k.clone(), re_of(v))).collect(),
        _ => vec![],
    }
}

pub fn rules() -> &'static [TechRule] {
    static R: OnceLock<Vec<TechRule>> = OnceLock::new();
    R.get_or_init(|| {
        let src = include_str!("../../../../../../packages/leads/src/tech-rules.ts");
        let at = src.find("export const TECH_RULES: TechRule[] = ").expect("TECH_RULES") + "export const TECH_RULES: TechRule[] = ".len();
        let mut p = P { s: src.as_bytes(), i: at };
        let Lit::Arr(list) = p.value() else { panic!("TECH_RULES") };
        list.into_iter()
            .map(|r| {
                let Lit::Obj(o) = r else { panic!("rule") };
                let get = |k: &str| o.iter().find(|(x, _)| x == k).map(|(_, v)| v);
                let s = |k: &str| match get(k) {
                    Some(Lit::Str(s)) => Some(s.clone()),
                    _ => None,
                };
                TechRule {
                    name: s("name").expect("name"),
                    category: s("category").expect("category"),
                    scripts: res(get("scripts")),
                    html: res(get("html")),
                    html_src: srcs(get("html")),
                    meta: pairs(get("meta")),
                    headers: pairs(get("headers")),
                    cookies: res(get("cookies")),
                    implies: match get("implies") {
                        Some(Lit::Arr(a)) => a.iter().filter_map(|x| if let Lit::Str(s) = x { Some(s.clone()) } else { None }).collect(),
                        _ => vec![],
                    },
                    vendor: s("vendor"),
                }
            })
            .collect()
    })
}

// ---------------------------------------------------------------- detectTech

const MAX_HTML: usize = 2_000_000;

fn collect_scripts(html: &str) -> Vec<String> {
    ejs!(r#"<script\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)"#, "gi").captures_iter(html).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect()
}

fn collect_meta(html: &str) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for m in ejs!(r"<meta\b[^>]*>", "gi").find_iter(html).filter_map(|m| m.ok()) {
        let tag = m.as_str();
        let key = js::group(ejs!(r#"\b(?:name|property|http-equiv)\s*=\s*["']([^"']+)["']"#, "i"), tag, 1).map(|k| k.to_lowercase());
        let content = js::group(ejs!(r#"\bcontent\s*=\s*["']([^"']*)["']"#, "i"), tag, 1);
        let (Some(k), Some(c)) = (key, content) else { continue };
        match out.iter_mut().find(|(x, _)| *x == k) {
            Some(e) => e.1.push(c),
            None => out.push((k, vec![c])),
        }
    }
    out
}

fn cookie_names(set_cookie: Option<&str>) -> Vec<String> {
    let Some(s) = set_cookie.filter(|s| !s.is_empty()) else { return vec![] };
    ejs!(r"(?:^|,\s*)([^=;,\s]+)=", "g").captures_iter(s).filter_map(|c| c.ok()).map(|c| c[1].to_string()).collect()
}

fn matches(rule: &TechRule, html: &str, scripts: &[String], meta: &[(String, Vec<String>)], headers: &BTreeMap<String, String>, cookies: &[String]) -> bool {
    rule.scripts.iter().any(|re| scripts.iter().any(|x| js::test(re, x)))
        || rule.html.iter().any(|re| js::test(re, html))
        || rule.meta.iter().any(|(k, re)| meta.iter().find(|(x, _)| x == k).is_some_and(|(_, v)| v.iter().any(|x| js::test(re, x))))
        || rule.headers.iter().any(|(k, re)| headers.get(k).is_some_and(|v| js::test(re, v)))
        || rule.cookies.iter().any(|re| cookies.iter().any(|x| js::test(re, x)))
}

/// `detectTech(html, headers)`: (name, category) of each technology, in rule order with implied ones after theirs.
pub fn detect_tech(html: &str, headers: &BTreeMap<String, String>) -> Vec<(String, String)> {
    let page = if html.len() > MAX_HTML { super::cut(html, MAX_HTML) } else { html.to_string() };
    let lower: BTreeMap<String, String> = headers.iter().map(|(k, v)| (k.to_lowercase(), v.clone())).collect();
    let scripts = collect_scripts(&page);
    let meta = collect_meta(&page);
    let cookies = cookie_names(lower.get("set-cookie").map(String::as_str));
    let all = rules();
    let mut found: Vec<(String, String)> = Vec::new();
    fn add(rule: &TechRule, all: &[TechRule], found: &mut Vec<(String, String)>) {
        if found.iter().any(|(n, _)| *n == rule.name) {
            return;
        }
        found.push((rule.name.clone(), rule.category.clone()));
        for implied in &rule.implies {
            if let Some(r) = all.iter().find(|r| r.name == *implied) {
                add(r, all, found);
            }
        }
    }
    for rule in all {
        if matches(rule, &page, &scripts, &meta, &lower, &cookies) {
            add(rule, all, &mut found);
        }
    }
    found
}

/// detectTech as a StackDetector's answer (`{ tech }`).
pub fn detect_tech_stack(html: &str, headers: &BTreeMap<String, String>) -> Value {
    json!({ "tech": detect_tech(html, headers).into_iter().map(|(n, c)| json!({ "name": n, "category": c })).collect::<Vec<_>>() })
}
