//! tech-rules.ts TECH_RULES and TECH_VENDOR, read from the TypeScript source itself (embedded at build time) so
//! the two never drift: a small reader for the rules' object literals (strings, regex literals, arrays, objects).

use std::collections::HashMap;
use std::sync::OnceLock;

use super::fingerprints::required_text;
use super::jsre::{compile_js, JsRe};

const SOURCE: &str = include_str!("../../../../../../../packages/leads/src/tech-rules.ts");

/// A regular expression from the rules with the text a match needs (fingerprints.ts requiredText of its source).
pub struct OwnRe {
    pub re: JsRe,
    pub need: Option<Vec<Vec<String>>>,
}

/// One of climbOS's own rules (tech-rules.ts TechRule).
pub struct OwnRule {
    pub name: String,
    pub category: String,
    pub scripts: Vec<OwnRe>,
    pub html: Vec<OwnRe>,
    pub meta: Vec<(String, OwnRe)>,
    pub headers: Vec<(String, OwnRe)>,
    pub cookies: Vec<OwnRe>,
    pub implies: Vec<String>,
    pub vendor: Option<String>,
}

#[derive(Debug)]
enum Node {
    Str(String),
    Re(String, String),
    Arr(Vec<Node>),
    Obj(Vec<(String, Node)>),
}

struct Reader<'a> {
    c: Vec<char>,
    i: usize,
    _src: &'a str,
}

impl Reader<'_> {
    fn skip(&mut self) {
        loop {
            while self.i < self.c.len() && self.c[self.i].is_whitespace() {
                self.i += 1;
            }
            if self.c.get(self.i) == Some(&'/') && self.c.get(self.i + 1) == Some(&'/') {
                while self.i < self.c.len() && self.c[self.i] != '\n' {
                    self.i += 1;
                }
            } else if self.c.get(self.i) == Some(&'/') && self.c.get(self.i + 1) == Some(&'*') {
                while self.i + 1 < self.c.len() && !(self.c[self.i] == '*' && self.c[self.i + 1] == '/') {
                    self.i += 1;
                }
                self.i += 2;
            } else {
                return;
            }
        }
    }

    fn peek(&mut self) -> Option<char> {
        self.skip();
        self.c.get(self.i).copied()
    }

    fn expect(&mut self, ch: char) {
        let got = self.peek();
        assert_eq!(got, Some(ch), "tech-rules.ts: expected {ch:?} at {}", self.i);
        self.i += 1;
    }

    fn string(&mut self) -> String {
        let q = self.c[self.i];
        self.i += 1;
        let mut out = String::new();
        while self.c[self.i] != q {
            if self.c[self.i] == '\\' {
                self.i += 1;
            }
            out.push(self.c[self.i]);
            self.i += 1;
        }
        self.i += 1;
        out
    }

    fn regex(&mut self) -> Node {
        self.i += 1;
        let mut body = String::new();
        let mut class = false;
        loop {
            let ch = self.c[self.i];
            self.i += 1;
            if ch == '\\' {
                body.push(ch);
                body.push(self.c[self.i]);
                self.i += 1;
                continue;
            }
            if ch == '[' {
                class = true;
            } else if ch == ']' {
                class = false;
            } else if ch == '/' && !class {
                break;
            }
            body.push(ch);
        }
        let mut flags = String::new();
        while self.c[self.i].is_ascii_alphabetic() {
            flags.push(self.c[self.i]);
            self.i += 1;
        }
        Node::Re(body, flags)
    }

    fn key(&mut self) -> String {
        match self.peek() {
            Some('"') | Some('\'') => self.string(),
            _ => {
                let s = self.i;
                while self.c[self.i].is_alphanumeric() || self.c[self.i] == '_' || self.c[self.i] == '$' {
                    self.i += 1;
                }
                self.c[s..self.i].iter().collect()
            }
        }
    }

    fn value(&mut self) -> Node {
        match self.peek() {
            Some('"') | Some('\'') => Node::Str(self.string()),
            Some('/') => self.regex(),
            Some('[') => {
                self.i += 1;
                let mut out = Vec::new();
                while self.peek() != Some(']') {
                    out.push(self.value());
                    if self.peek() == Some(',') {
                        self.i += 1;
                    }
                }
                self.i += 1;
                Node::Arr(out)
            }
            Some('{') => {
                self.i += 1;
                let mut out = Vec::new();
                while self.peek() != Some('}') {
                    let k = self.key();
                    self.expect(':');
                    out.push((k, self.value()));
                    if self.peek() == Some(',') {
                        self.i += 1;
                    }
                }
                self.i += 1;
                Node::Obj(out)
            }
            other => panic!("tech-rules.ts: unexpected {other:?} at {}", self.i),
        }
    }
}

