//! An HTML reader that builds the tree htmlparser2 12 `parseDocument(html)` builds with its default (HTML) options,
//! with the domutils helpers the site readers use (textContent, getElementsByTagName, sibling and child walks).
//! Used by extract.rs, the watch's snapshot, the archive reader, feeds discovery and compliance.
//!
//! It is a port of htmlparser2's Tokenizer and Parser and domhandler's DomHandler, state for state: tag and
//! attribute names lowercased, entities decoded in text and attribute values (entities 8's rules, legacy names
//! without a semicolon included), void elements, the implied closes (openImpliesClose), the second `<form>` ignored,
//! `</p>` and `</br>` without an opening tag, SVG and MathML foreign content (self-closing tags, CDATA as text, SVG
//! name casing), raw text in script, style, xmp, iframe, noembed and noframes, entity-decoded text in title and
//! textarea, plaintext, comments (bogus ones too), the doctype, and tags left open at the end.
//!
//! The tree is an arena (`Dom`), so it is cheap to build and to drop, and every walk here is iterative: a page
//! nested thousands of levels deep never overflows the stack.

mod entities;

use entities::ENTITIES;

/// A node's index in its [`Dom`].
pub type NodeId = usize;

/// domhandler's node types (in HTML mode CDATA becomes a comment or text, so there is no CDATA node).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Document,
    /// An element (domhandler's "tag", "script" and "style").
    Element,
    Text,
    Comment,
    /// A processing instruction: in HTML only the doctype (`name` "!doctype", `data` "!DOCTYPE html").
    Directive,
}

/// One node: elements have `name`, `attrs` and `children`; text and comments have `data`.
#[derive(Debug, Clone)]
pub struct Node {
    pub kind: Kind,
    /// The tag name (lowercased; SVG names keep their casing, e.g. "foreignObject"), or the directive's name.
    pub name: String,
    /// The attributes in source order, names lowercased, the first of a repeated name kept (domhandler's attribs).
    pub attrs: Vec<(String, String)>,
    /// Text, comment or directive data.
    pub data: String,
    pub parent: Option<NodeId>,
    pub children: Vec<NodeId>,
    /// The node's position in its parent's children.
    pub index: usize,
}

/// A parsed document: node 0 is the Document.
#[derive(Debug, Clone)]
pub struct Dom {
    nodes: Vec<Node>,
}

impl Dom {
    /// The Document node.
    pub const ROOT: NodeId = 0;

    pub fn root(&self) -> NodeId {
        Self::ROOT
    }

    /// How many nodes (the Document included).
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// No nodes besides the Document.
    pub fn is_empty(&self) -> bool {
        self.nodes.len() <= 1
    }

    pub fn node(&self, id: NodeId) -> &Node {
        &self.nodes[id]
    }

    pub fn kind(&self, id: NodeId) -> Kind {
        self.nodes[id].kind
    }

    pub fn is_element(&self, id: NodeId) -> bool {
        self.nodes[id].kind == Kind::Element
    }

    pub fn is_text(&self, id: NodeId) -> bool {
        self.nodes[id].kind == Kind::Text
    }

    /// The node's name (an element's tag name, a directive's name, "" otherwise): domhandler's `node.name`.
    pub fn name(&self, id: NodeId) -> &str {
        &self.nodes[id].name
    }

    /// An element's tag name; None for other nodes.
    pub fn tag(&self, id: NodeId) -> Option<&str> {
        let n = &self.nodes[id];
        (n.kind == Kind::Element).then_some(n.name.as_str())
    }

    /// `el.attribs[name]` (domutils getAttributeValue): names are lowercase.
    pub fn attr(&self, id: NodeId, name: &str) -> Option<&str> {
        self.nodes[id].attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    pub fn attrs(&self, id: NodeId) -> &[(String, String)] {
        &self.nodes[id].attrs
    }

    /// A text, comment or directive node's data ("" for others).
    pub fn data(&self, id: NodeId) -> &str {
        &self.nodes[id].data
    }

    pub fn parent(&self, id: NodeId) -> Option<NodeId> {
        self.nodes[id].parent
    }

    pub fn children(&self, id: NodeId) -> &[NodeId] {
        &self.nodes[id].children
    }

    /// The element children (`el.children.filter(isTag)`).
    pub fn element_children(&self, id: NodeId) -> impl Iterator<Item = NodeId> + '_ {
        self.nodes[id].children.iter().copied().filter(move |&c| self.is_element(c))
    }

    /// `node.nextSibling`.
    pub fn next_sibling(&self, id: NodeId) -> Option<NodeId> {
        let n = &self.nodes[id];
        self.nodes[n.parent?].children.get(n.index + 1).copied()
    }

    /// `node.previousSibling`.
    pub fn prev_sibling(&self, id: NodeId) -> Option<NodeId> {
        let n = &self.nodes[id];
        let i = n.index.checked_sub(1)?;
        self.nodes[n.parent?].children.get(i).copied()
    }

    /// Every node under `id` (not `id` itself), in document order.
    pub fn descendants(&self, id: NodeId) -> Vec<NodeId> {
        let mut out = Vec::new();
        let mut stack: Vec<NodeId> = self.nodes[id].children.iter().rev().copied().collect();
        while let Some(n) = stack.pop() {
            out.push(n);
            stack.extend(self.nodes[n].children.iter().rev().copied());
        }
        out
    }

