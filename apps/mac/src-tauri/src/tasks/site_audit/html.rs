//! htmlparser2 12.0.0's streaming parser (Tokenizer.ts + Parser.ts) in HTML mode with its default options, as
//! @climbos/seo's page analyzer uses it: lowercased tag and attribute names, decoded entities (`entities` 8's
//! EntityDecoder: legacy names without a semicolon in text, stricter rules in attribute values, numeric references
//! with the windows-1252 fix-ups), implied closes (`openImpliesClose`), void elements, SVG/MathML foreign contexts,
//! raw-text special tags (script, style, title, textarea, iframe, noembed, noframes, xmp, plaintext) and the
//! comment, CDATA and declaration rules. Only the events the analyzer uses are reported: open tags (with their
//! attributes in order, first one wins), text and close tags, in exactly the pieces htmlparser2 emits them.
//!
//! The whole document is written in one chunk, as `parser.write(html); parser.end()` does. Positions are byte
//! offsets into the UTF-8 text: every character the state machine looks at is ASCII, so slices always fall on
//! character boundaries.

/// What the parser reports.
pub trait Handler {
    fn open_tag(&mut self, _name: &str, _attribs: &[(String, String)]) {}
    fn text(&mut self, _text: &str) {}
    fn close_tag(&mut self, _name: &str) {}
    /// A comment, CDATA section (read as a comment in HTML), bogus comment or declaration ended: domhandler adds a
    /// node there, so text on either side is two text nodes, not one (models/text.ts pageText's `textOf` joins them
    /// with a space).
    fn node(&mut self) {}
}

/// Parses `html` and reports its events to `h` (`new Parser(h).write(html); .end()`).
pub fn parse(html: &str, h: &mut dyn Handler) {
    let mut p = Parser::new(html, h);
    p.run();
}

/// The events as `[["open", name, [[k, v], ...]], ["text", t], ["close", name]]` (the parity fixture's trace).
pub fn trace(html: &str) -> serde_json::Value {
    struct T(Vec<serde_json::Value>);
    impl Handler for T {
        fn open_tag(&mut self, name: &str, attribs: &[(String, String)]) {
            let a: Vec<serde_json::Value> = attribs.iter().map(|(k, v)| serde_json::json!([k, v])).collect();
            self.0.push(serde_json::json!(["open", name, a]));
        }
        fn text(&mut self, text: &str) {
            self.0.push(serde_json::json!(["text", text]));
        }
        fn close_tag(&mut self, name: &str) {
            self.0.push(serde_json::json!(["close", name]));
        }
    }
    let mut t = T(Vec::new());
    parse(html, &mut t);
    serde_json::Value::Array(t.0)
}

// ---------------------------------------------------------------- tables (Parser.ts)

fn open_implies_close(name: &str) -> Option<&'static [&'static str]> {
    const FORM: &[&str] = &["input", "option", "optgroup", "select", "button", "datalist", "textarea"];
    const P: &[&str] = &["p"];
    const HEADING: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6", "p"];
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
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => HEADING,
        "select" | "input" | "output" | "button" | "datalist" | "textarea" => FORM,
        "option" => &["option"],
        "optgroup" => &["optgroup", "option"],
        "dd" | "dt" => DDT,
        "address" | "article" | "aside" | "blockquote" | "details" | "div" | "dl" | "fieldset" | "figcaption" | "figure" | "footer" | "form" | "header" | "hr" | "main"
        | "nav" | "ol" | "pre" | "section" | "table" | "ul" => P,
        "rt" | "rp" => RTP,
        "tbody" | "tfoot" => TABLE_SECTION,
        _ => return None,
    })
}

fn is_void(name: &str) -> bool {
    matches!(
        name,
        "area" | "base" | "basefont" | "br" | "col" | "command" | "embed" | "frame" | "hr" | "img" | "input" | "isindex" | "keygen" | "link" | "meta" | "param" | "source" | "track" | "wbr"
    )
}