fn own_re(n: &Node) -> OwnRe {
    let Node::Re(body, flags) = n else { panic!("tech-rules.ts: not a regex: {n:?}") };
    let re = compile_js(body, flags.contains('i')).unwrap_or_else(|| panic!("tech-rules.ts: /{body}/{flags}"));
    OwnRe { need: required_text(body), re }
}

fn res(n: Option<&Node>) -> Vec<OwnRe> {
    match n {
        Some(Node::Arr(a)) => a.iter().map(own_re).collect(),
        _ => Vec::new(),
    }
}

fn keyed(n: Option<&Node>) -> Vec<(String, OwnRe)> {
    match n {
        Some(Node::Obj(o)) => o.iter().map(|(k, v)| (k.clone(), own_re(v))).collect(),
        _ => Vec::new(),
    }
}

fn text(n: Option<&Node>) -> Option<String> {
    match n {
        Some(Node::Str(s)) => Some(s.clone()),
        _ => None,
    }
}

/// TECH_RULES, in their order.
pub fn tech_rules() -> &'static [OwnRule] {
    static R: OnceLock<Vec<OwnRule>> = OnceLock::new();
    R.get_or_init(|| {
        let start = SOURCE.find("export const TECH_RULES").expect("TECH_RULES");
        let open = start + SOURCE[start..].find("= [").expect("TECH_RULES array") + 2;
        let mut r = Reader { c: SOURCE[open..].chars().collect(), i: 0, _src: SOURCE };
        let Node::Arr(items) = r.value() else { panic!("TECH_RULES") };
        items
            .iter()
            .map(|n| {
                let Node::Obj(o) = n else { panic!("tech-rules.ts: rule {n:?}") };
                let get = |k: &str| o.iter().find(|(x, _)| x == k).map(|(_, v)| v);
                OwnRule {
                    name: text(get("name")).expect("rule name"),
                    category: text(get("category")).expect("rule category"),
                    scripts: res(get("scripts")),
                    html: res(get("html")),
                    meta: keyed(get("meta")),
                    headers: keyed(get("headers")),
                    cookies: res(get("cookies")),
                    implies: match get("implies") {
                        Some(Node::Arr(a)) => a.iter().filter_map(|x| text(Some(x))).collect(),
                        _ => Vec::new(),
                    },
                    vendor: text(get("vendor")),
                }
            })
            .collect()
    })
}

/// TECH_VENDOR: the company behind a product, when recorded (rules' own `vendor` win, as the spread comes last).
pub fn tech_vendor(name: &str) -> Option<&'static str> {
    static V: OnceLock<HashMap<String, String>> = OnceLock::new();
    V.get_or_init(|| {
        let start = SOURCE.find("export const TECH_VENDOR").expect("TECH_VENDOR");
        let end = start + SOURCE[start..].find("...Object.fromEntries").expect("TECH_VENDOR spread");
        let mut out = HashMap::new();
        for c in crate::js_re!(r#"(?m)^\s*(?:"([^"]+)"|([A-Za-z_$][\w$]*)):\s*"([^"]*)""#).captures_iter(&SOURCE[start..end]) {
            let k = c.get(1).or(c.get(2)).unwrap().as_str();
            out.insert(k.to_string(), c[3].to_string());
        }
        for r in tech_rules() {
            if let Some(v) = &r.vendor {
                out.insert(r.name.clone(), v.clone());
            }
        }
        out
    })
    .get(name)
    .map(String::as_str)
}