    /// domutils `textContent(node)`: the text of every text node under it, comments left out.
    pub fn text_content(&self, id: NodeId) -> String {
        let mut out = String::new();
        let mut stack = vec![id];
        while let Some(n) = stack.pop() {
            let node = &self.nodes[n];
            match node.kind {
                Kind::Text => out.push_str(&node.data),
                Kind::Document | Kind::Element => stack.extend(node.children.iter().rev().copied()),
                Kind::Comment | Kind::Directive => {}
            }
        }
        out
    }

    /// domutils `getElementsByTagName(test, nodes, recurse, limit)`: the elements among `nodes` (and, with
    /// `recurse`, their descendants) whose name passes `test`, in document order, at most `limit`.
    pub fn elements_where(&self, nodes: &[NodeId], recurse: bool, limit: usize, test: impl Fn(&str) -> bool) -> Vec<NodeId> {
        let mut out = Vec::new();
        if limit == 0 {
            return out;
        }
        let mut stack: Vec<NodeId> = nodes.iter().rev().copied().collect();
        while let Some(n) = stack.pop() {
            let node = &self.nodes[n];
            if node.kind == Kind::Element && test(&node.name) {
                out.push(n);
                if out.len() >= limit {
                    break;
                }
            }
            if recurse && !node.children.is_empty() {
                stack.extend(node.children.iter().rev().copied());
            }
        }
        out
    }

    /// domutils `getElementsByTagName(name, root.children)`: the elements named `name` under `root`.
    pub fn get_elements_by_tag_name(&self, name: &str, root: NodeId) -> Vec<NodeId> {
        self.elements_where(&self.nodes[root].children, true, usize::MAX, |n| n == name)
    }
}

/// htmlparser2 `parseDocument(html)` with its default options (HTML mode, entities decoded, names lowercased).
pub fn parse_document(html: &str) -> Dom {
    let mut p = Parser::new(html);
    p.run();
    Dom { nodes: p.nodes }
}

// ---------- tokenizer ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Text,
    BeforeTagName,
    InTagName,
    InSelfClosingTag,
    BeforeClosingTagName,
    InClosingTagName,
    AfterClosingTagName,
    BeforeAttributeName,
    InAttributeName,
    AfterAttributeName,
    BeforeAttributeValue,
    InAttributeValueDq,
    InAttributeValueSq,
    InAttributeValueNq,
    BeforeDeclaration,
    InDeclaration,
    BeforeComment,
    CdataSequence,
    DeclarationSequence,
    InSpecialComment,
    InCommentLike,
    SpecialStartSequence,
    InSpecialTag,
    InPlainText,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Seq {
    Empty,
    Cdata,
    CdataEnd,
    CommentEnd,
    Doctype,
    IframeEnd,
    NoembedEnd,
    NoframesEnd,
    Plaintext,
    ScriptEnd,
    StyleEnd,
    TitleEnd,
    TextareaEnd,
    XmpEnd,
}

impl Seq {
    fn bytes(self) -> &'static [u8] {
        match self {
            Seq::Empty => b"",
            Seq::Cdata => b"CDATA[",
            Seq::CdataEnd => b"]]>",
            Seq::CommentEnd => b"--!>",
            Seq::Doctype => b"doctype",
            Seq::IframeEnd => b"</iframe",
            Seq::NoembedEnd => b"</noembed",
            Seq::NoframesEnd => b"</noframes",
            Seq::Plaintext => b"</plaintext",
            Seq::ScriptEnd => b"</script",
            Seq::StyleEnd => b"</style",
            Seq::TitleEnd => b"</title",
            Seq::TextareaEnd => b"</textarea",
            Seq::XmpEnd => b"</xmp",
        }
    }

    fn at(self, i: usize) -> Option<u8> {
        self.bytes().get(i).copied()
    }

    fn len(self) -> usize {
        self.bytes().len()
    }
}

/// The special (raw text) tag a tag name starting with this lowercase letter may be.
fn special_start(c: u8) -> Option<Seq> {
    match c {
        b'i' => Some(Seq::IframeEnd),
        b'n' => Some(Seq::NoembedEnd),
        b'p' => Some(Seq::Plaintext),
        b's' => Some(Seq::ScriptEnd),
        b't' => Some(Seq::TitleEnd),
        b'x' => Some(Seq::XmpEnd),
        _ => None,
    }
}

fn is_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\n' | b'\t' | 0x0C | b'\r')
}