fn is_html_integration(name: &str) -> bool {
    matches!(name, "mi" | "mo" | "mn" | "ms" | "mtext" | "annotation-xml" | "foreignObject" | "desc" | "title")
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Foreign {
    None,
    Svg,
    MathMl,
}

// ---------------------------------------------------------------- tokenizer tables (Tokenizer.ts)

const CDATA: &[u8] = b"CDATA[";
const CDATA_END: &[u8] = b"]]>";
const COMMENT_END: &[u8] = b"--!>";
const DOCTYPE: &[u8] = b"doctype";
const IFRAME_END: &[u8] = b"</iframe";
const NOEMBED_END: &[u8] = b"</noembed";
const NOFRAMES_END: &[u8] = b"</noframes";
const PLAINTEXT: &[u8] = b"</plaintext";
const SCRIPT_END: &[u8] = b"</script";
const STYLE_END: &[u8] = b"</style";
const TITLE_END: &[u8] = b"</title";
const TEXTAREA_END: &[u8] = b"</textarea";
const XMP_END: &[u8] = b"</xmp";
const EMPTY: &[u8] = b"";

fn special_start(c: u8) -> Option<&'static [u8]> {
    match c {
        b'i' => Some(IFRAME_END),
        b'n' => Some(NOEMBED_END),
        b'p' => Some(PLAINTEXT),
        b's' => Some(SCRIPT_END),
        b't' => Some(TITLE_END),
        b'x' => Some(XMP_END),
        _ => None,
    }
}

fn same(a: &[u8], b: &[u8]) -> bool {
    std::ptr::eq(a.as_ptr(), b.as_ptr()) && a.len() == b.len()
}

fn is_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\n' | b'\t' | 0x0c | b'\r')
}

fn is_end_of_tag_section(c: u8) -> bool {
    c == b'/' || c == b'>' || is_ws(c)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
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
    InEntity,
}

// ---------------------------------------------------------------- entities (entities 8 decode.ts)

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Legacy,
    Attribute,
}

fn entity(key: &str) -> Option<(u32, u32)> {
    markup5ever::data::NAMED_ENTITIES.get(key).copied()
}

/// The value of a complete name (`name;` is an entity).
fn named_value(name: &str) -> Option<(u32, u32)> {
    if name.is_empty() {
        return None;
    }
    entity(&format!("{name};")).filter(|v| v.0 != 0)
}

/// True when the name may end without a semicolon (a legacy entity).
fn is_legacy(name: &str) -> bool {
    !name.is_empty() && entity(name).is_some_and(|v| v.0 != 0)
}

fn is_prefix(name: &str) -> bool {
    entity(name).is_some()
}

/// decode-codepoint.ts `replaceCodePoint`.
fn replace_code_point(cp: u64) -> u32 {
    const C1: [u32; 32] = [8364, 0, 8218, 402, 8222, 8230, 8224, 8225, 710, 8240, 352, 8249, 338, 0, 381, 0, 0, 8216, 8217, 8220, 8221, 8226, 8211, 8212, 732, 8482, 353, 8250, 339, 0, 382, 376];
    if cp == 0 || (0xd800..=0xdfff).contains(&cp) || cp > 0x10ffff {
        return 0xfffd;
    }
    if (128..=159).contains(&cp) {
        let r = C1[(cp - 128) as usize];
        return if r == 0 { cp as u32 } else { r };
    }
    cp as u32
}

/// Where a reference stands when the input runs out (EntityDecoder.end()).
enum Pending {
    Named { result: Option<String>, at_node: bool },
    Numeric { digits: bool, value: u64, consumed: usize },
    NumericStart,
}

/// One reference's outcome: emit these code points having consumed `n` bytes from the `&`, nothing (0), or the input
/// ended mid-reference.
enum Decoded {
    Emit(Vec<u32>, usize),
    Nothing,
    Incomplete(Pending),
}

fn value_points(v: (u32, u32)) -> Vec<u32> {
    if v.1 == 0 {
        vec![v.0]
    } else {
        vec![v.0, v.1]
    }
}

