//! A page's readable text for the local models and the rules (packages/leads/src/models/text.ts `pageText` and
//! `joinedText`): one line per block, navigation, header, footer and forms left out, image alt text kept (some team
//! pages put the name only there), long repeated blurbs dropped. The one HTML-to-text step shared by enrichment
//! (people pages) and company profiles.
//!
//! The document is read with the site audit's htmlparser2 port (site_audit/html.rs) and built into domhandler's tree:
//! adjacent text is one text node, a comment or declaration splits it.

use crate::tasks::outreach::js;
use crate::tasks::site_audit::html::{self, Handler};

const BLOCK: &[&str] = &[
    "p", "div", "section", "article", "li", "ul", "ol", "tr", "td", "th", "br", "header", "footer", "main", "aside", "figure", "figcaption", "blockquote", "dd", "dt", "h1", "h2", "h3", "h4", "h5", "h6", "a", "span",
    "strong", "b", "em", "small", "label", "button",
];
const SKIP: &[&str] = &["script", "style", "noscript", "svg", "template", "head", "nav", "header", "footer", "form", "select", "iframe"];

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct PageText {
    pub lines: Vec<String>,
    /// Text of h1-h6 and strong/b elements, in order (where team pages put names).
    pub headings: Vec<String>,
}

/// domhandler's tree, as far as pageText reads it.
enum Node {
    Text(String),
    /// A comment, CDATA or directive: no text, no children.
    Other,
    Tag { name: String, alt: Option<String>, children: Vec<Node> },
}

#[derive(Default)]
struct Builder {
    /// Open elements' children, the document's first.
    stack: Vec<(String, Option<String>, Vec<Node>)>,
    root: Vec<Node>,
}

impl Builder {
    fn children(&mut self) -> &mut Vec<Node> {
        match self.stack.last_mut() {
            Some((_, _, c)) => c,
            None => &mut self.root,
        }
    }
}

impl Handler for Builder {
    fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
        let alt = attribs.iter().find(|(k, _)| k == "alt").map(|(_, v)| v.clone());
        self.stack.push((name.to_string(), alt, Vec::new()));
    }
    fn text(&mut self, text: &str) {
        let c = self.children();
        if let Some(Node::Text(t)) = c.last_mut() {
            t.push_str(text);
        } else {
            c.push(Node::Text(text.to_string()));
        }
    }
    fn close_tag(&mut self, _name: &str) {
        if let Some((name, alt, children)) = self.stack.pop() {
            self.children().push(Node::Tag { name, alt, children });
        }
    }
    fn node(&mut self) {
        self.children().push(Node::Other);
    }
}

fn parse(html_text: &str) -> Vec<Node> {
    let mut b = Builder::default();
    html::parse(html_text, &mut b);
    while !b.stack.is_empty() {
        b.close_tag("");
    }
    b.root
}

fn squash(s: &str) -> String {
    js::trim(&js::collapse_spaces(s)).to_string()
}

fn text_of(n: &Node) -> String {
    match n {
        Node::Text(t) => t.clone(),
        Node::Other => String::new(),
        Node::Tag { children, .. } => children.iter().map(text_of).collect::<Vec<_>>().join(" "),
    }
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

struct Walk {
    lines: Vec<String>,
    headings: Vec<String>,
    line: String,
}

impl Walk {
    fn flush(&mut self) {
        let t = squash(&self.line);
        if !t.is_empty() {
            self.lines.push(t);
        }
        self.line.clear();
    }

    fn walk(&mut self, n: &Node) {
        let Node::Tag { name, alt, children } = n else {
            if let Node::Text(t) = n {
                self.line.push_str(&t.replace("&nbsp;", " "));
            }
            return;
        };
        let name = name.as_str();
        // domhandler types script and style elements "script" and "style", not "tag": pageText walks into them like
        // any other node with children (their text joins the line), past the SKIP list.
        if name == "script" || name == "style" {
            for c in children {
                self.walk(c);
            }
            return;
        }
        if SKIP.contains(&name) {
            return;
        }
        let heading = name.len() == 2 && name.starts_with('h') && matches!(name.as_bytes()[1], b'1'..=b'6');
        if heading || name == "strong" || name == "b" {
            let h = squash(&text_of(n));
            if !h.is_empty() {
                self.headings.push(h);
            }
        }
        let block = BLOCK.contains(&name);
        if block {
            self.flush();
        }
        if name == "img" {
            if let Some(a) = alt.as_deref().map(js::trim).filter(|a| !a.is_empty()) {
                self.flush();
                self.line = format!("[image: {a}]");
                self.flush();
            }
        }
        for c in children {
            self.walk(c);
        }
        if block {
            self.flush();
        }
    }
}

/// `pageText(html)`.
pub fn page_text(html_text: &str) -> PageText {
    let mut w = Walk { lines: Vec::new(), headings: Vec::new(), line: String::new() };
    for c in parse(html_text).iter() {
        w.walk(c);
    }
    w.flush();
    let mut seen = std::collections::HashSet::new();
    let lines = &w.lines;
    let kept = lines
        .iter()
        .enumerate()
        .filter(|(i, l)| (*i == 0 || **l != lines[i - 1]) && (utf16_len(l) < 80 || seen.insert(l.as_str())))
        .map(|(_, l)| l.clone())
        .collect();
    PageText { lines: kept, headings: w.headings }
}

/// `joinedText(t, max)`: the lines joined by newlines, cut at `max` UTF-16 units on a line boundary (default 20,000).
pub fn joined_text(t: &PageText, max: usize) -> String {
    let mut out = String::new();
    let mut len = 0usize;
    for l in &t.lines {
        let n = utf16_len(l);
        if len + n + 1 > max {
            break;
        }
        if !out.is_empty() {
            out.push('\n');
            len += 1;
        }
        out.push_str(l);
        len += n;
    }
    out
}

/// joinedText's default cut.
pub const JOINED_MAX: usize = 20_000;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn page_text_matches_typescript() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/page-text.json")).unwrap();
        for c in f["pageText"].as_array().unwrap() {
            let got = serde_json::to_value(page_text(c["in"].as_str().unwrap())).unwrap();
            assert_eq!(got, c["out"], "pageText({})", c["in"]);
        }
        for c in f["joinedText"].as_array().unwrap() {
            let t = page_text(c["in"]["html"].as_str().unwrap());
            let max = c["in"]["max"].as_u64().map(|m| m as usize).unwrap_or(JOINED_MAX);
            assert_eq!(json!(joined_text(&t, max)), c["out"], "joinedText({})", c["in"]);
        }
    }
}