fn is_end_of_tag_section(c: u8) -> bool {
    c == b'/' || c == b'>' || is_ws(c)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Legacy,
    Attribute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Foreign {
    None,
    Svg,
    MathMl,
}

// ---------- entities ----------

/// The code point a numeric reference stands for (entities' replaceCodePoint).
fn replace_code_point(cp: u64) -> u32 {
    const C1: [u32; 32] = [
        8364, 0, 8218, 402, 8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 0, 381, 0, 0, 8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250, 339, 0, 382, 376,
    ];
    if cp == 0 || (0xD800..=0xDFFF).contains(&cp) || cp > 0x10FFFF {
        return 0xFFFD;
    }
    if (128..=159).contains(&cp) {
        let r = C1[(cp - 128) as usize];
        return if r == 0 { cp as u32 } else { r };
    }
    cp as u32
}

fn entity_exact(name: &[u8]) -> Option<usize> {
    ENTITIES.binary_search_by(|e| e.0.as_bytes().cmp(name)).ok()
}

fn entity_prefix(prefix: &[u8]) -> bool {
    let i = ENTITIES.partition_point(|e| e.0.as_bytes() < prefix);
    ENTITIES.get(i).is_some_and(|e| e.0.as_bytes().starts_with(prefix))
}

/// What a reference starting at `b[amp]` (an `&`) decodes to: its text and how many bytes it covers (with the
/// `&`), as entities' EntityDecoder reads it over the whole rest of the document; None leaves the `&` as text.
fn decode_entity(b: &[u8], amp: usize, mode: Mode) -> Option<(&'static str, Option<char>, usize)> {
    let start = amp + 1;
    if b.get(start) == Some(&b'#') {
        return decode_numeric(b, start + 1).map(|(cp, n)| ("", Some(char::from_u32(cp).unwrap_or('\u{FFFD}')), n));
    }
    // Named: walk the names as the trie does, remembering the last legacy (semicolon-optional) match.
    let mut k = 0usize;
    let mut legacy: Option<(usize, usize)> = None;
    loop {
        let exact = if k > 0 { entity_exact(&b[start..start + k]) } else { None };
        if let Some(e) = exact {
            if ENTITIES[e].2 {
                legacy = Some((e, k));
            }
        }
        if start + k >= b.len() {
            // The end of the input (EntityDecoder.end).
            return legacy.filter(|&(_, l)| mode != Mode::Attribute || l == k).map(|(e, l)| (ENTITIES[e].1, None, l + 1));
        }
        let c = b[start + k];
        if let Some(e) = exact {
            if c == b';' {
                return Some((ENTITIES[e].1, None, k + 2));
            }
        }
        if entity_prefix(&b[start..start + k + 1]) {
            k += 1;
            continue;
        }
        let (e, l) = legacy?;
        if mode == Mode::Attribute {
            let excess = 1 + k - l;
            if exact.is_none() || excess > 1 || c == b'=' || c.is_ascii_alphanumeric() {
                return None;
            }
        }
        return Some((ENTITIES[e].1, None, l + 1));
    }
}

/// `&#…` from `b[at]` (just after the `#`): the code point and the bytes covered from the `&`.
fn decode_numeric(b: &[u8], at: usize) -> Option<(u32, usize)> {
    let mut consumed = 2usize;
    let mut i = at;
    if i >= b.len() {
        return None;
    }
    let hex = b[i] | 0x20 == b'x';
    if hex {
        consumed += 1;
        i += 1;
    }
    let expected = if hex { 3 } else { 2 };
    let mut result: u64 = 0;
    while i < b.len() {
        let c = b[i];
        let d = if c.is_ascii_digit() {
            u64::from(c - b'0')
        } else if hex && (b'a'..=b'f').contains(&(c | 0x20)) {
            u64::from((c | 0x20) - b'a' + 10)
        } else {
            break;
        };
        result = (result * if hex { 16 } else { 10 } + d).min(0x11_0000);
        consumed += 1;
        i += 1;
    }
    if consumed <= expected {
        return None;
    }
    if b.get(i) == Some(&b';') {
        consumed += 1;
    }
    Some((replace_code_point(result), consumed))
}

// ---------- parser ----------

fn is_void(name: &str) -> bool {
    matches!(
        name,
        "area" | "base" | "basefont" | "br" | "col" | "command" | "embed" | "frame" | "hr" | "img" | "input" | "isindex" | "keygen" | "link" | "meta" | "param" | "source" | "track" | "wbr"
    )
}

fn is_integration(name: &str) -> bool {
    matches!(name, "mi" | "mo" | "mn" | "ms" | "mtext" | "annotation-xml" | "foreignObject" | "desc" | "title")
}

/// openImpliesClose: the open elements a new `name` closes.
fn implies_close(name: &str) -> Option<&'static [&'static str]> {
    const FORM: &[&str] = &["input", "option", "optgroup", "select", "button", "datalist", "textarea"];
    const P: &[&str] = &["p"];
    const HEADINGS: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6", "p"];
    const TABLE_SECTION: &[&str] = &["thead", "tbody"];
    const DDT: &[&str] = &["dd", "dt"];
    const RTP: &[&str] = &["rt", "rp"];
    Some(match name {
        "tr" => &["tr", "th", "td"],
        "th" => &["th"],
        "td" => &["thead", "th", "td"],
        "body" => &["head", "link", "script"],
        "a" => &["a"],
        "li" => &["li"],
        "p" => P,
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => HEADINGS,
        "select" | "input" | "output" | "button" | "datalist" | "textarea" => FORM,
        "option" => &["option"],
        "optgroup" => &["optgroup", "option"],
        "dd" | "dt" => DDT,
        "address" | "article" | "aside" | "blockquote" | "details" | "div" | "dl" | "fieldset" | "figcaption" | "figure" | "footer" | "form" | "header" | "hr" | "main" | "nav" | "ol" | "pre" | "section" | "table" | "ul" => P,
        "rt" | "rp" => RTP,
        "tbody" | "tfoot" => TABLE_SECTION,
        _ => return None,
    })
}