/// Decodes the reference whose `&` is at `amp`.
fn decode(buf: &[u8], amp: usize, mode: Mode) -> Decoded {
    let mut off = amp + 1;
    if buf.get(off) == Some(&b'#') {
        off += 1;
        let mut consumed = 2;
        if off >= buf.len() {
            return Decoded::Incomplete(Pending::NumericStart);
        }
        let hex = buf[off] | 0x20 == b'x';
        if hex {
            off += 1;
            consumed += 1;
        }
        let expected = if hex { 3 } else { 2 };
        let mut value: u64 = 0;
        while off < buf.len() {
            let c = buf[off];
            let digit = if c.is_ascii_digit() {
                Some((c - b'0') as u64)
            } else if hex && (b'a'..=b'f').contains(&(c | 0x20)) {
                Some(((c | 0x20) - b'a' + 10) as u64)
            } else {
                None
            };
            match digit {
                Some(d) => {
                    value = value.saturating_mul(if hex { 16 } else { 10 }).saturating_add(d);
                    consumed += 1;
                    off += 1;
                }
                None => {
                    if consumed <= expected {
                        return Decoded::Nothing;
                    }
                    if c == b';' {
                        consumed += 1;
                    }
                    return Decoded::Emit(vec![replace_code_point(value)], consumed);
                }
            }
        }
        return Decoded::Incomplete(Pending::Numeric { digits: consumed > expected, value, consumed });
    }

    // A named reference: walk the names while the text is a prefix of one, remembering the last legacy match.
    let mut name = String::new();
    let mut result: Option<String> = None;
    let mut consumed = 1usize;
    let mut excess = 1usize;
    loop {
        let has_value = named_value(&name).is_some();
        if off >= buf.len() {
            if has_value && is_legacy(&name) {
                result = Some(name.clone());
            }
            let at_node = result.as_deref() == Some(name.as_str());
            return Decoded::Incomplete(Pending::Named { result, at_node });
        }
        let c = buf[off];
        if has_value {
            if is_legacy(&name) {
                result = Some(name.clone());
                consumed += excess - 1;
                excess = 1;
            }
            if c == b';' {
                return Decoded::Emit(value_points(named_value(&name).unwrap()), consumed + excess);
            }
        }
        let next = if c.is_ascii() && c != 0 { Some(format!("{name}{}", c as char)) } else { None };
        match next.filter(|n| is_prefix(n)) {
            Some(n) => {
                name = n;
                off += 1;
                excess += 1;
            }
            None => {
                let Some(r) = result else { return Decoded::Nothing };
                if mode == Mode::Attribute && (!has_value || excess > 1 || c == b'=' || c.is_ascii_alphanumeric()) {
                    return Decoded::Nothing;
                }
                return Decoded::Emit(value_points(named_value(&r).unwrap()), consumed);
            }
        }
    }
}

// ---------------------------------------------------------------- the parser

struct Parser<'a, 'h> {
    s: &'a str,
    buf: &'a [u8],
    h: &'h mut dyn Handler,
    // Tokenizer
    state: State,
    base_state: State,
    section_start: isize,
    index: isize,
    entity_start: isize,
    entity_mode: Mode,
    pending: Option<Pending>,
    is_special: bool,
    seq: &'static [u8],
    seq_index: usize,
    // Parser
    tagname: String,
    attribname: String,
    attribvalue: String,
    attribs: Option<Vec<(String, String)>>,
    stack: Vec<String>,
    foreign: Vec<Foreign>,
}

impl<'a, 'h> Parser<'a, 'h> {
    fn new(s: &'a str, h: &'h mut dyn Handler) -> Self {
        Parser {
            s,
            buf: s.as_bytes(),
            h,
            state: State::Text,
            base_state: State::Text,
            section_start: 0,
            index: 0,
            entity_start: 0,
            entity_mode: Mode::Legacy,
            pending: None,
            is_special: false,
            seq: EMPTY,
            seq_index: 0,
            tagname: String::new(),
            attribname: String::new(),
            attribvalue: String::new(),
            attribs: None,
            stack: Vec::new(),
            foreign: vec![Foreign::None],
        }
    }

    fn len(&self) -> isize {
        self.buf.len() as isize
    }

    /// Parser.getSlice: JavaScript's `slice` (a negative start counts from the end).
    fn slice(&self, start: isize, end: isize) -> String {
        if start == end {
            return String::new();
        }
        let len = self.len();
        let mut st = if start < 0 { (len + start).max(0) } else { start.min(len) };
        let en = end.clamp(0, len);
        while st > 0 && !self.s.is_char_boundary(st as usize) {
            st -= 1;
        }
        if st >= en {
            return String::new();
        }
        self.s[st as usize..en as usize].to_string()
    }

