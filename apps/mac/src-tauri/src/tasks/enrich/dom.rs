//! domhandler's tree from htmlparser2's events (`parseDocument(html)`), as extract.ts reads it: elements with their
//! lower-cased names and attributes (first one wins), text (adjacent text is one node) and the nodes a comment or
//! declaration leaves (no text, no children). The parser is the site audit's port (site_audit/html.rs).

use crate::tasks::site_audit::html::{self, Handler};

#[derive(Debug, Clone)]
pub enum Kind {
    Text(String),
    /// A comment, CDATA or directive.
    Other,
    Element { name: String, attrs: Vec<(String, String)> },
}

#[derive(Debug, Clone)]
pub struct Node {
    pub kind: Kind,
    pub children: Vec<usize>,
    pub parent: Option<usize>,
}

/// The document: node 0 is the root.
pub struct Doc {
    pub nodes: Vec<Node>,
}

struct Builder {
    nodes: Vec<Node>,
    stack: Vec<usize>,
}

impl Builder {
    fn cur(&self) -> usize {
        *self.stack.last().unwrap_or(&0)
    }
    fn push(&mut self, kind: Kind) -> usize {
        let parent = self.cur();
        let id = self.nodes.len();
        self.nodes.push(Node { kind, children: Vec::new(), parent: Some(parent) });
        self.nodes[parent].children.push(id);
        id
    }
}

impl Handler for Builder {
    fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
        let id = self.push(Kind::Element { name: name.to_string(), attrs: attribs.to_vec() });
        self.stack.push(id);
    }
    fn text(&mut self, text: &str) {
        let cur = self.cur();
        if let Some(&last) = self.nodes[cur].children.last() {
            if let Kind::Text(t) = &mut self.nodes[last].kind {
                t.push_str(text);
                return;
            }
        }
        self.push(Kind::Text(text.to_string()));
    }
    fn close_tag(&mut self, _name: &str) {
        self.stack.pop();
    }
    fn node(&mut self) {
        self.push(Kind::Other);
    }
}

impl Doc {
    pub fn parse(html_text: &str) -> Doc {
        let mut b = Builder { nodes: vec![Node { kind: Kind::Other, children: Vec::new(), parent: None }], stack: Vec::new() };
        html::parse(html_text, &mut b);
        Doc { nodes: b.nodes }
    }

    pub fn root(&self) -> usize {
        0
    }

    pub fn name(&self, n: usize) -> Option<&str> {
        match &self.nodes[n].kind {
            Kind::Element { name, .. } => Some(name),
            _ => None,
        }
    }

    pub fn is_element(&self, n: usize) -> bool {
        matches!(self.nodes[n].kind, Kind::Element { .. })
    }

    pub fn text(&self, n: usize) -> Option<&str> {
        match &self.nodes[n].kind {
            Kind::Text(t) => Some(t),
            _ => None,
        }
    }

    pub fn attr(&self, n: usize, key: &str) -> Option<&str> {
        match &self.nodes[n].kind {
            Kind::Element { attrs, .. } => attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str()),
            _ => None,
        }
    }

    pub fn children(&self, n: usize) -> &[usize] {
        &self.nodes[n].children
    }

    pub fn element_children(&self, n: usize) -> Vec<usize> {
        self.nodes[n].children.iter().copied().filter(|&c| self.is_element(c)).collect()
    }

    pub fn next_sibling(&self, n: usize) -> Option<usize> {
        let p = self.nodes[n].parent?;
        let sibs = &self.nodes[p].children;
        let i = sibs.iter().position(|&c| c == n)?;
        sibs.get(i + 1).copied()
    }
}