fn svg_adjust(name: &str) -> Option<&'static str> {
    Some(match name {
        "altglyph" => "altGlyph",
        "altglyphdef" => "altGlyphDef",
        "altglyphitem" => "altGlyphItem",
        "animatecolor" => "animateColor",
        "animatemotion" => "animateMotion",
        "animatetransform" => "animateTransform",
        "clippath" => "clipPath",
        "feblend" => "feBlend",
        "fecolormatrix" => "feColorMatrix",
        "fecomponenttransfer" => "feComponentTransfer",
        "fecomposite" => "feComposite",
        "feconvolvematrix" => "feConvolveMatrix",
        "fediffuselighting" => "feDiffuseLighting",
        "fedisplacementmap" => "feDisplacementMap",
        "fedistantlight" => "feDistantLight",
        "fedropshadow" => "feDropShadow",
        "feflood" => "feFlood",
        "fefunca" => "feFuncA",
        "fefuncb" => "feFuncB",
        "fefuncg" => "feFuncG",
        "fefuncr" => "feFuncR",
        "fegaussianblur" => "feGaussianBlur",
        "feimage" => "feImage",
        "femerge" => "feMerge",
        "femergenode" => "feMergeNode",
        "femorphology" => "feMorphology",
        "feoffset" => "feOffset",
        "fepointlight" => "fePointLight",
        "fespecularlighting" => "feSpecularLighting",
        "fespotlight" => "feSpotLight",
        "fetile" => "feTile",
        "feturbulence" => "feTurbulence",
        "foreignobject" => "foreignObject",
        "glyphref" => "glyphRef",
        "lineargradient" => "linearGradient",
        "radialgradient" => "radialGradient",
        "textpath" => "textPath",
        _ => return None,
    })
}

struct Parser<'a> {
    src: &'a str,
    b: &'a [u8],
    // Tokenizer.
    state: State,
    section_start: isize,
    index: usize,
    is_special: bool,
    seq: Seq,
    seq_index: usize,
    // Parser.
    tagname: String,
    attribname: String,
    attribvalue: String,
    attribs: Option<Vec<(String, String)>>,
    /// Open element names, innermost last (htmlparser2's `stack`, reversed).
    stack: Vec<String>,
    /// Foreign contexts, innermost last.
    foreign: Vec<Foreign>,
    // DomHandler.
    nodes: Vec<Node>,
    tag_stack: Vec<NodeId>,
    last_node: Option<NodeId>,
}

impl<'a> Parser<'a> {
    fn new(src: &'a str) -> Self {
        Parser {
            src,
            b: src.as_bytes(),
            state: State::Text,
            section_start: 0,
            index: 0,
            is_special: false,
            seq: Seq::Empty,
            seq_index: 0,
            tagname: String::new(),
            attribname: String::new(),
            attribvalue: String::new(),
            attribs: None,
            stack: Vec::new(),
            foreign: vec![Foreign::None],
            nodes: vec![Node { kind: Kind::Document, name: String::new(), attrs: Vec::new(), data: String::new(), parent: None, children: Vec::new(), index: 0 }],
            tag_stack: vec![0],
            last_node: None,
        }
    }

