//! domhandler's tree (htmlparser2's `parseDocument`) built from the site audit's htmlparser2 port
//! (site_audit/html.rs): elements with their attributes in order (first one wins, names lowercased), adjacent text as
//! one text node, comments and directives as nodes without text. For the readers that walk a page's elements
//! (extract.ts `extractPage`; models/text.ts reads the same events through text.rs).

use crate::tasks::site_audit::html::{self, Handler};

#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Text(String),
    /// A comment, CDATA or directive: no text, no children.
    Other,
    Element(Element),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Element {
    pub name: String,
    pub attribs: Vec<(String, String)>,
    pub children: Vec<Node>,
}

impl Element {
    /// `el.attribs[name]`.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attribs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

#[derive(Default)]
struct Builder {
    stack: Vec<Element>,
    root: Vec<Node>,
}

impl Builder {
    fn children(&mut self) -> &mut Vec<Node> {
        match self.stack.last_mut() {
            Some(e) => &mut e.children,
            None => &mut self.root,
        }
    }
}

impl Handler for Builder {
    fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
        self.stack.push(Element { name: name.to_string(), attribs: attribs.to_vec(), children: Vec::new() });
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
        if let Some(e) = self.stack.pop() {
            self.children().push(Node::Element(e));
        }
    }
    fn node(&mut self) {
        self.children().push(Node::Other);
    }
}

/// `parseDocument(html).children`.
pub fn parse_document(html_text: &str) -> Vec<Node> {
    let mut b = Builder::default();
    html::parse(html_text, &mut b);
    while !b.stack.is_empty() {
        b.close_tag("");
    }
    b.root
}