    fn run(&mut self) {
        while self.index < self.len() {
            let c = self.buf[self.index as usize];
            match self.state {
                State::Text => self.state_text(c),
                State::InPlainText => self.index = self.len() - 1,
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
                State::InEntity => self.state_in_entity(),
            }
            self.index += 1;
        }
        self.cleanup();
        self.finish();
    }

    // ---------------------------------------------------------------- tokenizer states

    fn fast_forward_to(&mut self, c: u8) -> bool {
        loop {
            self.index += 1;
            if self.index >= self.len() {
                break;
            }
            if self.buf[self.index as usize] == c {
                return true;
            }
        }
        self.index = self.len() - 1;
        false
    }

    fn state_text(&mut self, c: u8) {
        if c == b'<' {
            if self.index > self.section_start {
                self.on_text(self.section_start, self.index);
            }
            self.state = State::BeforeTagName;
            self.section_start = self.index;
        } else if c == b'&' {
            self.start_entity();
        }
    }

    fn enter_tag_body(&mut self) {
        if same(self.seq, PLAINTEXT) {
            self.seq = EMPTY;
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
            if lower == self.seq[self.seq_index] {
                self.seq_index += 1;
                return;
            }
            if self.seq_index == 3 {
                if same(self.seq, SCRIPT_END) && lower == STYLE_END[3] {
                    self.seq = STYLE_END;
                    self.seq_index = 4;
                    return;
                }
                if same(self.seq, TITLE_END) && lower == TEXTAREA_END[3] {
                    self.seq = TEXTAREA_END;
                    self.seq_index = 4;
                    return;
                }
            } else if self.seq_index == 4 && same(self.seq, NOEMBED_END) && lower == NOFRAMES_END[4] {
                self.seq = NOFRAMES_END;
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
        self.seq = EMPTY;
        self.seq_index = 0;
        self.state = State::InTagName;
        self.state_in_tag_name(c);
    }

    fn state_cdata_sequence(&mut self, c: u8) {
        if c == CDATA[self.seq_index] {
            self.seq_index += 1;
            if self.seq_index == CDATA.len() {
                self.state = State::InCommentLike;
                self.seq = CDATA_END;
                self.seq_index = 0;
                self.section_start = self.index + 1;
            }
        } else {
            self.seq_index = 0;
            self.state = State::InSpecialComment;
            self.state_in_special_comment(c);
        }
    }

    fn emit_comment(&mut self, _offset: usize) {
        self.h.node();
        self.seq_index = 0;
        self.section_start = self.index + 1;
        self.state = State::Text;
    }

    fn state_in_comment_like(&mut self, c: u8) {
        let comment = same(self.seq, COMMENT_END);
        if comment && self.seq_index <= 1 && self.index == self.section_start + self.seq_index as isize && c == b'>' {
            self.emit_comment(self.seq_index);
        } else if comment && self.seq_index == 2 && c == b'>' {
            self.emit_comment(2);
        } else if comment && self.seq_index == self.seq.len() - 1 && c != b'>' {
            self.seq_index = usize::from(c == b'-');
        } else if c == self.seq[self.seq_index] {
            self.seq_index += 1;
            if self.seq_index == self.seq.len() {
                if same(self.seq, CDATA_END) {
                    self.on_cdata(self.section_start, self.index, 2);
                }
                self.seq_index = 0;
                self.section_start = self.index + 1;
                self.state = State::Text;
            }
        } else if self.seq_index == 0 {
            if self.fast_forward_to(self.seq[0]) {
                self.seq_index = 1;
            }
        } else if c != self.seq[self.seq_index - 1] {
            self.seq_index = 0;
        }
    }

    fn state_in_special_tag(&mut self, c: u8) {
        if self.seq_index == self.seq.len() {
            if is_end_of_tag_section(c) {
                let end_of_text = self.index - self.seq.len() as isize;
                if self.section_start < end_of_text {
                    self.on_text(self.section_start, end_of_text);
                }
                self.is_special = false;
                self.section_start = end_of_text + 2;
                self.state_in_closing_tag_name(c);
                return;
            }
            self.seq_index = 0;
        }
        if (c | 0x20) == self.seq[self.seq_index] {
            self.seq_index += 1;
        } else if self.seq_index == 0 {
            if same(self.seq, TITLE_END) || same(self.seq, TEXTAREA_END) {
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
            self.section_start = self.index + 1;
        } else if c == b'?' {
            self.state = State::InSpecialComment;
            self.section_start = self.index;
        } else if c.is_ascii_alphabetic() {
            self.section_start = self.index;
            let special = if self.in_foreign() { None } else { special_start(c | 0x20) };
            match special {
                None => self.state = State::InTagName,
                Some(seq) => {
                    self.is_special = true;
                    self.seq = seq;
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
            self.on_open_tag_name(self.section_start, self.index);
            self.section_start = -1;
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        }
    }

    fn state_before_closing_tag_name(&mut self, c: u8) {
        if is_ws(c) {
            self.state = State::InSpecialComment;
            self.section_start = self.index;
        } else if c == b'>' {
            self.state = State::Text;
            self.section_start = self.index + 1;
        } else {
            self.state = if c.is_ascii_alphabetic() { State::InClosingTagName } else { State::InSpecialComment };
            self.section_start = self.index;
        }
    }

    fn state_in_closing_tag_name(&mut self, c: u8) {
        if is_end_of_tag_section(c) {
            self.on_close_tag(self.section_start, self.index);
            self.section_start = -1;
            self.state = State::AfterClosingTagName;
            self.state_after_closing_tag_name(c);
        }
    }

    fn state_after_closing_tag_name(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            self.state = State::Text;
            self.section_start = self.index + 1;
        }
    }

    fn state_before_attribute_name(&mut self, c: u8) {
        if c == b'>' {
            self.end_open_tag();
            self.enter_tag_body();
            self.section_start = self.index + 1;
        } else if c == b'/' {
            self.state = State::InSelfClosingTag;
        } else if !is_ws(c) {
            self.state = State::InAttributeName;
            self.section_start = self.index;
        }
    }

    fn state_in_self_closing_tag(&mut self, c: u8) {
        if c == b'>' {
            self.on_self_closing_tag();
            self.section_start = self.index + 1;
            self.enter_tag_body();
        } else if !is_ws(c) {
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        }
    }

    fn state_in_attribute_name(&mut self, c: u8) {
        if c == b'=' || is_end_of_tag_section(c) {
            self.attribname = self.slice(self.section_start, self.index).to_lowercase();
            self.section_start = self.index;
            self.state = State::AfterAttributeName;
            self.state_after_attribute_name(c);
        }
    }

    fn state_after_attribute_name(&mut self, c: u8) {
        if c == b'=' {
            self.state = State::BeforeAttributeValue;
        } else if c == b'/' || c == b'>' {
            self.on_attrib_end();
            self.section_start = -1;
            self.state = State::BeforeAttributeName;
            self.state_before_attribute_name(c);
        } else if !is_ws(c) {
            self.on_attrib_end();
            self.state = State::InAttributeName;
            self.section_start = self.index;
        }
    }

    fn state_before_attribute_value(&mut self, c: u8) {
        if c == b'"' {
            self.state = State::InAttributeValueDq;
            self.section_start = self.index + 1;
        } else if c == b'\'' {
            self.state = State::InAttributeValueSq;
            self.section_start = self.index + 1;
        } else if !is_ws(c) {
            self.section_start = self.index;
            self.state = State::InAttributeValueNq;
            self.state_in_attribute_value_nq(c);
        }
    }

    fn handle_in_attribute_value(&mut self, c: u8, quote: u8) {
        if c == quote {
            self.on_attrib_data(self.section_start, self.index);
            self.section_start = -1;
            self.on_attrib_end();
            self.state = State::BeforeAttributeName;
        } else if c == b'&' {
            self.start_entity();
        }
    }

    fn state_in_attribute_value_nq(&mut self, c: u8) {
        if is_ws(c) || c == b'>' {
            self.on_attrib_data(self.section_start, self.index);
            self.section_start = -1;
            self.on_attrib_end();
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
        } else if (c | 0x20) == DOCTYPE[0] {
            self.state = State::DeclarationSequence;
            self.seq = DOCTYPE;
            self.seq_index = 1;
        } else if c == b'>' {
            self.state = State::Text;
            self.section_start = self.index + 1;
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
        } else if (c | 0x20) == self.seq[self.seq_index] {
            self.seq_index += 1;
        } else if c == b'>' {
            self.state = State::Text;
            self.section_start = self.index + 1;
        } else {
            self.state = State::InSpecialComment;
        }
    }

    fn state_in_declaration(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            self.h.node();
            self.state = State::Text;
            self.section_start = self.index + 1;
        }
    }

    fn state_before_comment(&mut self, c: u8) {
        if c == b'-' {
            self.state = State::InCommentLike;
            self.seq = COMMENT_END;
            self.seq_index = 0;
            self.section_start = self.index + 1;
        } else if c == b'>' {
            self.state = State::Text;
            self.section_start = self.index + 1;
        } else {
            self.state = State::InSpecialComment;
        }
    }

    fn state_in_special_comment(&mut self, c: u8) {
        if c == b'>' || self.fast_forward_to(b'>') {
            self.h.node();
            self.state = State::Text;
            self.section_start = self.index + 1;
        }
    }

    fn start_entity(&mut self) {
        self.base_state = self.state;
        self.state = State::InEntity;
        self.entity_start = self.index;
        self.entity_mode = if matches!(self.base_state, State::Text | State::InSpecialTag) { Mode::Legacy } else { Mode::Attribute };
    }

    fn state_in_entity(&mut self) {
        match decode(self.buf, self.entity_start as usize, self.entity_mode) {
            Decoded::Emit(cps, consumed) => {
                self.state = self.base_state;
                for cp in cps {
                    self.emit_code_point(cp, consumed);
                }
            }
            Decoded::Nothing => {
                self.state = self.base_state;
                self.index -= 1;
            }
            Decoded::Incomplete(p) => {
                self.pending = Some(p);
                self.index = self.len() - 1;
            }
        }
    }

    fn emit_code_point(&mut self, cp: u32, consumed: usize) {
        let ch = char::from_u32(cp).unwrap_or('\u{fffd}').to_string();
        if !matches!(self.base_state, State::Text | State::InSpecialTag) {
            if self.section_start < self.entity_start {
                self.on_attrib_data(self.section_start, self.entity_start);
            }
            self.section_start = self.entity_start + consumed as isize;
            self.index = self.section_start - 1;
            self.attribvalue.push_str(&ch);
        } else {
            if self.section_start < self.entity_start {
                self.on_text(self.section_start, self.entity_start);
            }
            self.section_start = self.entity_start + consumed as isize;
            self.index = self.section_start - 1;
            self.h.text(&ch);
        }
    }

    fn cleanup(&mut self) {
        if self.section_start != self.index {
            if self.state == State::Text || self.state == State::InPlainText || (self.state == State::InSpecialTag && self.seq_index == 0) {
                self.on_text(self.section_start, self.index);
                self.section_start = self.index;
            } else if matches!(self.state, State::InAttributeValueDq | State::InAttributeValueSq | State::InAttributeValueNq) {
                self.on_attrib_data(self.section_start, self.index);
                self.section_start = self.index;
            }
        }
    }

    fn finish(&mut self) {
        if self.state == State::InEntity {
            // EntityDecoder.end()
            match self.pending.take() {
                Some(Pending::Named { result: Some(r), at_node }) if self.entity_mode != Mode::Attribute || at_node => {
                    let consumed = 1 + r.len();
                    for cp in value_points(named_value(&r).unwrap()) {
                        self.emit_code_point(cp, consumed);
                    }
                }
                Some(Pending::Numeric { digits: true, value, consumed }) => self.emit_code_point(replace_code_point(value), consumed),
                _ => {}
            }
            self.state = self.base_state;
        }
        self.handle_trailing_data();
        self.on_end();
    }

    fn handle_trailing_data(&mut self) {
        let end = self.len();
        if self.state == State::InCommentLike {
            return;
        }
        if matches!(self.state, State::BeforeDeclaration | State::InSpecialComment | State::BeforeComment | State::CdataSequence | State::DeclarationSequence | State::InDeclaration) {
            return;
        }
        if self.section_start >= end {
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
            _ => self.on_text(self.section_start, end),
        }
    }

    // ---------------------------------------------------------------- Parser.ts callbacks

    fn in_foreign(&self) -> bool {
        self.foreign.last() != Some(&Foreign::None)
    }

    fn on_text(&mut self, start: isize, end: isize) {
        let t = self.slice(start, end);
        self.h.text(&t);
    }

    fn read_tag_name(&self, start: isize, end: isize) -> String {
        let name = self.slice(start, end).to_lowercase();
        if self.foreign.last() == Some(&Foreign::Svg) {
            return svg_adjust(&name).map(String::from).unwrap_or(name);
        }
        if self.foreign.len() > 1 {
            if let Some(a) = svg_adjust(&name) {
                if self.stack.iter().any(|s| s == a) {
                    return a.to_string();
                }
            }
        }
        if !self.in_foreign() {
            return if name == "image" { "img".into() } else { name };
        }
        name
    }

    fn on_open_tag_name(&mut self, start: isize, end: isize) {
        let name = self.read_tag_name(start, end);
        self.emit_open_tag(name);
    }

    fn emit_open_tag(&mut self, name: String) {
        if name == "form" && self.stack.iter().any(|s| s == "form") {
            self.tagname = String::new();
            return;
        }
        if let Some(closes) = open_implies_close(&name) {
            while let Some(top) = self.stack.last() {
                if !closes.contains(&top.as_str()) {
                    break;
                }
                self.pop_element();
            }
        }
        if !is_void(&name) {
            self.stack.push(name.clone());
            if name == "svg" {
                self.foreign.push(Foreign::Svg);
            } else if name == "math" {
                self.foreign.push(Foreign::MathMl);
            } else if is_html_integration(&name) {
                self.foreign.push(Foreign::None);
            }
        }
        self.tagname = name;
        self.attribs = Some(Vec::new());
    }

    fn end_open_tag(&mut self) {
        if let Some(attribs) = self.attribs.take() {
            self.h.open_tag(&self.tagname, &attribs);
        }
        if is_void(&self.tagname) {
            self.h.close_tag(&self.tagname);
        }
        self.tagname = String::new();
    }

    fn on_close_tag(&mut self, start: isize, end: isize) {
        let name = self.read_tag_name(start, end);
        if !is_void(&name) {
            if let Some(pos) = self.stack.iter().rev().position(|s| *s == name) {
                for _ in 0..=pos {
                    self.pop_element();
                }
            } else if name == "p" {
                self.emit_open_tag("p".into());
                self.close_current_tag();
            }
        } else if name == "br" {
            self.h.open_tag("br", &[]);
            self.h.close_tag("br");
        }
    }

    fn on_self_closing_tag(&mut self) {
        if self.in_foreign() {
            self.close_current_tag();
        } else {
            self.end_open_tag();
        }
    }

    fn pop_element(&mut self) {
        let el = self.stack.pop().unwrap();
        if matches!(el.as_str(), "math" | "svg") || is_html_integration(&el) {
            self.foreign.pop();
        }
        self.h.close_tag(&el);
    }

    fn close_current_tag(&mut self) {
        let name = self.tagname.clone();
        self.end_open_tag();
        if self.stack.last() == Some(&name) {
            self.pop_element();
        }
    }

    fn on_attrib_data(&mut self, start: isize, end: isize) {
        let d = self.slice(start, end);
        self.attribvalue.push_str(&d);
    }

    fn on_attrib_end(&mut self) {
        let value = std::mem::take(&mut self.attribvalue);
        if let Some(a) = self.attribs.as_mut() {
            if !a.iter().any(|(k, _)| *k == self.attribname) {
                a.push((self.attribname.clone(), value));
            }
        }
    }

    fn on_cdata(&mut self, start: isize, end: isize, offset: isize) {
        if self.in_foreign() {
            let v = self.slice(start, end - offset);
            self.h.text(&v);
        } else {
            self.h.node();
        }
    }

    fn on_end(&mut self) {
        while let Some(el) = self.stack.pop() {
            self.h.close_tag(&el);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_match_htmlparser2() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../fixtures/seo-html.json")).unwrap();
        for c in f["trace"].as_array().unwrap() {
            assert_eq!(trace(c["in"].as_str().unwrap()), c["out"], "trace({})", c["in"]);
        }
    }
}