    /// `buffer.slice(start, end)` (a negative start counts from the end, as JavaScript's does).
    fn slice(&self, start: isize, end: usize) -> &'a str {
        let len = self.b.len();
        let s = if start < 0 { len.saturating_sub(start.unsigned_abs()) } else { (start as usize).min(len) };
        let e = end.min(len);
        if s >= e {
            return "";
        }
        self.src.get(s..e).unwrap_or("")
    }

    fn run(&mut self) {
        let len = self.b.len();
        while self.index < len {
            let c = self.b[self.index];
            match self.state {
                State::Text => self.state_text(c),
                State::InPlainText => self.index = len - 1,
                State::SpecialStartSequence => self.state_special_start_sequence(c),
                State::InSpecialTag => self.state_in_special_tag(c),
                State::CdataSequence => self.state_cdata_sequence(c),
                State::DeclarationSequence => self.state_declaration_sequence(c),
                State::InAttributeValueDq => self.handle_in_attribute_value(c, b'"'),
                State::InAttributeName => self.state_in_attribute_name(c),
                State::InCommentLike => self.state_in_comment_like(c),
                State::InSpecialComment => self.state_in_special_comment(c),
                State::BeforeAttributeName => self.state_before_attribute_name(c),
                State::InTagName => self.state_in_tag_name(c),
                State::InClosingTagName => self.state_in_closing_tag_name(c),
                State::BeforeTagName => self.state_before_tag_name(c),
                State::AfterAttributeName => self.state_after_attribute_name(c),
                State::InAttributeValueSq => self.handle_in_attribute_value(c, b'\''),
                State::BeforeAttributeValue => self.state_before_attribute_value(c),
                State::BeforeClosingTagName => self.state_before_closing_tag_name(c),
                State::AfterClosingTagName => self.state_after_closing_tag_name(c),
                State::InAttributeValueNq => self.state_in_attribute_value_nq(c),
                State::InSelfClosingTag => self.state_in_self_closing_tag(c),
                State::InDeclaration => self.state_in_declaration(c),
                State::BeforeDeclaration => self.state_before_declaration(c),
                State::BeforeComment => self.state_before_comment(c),
            }
            self.index += 1;
        }
        self.cleanup();
        self.handle_trailing_data();
        // onend closes what is still open; nothing more is added to the tree.
    }

    fn fast_forward_to(&mut self, c: u8) -> bool {
        let len = self.b.len();
        if let Some(p) = self.b.get(self.index + 1..).and_then(|rest| rest.iter().position(|&x| x == c)) {
            self.index += 1 + p;
            return true;
        }
        self.index = len - 1;
        false
    }

    fn state_text(&mut self, c: u8) {
        if c == b'<' {
            if self.index as isize > self.section_start {
                self.ontext(self.section_start, self.index);
            }
            self.state = State::BeforeTagName;
            self.section_start = self.index as isize;
        } else if c == b'&' {
            self.start_entity();
        }
    }

    fn enter_tag_body(&mut self) {
        if self.seq == Seq::Plaintext {
            self.seq = Seq::Empty;
            self.state = State::InPlainText;
        } else if self.is_special {
            self.state = State::InSpecialTag;
            self.seq_index = 0;
        } else {
            self.state = State::Text;
        }
    }

    fn state_special_start_sequence(&mut self, c: u8) {
        let lower = c | 0x20;
        if self.seq_index < self.seq.len() {
            if Some(lower) == self.seq.at(self.seq_index) {
                self.seq_index += 1;
                return;
            }
            if self.seq_index == 3 {
                if self.seq == Seq::ScriptEnd && Some(lower) == Seq::StyleEnd.at(3) {
                    self.seq = Seq::StyleEnd;
                    self.seq_index = 4;
                    return;
                }
                if self.seq == Seq::TitleEnd && Some(lower) == Seq::TextareaEnd.at(3) {
                    self.seq = Seq::TextareaEnd;
                    self.seq_index = 4;
                    return;
                }
            } else if self.seq_index == 4 && self.seq == Seq::NoembedEnd && Some(lower) == Seq::NoframesEnd.at(4) {
                self.seq = Seq::NoframesEnd;
                self.seq_index = 5;
                return;
            }
        } else if is_end_of_tag_section(c) {
            self.seq_index = 0;
            self.state = State::InTagName;
            self.state_in_tag_name(c);
            return;
        }
        self.is_special = false;
        self.seq = Seq::Empty;
        self.seq_index = 0;
        self.state = State::InTagName;
        self.state_in_tag_name(c);
    }

    fn state_cdata_sequence(&mut self, c: u8) {
        if Some(c) == Seq::Cdata.at(self.seq_index) {
            self.seq_index += 1;
            if self.seq_index == Seq::Cdata.len() {
                self.state = State::InCommentLike;
                self.seq = Seq::CdataEnd;
                self.seq_index = 0;
                self.section_start = self.index as isize + 1;
            }
        } else {
            self.seq_index = 0;
            self.state = State::InSpecialComment;
            self.state_in_special_comment(c);
        }
    }

    fn emit_comment(&mut self, offset: usize) {
        self.oncomment(self.section_start, self.index, offset);
        self.seq_index = 0;
        self.section_start = self.index as isize + 1;
        self.state = State::Text;
    }

    fn state_in_comment_like(&mut self, c: u8) {
        let comment = self.seq == Seq::CommentEnd;
        if comment && self.seq_index <= 1 && self.index as isize == self.section_start + self.seq_index as isize && c == b'>' {
            // An abruptly closed empty comment: `<!-->` or `<!--->`.
            self.emit_comment(self.seq_index);
        } else if comment && self.seq_index == 2 && c == b'>' {
            self.emit_comment(2);
        } else if comment && self.seq_index == self.seq.len() - 1 && c != b'>' {
            self.seq_index = usize::from(c == b'-');
        } else if Some(c) == self.seq.at(self.seq_index) {
            self.seq_index += 1;
            if self.seq_index == self.seq.len() {
                if self.seq == Seq::CdataEnd {
                    self.oncdata(self.section_start, self.index, 2);
                } else {
                    self.oncomment(self.section_start, self.index, 3);
                }
                self.seq_index = 0;
                self.section_start = self.index as isize + 1;
                self.state = State::Text;
            }
        } else if self.seq_index == 0 {
            let first = self.seq.at(0).unwrap_or(0);
            if self.fast_forward_to(first) {
                self.seq_index = 1;
            }
        } else if Some(c) != self.seq.at(self.seq_index - 1) {
            self.seq_index = 0;
        }
    }

    fn state_in_special_tag(&mut self, c: u8) {
        if self.seq_index == self.seq.len() {
            if is_end_of_tag_section(c) {
                let end_of_text = self.index - self.seq.len();
                if self.section_start < end_of_text as isize {
                    self.ontext(self.section_start, end_of_text);
                }
                self.is_special = false;
                self.section_start = end_of_text as isize + 2;
                self.state_in_closing_tag_name(c);
                return;
            }
            self.seq_index = 0;
        }
        if Some(c | 0x20) == self.seq.at(self.seq_index) {
            self.seq_index += 1;
        } else if self.seq_index == 0 {
            if self.seq == Seq::TitleEnd || self.seq == Seq::TextareaEnd {
                if c == b'&' {
                    self.start_entity();
                }
            } else if self.fast_forward_to(b'<') {
                self.seq_index = 1;
            }
        } else {
            self.seq_index = usize::from(c == b'<');
        }
    }

    fn state_before_tag_name(&mut self, c: u8) {
        if c == b'!' {
            self.state = State::BeforeDeclaration;
            self.section_start = self.index as isize + 1;
        } else if c == b'?' {
            self.state = State::InSpecialComment;
            self.section_start = self.index as isize;
        } else if c.is_ascii_alphabetic() {
            self.section_start = self.index as isize;
            let special = if self.in_foreign() { None } else { special_start(c | 0x20) };
            match special {
                None => self.state = State::InTagName,
                Some(s) => {
                    self.is_special = true;
                    self.seq = s;
                    self.seq_index = 3;
                    self.state = State::SpecialStartSequence;
                }
            }
        } else if c == b'/' {
            self.state = State::BeforeClosingTagName;
        } else {
            self.state = State::Text;
            self.state_text(c);
        }
    }

    fn state_in_tag_name(&mut self, c: u8) {
        if is_end_of_tag_section(c) {
            self.onopentagname(self.section_start, self.index);
            self.section_start = -1;
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        }
    }

    fn state_before_closing_tag_name(&mut self, c: u8) {
        if is_ws(c) {
            self.state = State::InSpecialComment;
            self.section_start = self.index as isize;
        } else if c == b'>' {
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        } else {
            self.state = if c.is_ascii_alphabetic() { State::InClosingTagName } else { State::InSpecialComment };
            self.section_start = self.index as isize;
        }
    }

    fn state_in_closing_tag_name(&mut self, c: u8) {
        if is_end_of_tag_section(c) {
            self.onclosetag(self.section_start, self.index);
            self.section_start = -1;
            self.state = State::AfterClosingTagName;
            self.state_after_closing_tag_name(c);
        }
    }

    fn state_after_closing_tag_name(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        }
    }

    fn state_before_attribute_name(&mut self, c: u8) {
        if c == b'>' {
            self.end_open_tag();
            self.enter_tag_body();
            self.section_start = self.index as isize + 1;
        } else if c == b'/' {
            self.state = State::InSelfClosingTag;
        } else if !is_ws(c) {
            self.state = State::InAttributeName;
            self.section_start = self.index as isize;
        }
    }

    fn state_in_self_closing_tag(&mut self, c: u8) {
        if c == b'>' {
            // Parser.onselfclosingtag: self-closing counts only in foreign content.
            if self.in_foreign() {
                self.close_current_tag();
            } else {
                self.end_open_tag();
            }
            self.section_start = self.index as isize + 1;
            self.enter_tag_body();
        } else if !is_ws(c) {
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        }
    }

    fn state_in_attribute_name(&mut self, c: u8) {
        if c == b'=' || is_end_of_tag_section(c) {
            self.attribname = self.slice(self.section_start, self.index).to_lowercase();
            self.section_start = self.index as isize;
            self.state = State::AfterAttributeName;
            self.state_after_attribute_name(c);
        }
    }

    fn state_after_attribute_name(&mut self, c: u8) {
        if c == b'=' {
            self.state = State::BeforeAttributeValue;
        } else if c == b'/' || c == b'>' {
            self.onattribend();
            self.section_start = -1;
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        } else if !is_ws(c) {
            self.onattribend();
            self.state = State::InAttributeName;
            self.section_start = self.index as isize;
        }
    }

    fn state_before_attribute_value(&mut self, c: u8) {
        if c == b'"' {
            self.state = State::InAttributeValueDq;
            self.section_start = self.index as isize + 1;
        } else if c == b'\'' {
            self.state = State::InAttributeValueSq;
            self.section_start = self.index as isize + 1;
        } else if !is_ws(c) {
            self.section_start = self.index as isize;
            self.state = State::InAttributeValueNq;
            self.state_in_attribute_value_nq(c);
        }
    }

    fn handle_in_attribute_value(&mut self, c: u8, quote: u8) {
        if c == quote {
            self.onattribdata(self.section_start, self.index);
            self.section_start = -1;
            self.onattribend();
            self.state = State::BeforeAttributeName;
        } else if c == b'&' {
            self.start_entity();
        }
    }

    fn state_in_attribute_value_nq(&mut self, c: u8) {
        if is_ws(c) || c == b'>' {
            self.onattribdata(self.section_start, self.index);
            self.section_start = -1;
            self.onattribend();
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        } else if c == b'&' {
            self.start_entity();
        }
    }

    fn state_before_declaration(&mut self, c: u8) {
        if c == b'[' {
            self.state = State::CdataSequence;
            self.seq_index = 0;
        } else if c | 0x20 == b'd' {
            self.state = State::DeclarationSequence;
            self.seq = Seq::Doctype;
            self.seq_index = 1;
        } else if c == b'>' {
            self.oncomment(self.section_start, self.index, 0);
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        } else if c == b'-' {
            self.state = State::BeforeComment;
        } else {
            self.state = State::InSpecialComment;
        }
    }

    fn state_declaration_sequence(&mut self, c: u8) {
        if self.seq_index == self.seq.len() {
            self.state = State::InDeclaration;
            self.state_in_declaration(c);
        } else if Some(c | 0x20) == self.seq.at(self.seq_index) {
            self.seq_index += 1;
        } else if c == b'>' {
            self.oncomment(self.section_start, self.index, 0);
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        } else {
            self.state = State::InSpecialComment;
        }
    }

    fn state_in_declaration(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            // Parser.ondeclaration: in HTML only the doctype gets here.
            let value = self.slice(self.section_start, self.index);
            self.add_node(Kind::Directive, "!doctype".into(), Vec::new(), format!("!{value}"));
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        }
    }

    fn state_before_comment(&mut self, c: u8) {
        if c == b'-' {
            self.state = State::InCommentLike;
            self.seq = Seq::CommentEnd;
            self.seq_index = 0;
            self.section_start = self.index as isize + 1;
        } else if c == b'>' {
            self.oncomment(self.section_start, self.index, 0);
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        } else {
            self.state = State::InSpecialComment;
        }
    }

    fn state_in_special_comment(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            self.oncomment(self.section_start, self.index, 0);
            self.state = State::Text;
            self.section_start = self.index as isize + 1;
        }
    }

    /// Decodes the reference at the `&` under the index right away (the document is one buffer) and stays in the
    /// state it was read in: after a decoded reference the index sits on its last byte, otherwise on the `&`
    /// (which stays part of the text), as the tokenizer's InEntity state leaves it.
    fn start_entity(&mut self) {
        let base_text = matches!(self.state, State::Text | State::InSpecialTag);
        let amp = self.index;
        let mode = if base_text { Mode::Legacy } else { Mode::Attribute };
        let Some((text, ch, consumed)) = decode_entity(self.b, amp, mode) else { return };
        let mut buf = [0u8; 4];
        let value = match ch {
            Some(c) => &*c.encode_utf8(&mut buf),
            None => text,
        };
        if base_text {
            if self.section_start < amp as isize {
                self.ontext(self.section_start, amp);
            }
            self.handler_text(value);
        } else {
            if self.section_start < amp as isize {
                self.onattribdata(self.section_start, amp);
            }
            self.attribvalue.push_str(value);
        }
        self.section_start = (amp + consumed) as isize;
        self.index = amp + consumed - 1;
    }

    fn cleanup(&mut self) {
        if self.section_start != self.index as isize {
            if self.state == State::Text || self.state == State::InPlainText || (self.state == State::InSpecialTag && self.seq_index == 0) {
                self.ontext(self.section_start, self.index);
                self.section_start = self.index as isize;
            } else if matches!(self.state, State::InAttributeValueDq | State::InAttributeValueSq | State::InAttributeValueNq) {
                self.onattribdata(self.section_start, self.index);
                self.section_start = self.index as isize;
            }
        }
    }

    fn handle_trailing_data(&mut self) {
        let end = self.b.len();
        if self.state == State::InCommentLike {
            if self.seq == Seq::CdataEnd {
                // Unclosed CDATA in HTML is a bogus comment.
                let start = self.section_start - Seq::Cdata.len() as isize - 1;
                self.oncomment(start, end, 0);
            } else {
                let offset = self.seq_index.min(Seq::CommentEnd.len() - 1);
                self.oncomment(self.section_start, end, offset);
            }
            return;
        }
        match self.state {
            State::BeforeDeclaration | State::InSpecialComment | State::BeforeComment | State::CdataSequence => {
                self.oncomment(self.section_start, end, 0);
                return;
            }
            State::DeclarationSequence => {
                if self.seq_index != Seq::Doctype.len() {
                    self.oncomment(self.section_start, end, 0);
                }
                return;
            }
            State::InDeclaration => return,
            _ => {}
        }
        if self.section_start >= end as isize {
            return;
        }
        match self.state {
            State::InTagName
            | State::BeforeAttributeName
            | State::BeforeAttributeValue
            | State::AfterAttributeName
            | State::InAttributeName
            | State::InAttributeValueSq
            | State::InAttributeValueDq
            | State::InAttributeValueNq
            | State::InClosingTagName => {}
            _ => self.ontext(self.section_start, end),
        }
    }

    // ----- Parser callbacks -----

    fn in_foreign(&self) -> bool {
        self.foreign.last() != Some(&Foreign::None)
    }

    fn ontext(&mut self, start: isize, end: usize) {
        let data = self.slice(start, end);
        self.handler_text(data);
    }

    fn read_tag_name(&self, start: isize, end: usize) -> String {
        let name = self.slice(start, end).to_lowercase();
        if self.foreign.last() == Some(&Foreign::Svg) {
            return svg_adjust(&name).map(str::to_string).unwrap_or(name);
        }
        if self.foreign.len() > 1 {
            if let Some(adj) = svg_adjust(&name) {
                if self.stack.iter().any(|s| s == adj) {
                    return adj.to_string();
                }
            }
        }
        if !self.in_foreign() && name == "image" {
            return "img".into();
        }
        name
    }

    fn onopentagname(&mut self, start: isize, end: usize) {
        let name = self.read_tag_name(start, end);
        self.emit_open_tag(name);
    }

    fn emit_open_tag(&mut self, name: String) {
        if name == "form" && self.stack.iter().any(|s| s == "form") {
            // A second <form> is ignored.
            self.tagname.clear();
            self.attribs = None;
            return;
        }
        if let Some(set) = implies_close(&name) {
            while self.stack.last().is_some_and(|top| set.contains(&top.as_str())) {
                self.pop_element();
            }
        }
        if !is_void(&name) {
            if name == "svg" {
                self.foreign.push(Foreign::Svg);
            } else if name == "math" {
                self.foreign.push(Foreign::MathMl);
            } else if is_integration(&name) {
                self.foreign.push(Foreign::None);
            }
            self.stack.push(name.clone());
        }
        self.tagname = name;
        self.attribs = Some(Vec::new());
    }

    fn end_open_tag(&mut self) {
        if let Some(attrs) = self.attribs.take() {
            let name = self.tagname.clone();
            self.handler_open_tag(name, attrs);
        }
        if is_void(&self.tagname) {
            self.handler_close_tag();
        }
        self.tagname.clear();
    }

    fn onclosetag(&mut self, start: isize, end: usize) {
        let name = self.read_tag_name(start, end);
        if !is_void(&name) {
            if let Some(pos) = self.stack.iter().rposition(|s| *s == name) {
                for _ in pos..self.stack.len() {
                    self.pop_element();
                }
            } else if name == "p" {
                // `</p>` with no <p> open: an empty p.
                self.emit_open_tag("p".into());
                self.close_current_tag();
            }
        } else if name == "br" {
            self.handler_open_tag("br".into(), Vec::new());
            self.handler_close_tag();
        }
    }

    fn pop_element(&mut self) {
        let Some(name) = self.stack.pop() else { return };
        if name == "math" || name == "svg" || is_integration(&name) {
            self.foreign.pop();
        }
        self.handler_close_tag();
    }

    fn close_current_tag(&mut self) {
        let name = self.tagname.clone();
        self.end_open_tag();
        if self.stack.last().is_some_and(|top| *top == name) {
            self.pop_element();
        }
    }

    fn onattribdata(&mut self, start: isize, end: usize) {
        let s = self.slice(start, end);
        self.attribvalue.push_str(s);
    }

    fn onattribend(&mut self) {
        let value = std::mem::take(&mut self.attribvalue);
        if let Some(attrs) = self.attribs.as_mut() {
            if !attrs.iter().any(|(k, _)| *k == self.attribname) {
                attrs.push((self.attribname.clone(), value));
            }
        }
    }

    fn oncomment(&mut self, start: isize, end: usize, offset: usize) {
        let data = self.slice(start, end.saturating_sub(offset));
        self.handler_comment(data);
        self.last_node = None;
    }

    fn oncdata(&mut self, start: isize, end: usize, offset: usize) {
        let value = self.slice(start, end.saturating_sub(offset));
        if self.in_foreign() {
            self.handler_text(value);
        } else {
            self.handler_comment(&format!("[CDATA[{value}]]"));
            self.last_node = None;
        }
    }

    // ----- DomHandler -----

    fn add_node(&mut self, kind: Kind, name: String, attrs: Vec<(String, String)>, data: String) -> NodeId {
        let parent = *self.tag_stack.last().unwrap_or(&0);
        let id = self.nodes.len();
        let index = self.nodes[parent].children.len();
        self.nodes.push(Node { kind, name, attrs, data, parent: Some(parent), children: Vec::new(), index });
        self.nodes[parent].children.push(id);
        self.last_node = None;
        id
    }

    fn handler_open_tag(&mut self, name: String, attrs: Vec<(String, String)>) {
        let id = self.add_node(Kind::Element, name, attrs, String::new());
        self.tag_stack.push(id);
    }

    fn handler_close_tag(&mut self) {
        self.last_node = None;
        if self.tag_stack.len() > 1 {
            self.tag_stack.pop();
        }
    }

    fn handler_text(&mut self, data: &str) {
        if let Some(last) = self.last_node {
            if self.nodes[last].kind == Kind::Text {
                self.nodes[last].data.push_str(data);
                return;
            }
        }
        let id = self.add_node(Kind::Text, String::new(), Vec::new(), data.to_string());
        self.last_node = Some(id);
    }

    fn handler_comment(&mut self, data: &str) {
        if let Some(last) = self.last_node {
            if self.nodes[last].kind == Kind::Comment {
                self.nodes[last].data.push_str(data);
                return;
            }
        }
        let id = self.add_node(Kind::Comment, String::new(), Vec::new(), data.to_string());
        self.last_node = Some(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dump(dom: &Dom, id: NodeId, out: &mut String) {
        for &c in dom.children(id) {
            let n = dom.node(c);
            match n.kind {
                Kind::Text => out.push_str(&format!("[{}]", n.data)),
                Kind::Comment => out.push_str(&format!("<!--{}-->", n.data)),
                Kind::Directive => out.push_str(&format!("<?{}|{}>", n.name, n.data)),
                Kind::Element => {
                    out.push('<');
                    out.push_str(&n.name);
                    for (k, v) in &n.attrs {
                        out.push_str(&format!(" {k}={v:?}"));
                    }
                    out.push('>');
                    dump(dom, c, out);
                    out.push_str(&format!("</{}>", n.name));
                }
                Kind::Document => {}
            }
        }
    }

    fn tree(html: &str) -> String {
        let dom = parse_document(html);
        let mut s = String::new();
        dump(&dom, dom.root(), &mut s);
        s
    }

    #[test]
    fn implied_closes_and_entities() {
        assert_eq!(tree("<p>a<div>b</div>"), "<p>[a]</p><div>[b]</div>");
        assert_eq!(tree("<ul><li>a<li>b</ul>"), "<ul><li>[a]</li><li>[b]</li></ul>");
        assert_eq!(tree("<P CLASS=x>&amp &lt;b&gt; &copy2024 &#65;&#x42;"), "<p class=\"x\">[& <b> ©2024 AB]</p>");
        assert_eq!(tree("<a href=\"?a=1&amp=2&copy=3\">x</a>"), "<a href=\"?a=1&amp=2&copy=3\">[x]</a>");
        assert_eq!(tree("<script>if (a < b) { x = \"</div>\" }</script>"), "<script>[if (a < b) { x = \"</div>\" }]</script>");
        assert_eq!(tree("<title>A &amp; B</title>"), "<title>[A & B]</title>");
        assert_eq!(tree("<!DOCTYPE html><!-- hi --><br>"), "<?!doctype|!DOCTYPE html><!-- hi --><br></br>");
        assert_eq!(tree("</p>x</br>"), "<p></p>[x]<br></br>");
        assert_eq!(tree("<svg><path/><foreignobject>x</foreignobject></svg>"), "<svg><path></path><foreignObject>[x]</foreignObject></svg>");
    }

    #[test]
    fn deep_nesting_does_not_overflow() {
        let html = "<div>".repeat(200_000);
        let dom = parse_document(&html);
        assert_eq!(dom.len(), 200_001);
        assert_eq!(dom.text_content(dom.root()), "");
        assert_eq!(dom.descendants(dom.root()).len(), 200_000);
    }
}
