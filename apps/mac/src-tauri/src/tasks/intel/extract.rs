//! packages/leads/src/extract.ts: what one page says (title, description, emails, phones, socials, people, links,
//! address, country), for the site readers (site_pages.rs, the watch's snapshot, the archive, compliance); plus the
//! small page helpers they share: website.ts `watchPagesFromLinks`, `isHtml`, `looksLikeBotWall`; watch.ts
//! `normalisePageText` (and `SKIP_TAGS`); render.ts `looksClientRendered`, `visibleTextLength`; company-sources.ts
//! `githubLinksIn`.
//!
//! Pages are read with html.rs (htmlparser2's tree); every walk is iterative.

mod json;

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};
use url::Url;

use self::json::J;
use super::html::{parse_document, Dom, Kind, NodeId};
use super::leads_http::same_site;
use super::{cut, js_regex, len16, squash, trim};
use crate::js_re;

/// A link on a page: its absolute address and its visible text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageLink {
    pub href: String,
    pub text: String,
}

impl PageLink {
    pub fn to_json(&self) -> Value {
        json!({ "href": self.href, "text": self.text })
    }

    pub fn from_json(v: &Value) -> PageLink {
        PageLink { href: v["href"].as_str().unwrap_or("").into(), text: v["text"].as_str().unwrap_or("").into() }
    }
}

/// A staff member the business lists, with the email and LinkedIn profile shown next to them, if any.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PagePerson {
    pub name: String,
    pub role: Option<String>,
    pub email: Option<String>,
    pub linkedin: Option<String>,
}

impl PagePerson {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "role": self.role, "email": self.email, "linkedin": self.linkedin })
    }

    pub fn from_json(v: &Value) -> PagePerson {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        PagePerson { name: s("name").unwrap_or_default(), role: s("role"), email: s("email"), linkedin: s("linkedin") }
    }
}

/// A social profile: `network` is "linkedin", "facebook", "instagram", "x", "youtube" or "tiktok".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Social {
    pub network: &'static str,
    pub url: String,
}

impl Social {
    pub fn to_json(&self) -> Value {
        json!({ "network": self.network, "url": self.url })
    }

    pub fn from_json(v: &Value) -> Option<Social> {
        let network = NETWORKS.iter().copied().find(|n| Some(*n) == v["network"].as_str())?;
        Some(Social { network, url: v["url"].as_str()?.into() })
    }
}

const NETWORKS: [&str; 6] = ["linkedin", "facebook", "instagram", "x", "youtube", "tiktok"];

/// extract.ts PageFacts.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PageFacts {
    pub title: Option<String>,
    pub description: Option<String>,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
    pub socials: Vec<Social>,
    pub people: Vec<PagePerson>,
    pub links: Vec<PageLink>,
    pub address: Option<String>,
    pub country: Option<String>,
}

impl PageFacts {
    pub fn to_json(&self) -> Value {
        json!({
            "title": self.title,
            "description": self.description,
            "emails": self.emails,
            "phones": self.phones,
            "socials": self.socials.iter().map(Social::to_json).collect::<Vec<_>>(),
            "people": self.people.iter().map(PagePerson::to_json).collect::<Vec<_>>(),
            "links": self.links.iter().map(PageLink::to_json).collect::<Vec<_>>(),
            "address": self.address,
            "country": self.country,
        })
    }

    pub fn from_json(v: &Value) -> PageFacts {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
        PageFacts {
            title: s("title"),
            description: s("description"),
            emails: super::strings(&v["emails"]),
            phones: super::strings(&v["phones"]),
            socials: list("socials").iter().filter_map(Social::from_json).collect(),
            people: list("people").iter().map(PagePerson::from_json).collect(),
            links: list("links").iter().map(PageLink::from_json).collect(),
            address: s("address"),
            country: s("country"),
        }
    }
}

const SKIP_TEXT_TAGS: [&str; 8] = ["script", "style", "noscript", "template", "svg", "head", "iframe", "object"];
const BLOCK_TAGS: [&str; 31] = [
    "p", "div", "section", "article", "li", "ul", "ol", "br", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "address", "header", "footer", "nav", "aside", "main", "figure", "figcaption", "dd", "dt",
    "table", "form", "label", "span",
];

fn is_skip_text(tag: &str) -> bool {
    SKIP_TEXT_TAGS.contains(&tag)
}

fn is_block(tag: &str) -> bool {
    BLOCK_TAGS.contains(&tag)
}

/// `s.replace(/\s+/g, " ").trim()`.
fn collapse(s: &str) -> String {
    trim(&squash(s)).to_string()
}

/// The visible text pieces under `id` joined by spaces, with "\n" pieces around blocks (extract.ts visibleText).
fn visible_text(dom: &Dom, id: NodeId) -> String {
    enum F {
        Node(NodeId),
        Newline,
    }
    let mut out = String::new();
    let mut first = true;
    let mut push = |out: &mut String, s: &str| {
        if !first {
            out.push(' ');
        }
        first = false;
        out.push_str(s);
    };
    let mut stack = vec![F::Node(id)];
    while let Some(f) = stack.pop() {
        match f {
            F::Newline => push(&mut out, "\n"),
            F::Node(n) => match dom.kind(n) {
                Kind::Text => push(&mut out, dom.data(n)),
                Kind::Element => {
                    let tag = dom.name(n).to_lowercase();
                    if is_skip_text(&tag) {
                        continue;
                    }
                    let block = is_block(&tag);
                    if block {
                        push(&mut out, "\n");
                        stack.push(F::Newline);
                    }
                    stack.extend(dom.children(n).iter().rev().map(|&c| F::Node(c)));
                }
                Kind::Document => stack.extend(dom.children(n).iter().rev().map(|&c| F::Node(c))),
                Kind::Comment | Kind::Directive => {}
            },
        }
    }
    out
}

/// The elements under `root` in document order, each with its element ancestors (extract.ts walk).
fn walk(dom: &Dom, root: NodeId, mut f: impl FnMut(NodeId, &[NodeId])) {
    let mut parents: Vec<NodeId> = Vec::new();
    let mut stack: Vec<(NodeId, usize)> = vec![(root, 0)];
    while let Some((n, depth)) = stack.pop() {
        parents.truncate(depth);
        match dom.kind(n) {
            Kind::Element => {
                f(n, &parents);
                parents.push(n);
                stack.extend(dom.children(n).iter().rev().map(|&c| (c, depth + 1)));
            }
            Kind::Document => stack.extend(dom.children(n).iter().rev().map(|&c| (c, depth))),
            _ => {}
        }
    }
}

/// The element descendants of `el` in document order that pass `pred` (extract.ts findDescendants).
fn find_descendants(dom: &Dom, el: NodeId, mut pred: impl FnMut(NodeId) -> bool, first_only: bool) -> Vec<NodeId> {
    let mut out = Vec::new();
    let mut stack: Vec<NodeId> = dom.element_children(el).collect::<Vec<_>>().into_iter().rev().collect();
    while let Some(n) = stack.pop() {
        if pred(n) {
            out.push(n);
            if first_only {
                break;
            }
        }
        let kids: Vec<NodeId> = dom.element_children(n).collect();
        stack.extend(kids.into_iter().rev());
    }
    out
}

/// One page's tree with a cache of `textOf`, which the people finders ask for again and again.
struct Page<'a> {
    dom: &'a Dom,
    texts: RefCell<HashMap<NodeId, String>>,
}

impl<'a> Page<'a> {
    fn new(dom: &'a Dom) -> Self {
        Page { dom, texts: RefCell::new(HashMap::new()) }
    }

    fn text_of(&self, id: NodeId) -> String {
        if let Some(t) = self.texts.borrow().get(&id) {
            return t.clone();
        }
        let t = collapse(&visible_text(self.dom, id));
        self.texts.borrow_mut().insert(id, t.clone());
        t
    }

    fn attr(&self, id: NodeId, name: &str) -> Option<&'a str> {
        self.dom.attr(id, name)
    }

    fn class(&self, id: NodeId) -> &'a str {
        self.dom.attr(id, "class").unwrap_or("")
    }
}

// ---------- emails ----------

const FILE_TLDS: [&str; 14] = ["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "css", "js", "ico", "pdf", "mp4", "woff", "woff2"];

/// `decodeURIComponent`: None where JavaScript throws (a malformed escape, or bytes that aren't UTF-8).
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// extract.ts cleanEmail: a tidy lowercase address, or None for junk, files and placeholders.
pub fn clean_email(raw: &str) -> Option<String> {
    let s = trim(raw);
    let s = decode_uri_component(s).unwrap_or_else(|| s.to_string());
    let s = js_re!("^mailto:", i).replace(&s, "");
    let s = s.split('?').next().unwrap_or("");
    let s = trim(s).to_lowercase();
    let s = s.trim_matches('.').to_string();
    if !js_re!(r"^[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,24}$").is_match(&s) {
        return None;
    }
    let (local, domain) = s.split_once('@')?;
    if len16(local) > 64 || len16(domain) > 253 {
        return None;
    }
    if FILE_TLDS.contains(&domain.rsplit('.').next().unwrap_or("")) {
        return None;
    }
    if js_re!(r"(^|\.)(example\.(com|org|net)|domain\.com|yourdomain\.com|email\.com|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|test\.com|localhost)$", i).is_match(domain) {
        return None;
    }
    if js_re!(r"^(?:your|name|user|email|you|someone|firstname|first\.last)$").is_match(local) {
        return None;
    }
    Some(s)
}

/// extract.ts deobfuscate: "jane [at] acme [dot] com", "jane(at)acme(dot)com" and "jane at acme dot com" as addresses.
pub fn deobfuscate(text: &str) -> String {
    let t = js_re!(r"\s*[\[({<]\s*(?:at|@)\s*[\])}>]\s*", i).replace_all(text, "@");
    let t = js_re!(r"\s*[\[({<]\s*(?:dot|\.)\s*[\])}>]\s*", i).replace_all(&t, ".");
    js_re!(r"\b([a-z0-9][a-z0-9._-]{0,63})\s+(?:at|AT)\s+([a-z0-9-]{1,63}(?:\s+(?:dot|DOT)\s+[a-z0-9-]{1,63})+)\b")
        .replace_all(&t, |c: &regex::Captures| format!("{}@{}", &c[1], js_re!(r"\s+(?:dot|DOT)\s+").replace_all(&c[2], ".")))
        .into_owned()
}

/// extract.ts decodeCfEmail: Cloudflare's "email protection" (the first byte is the XOR key).
pub fn decode_cf_email(hex: &str) -> Option<String> {
    if hex.len() < 4 || !hex.bytes().all(|c| c.is_ascii_hexdigit()) || hex.len() % 2 == 1 {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0);
    let key = byte(0);
    Some((2..hex.len()).step_by(2).map(|i| char::from(byte(i) ^ key)).collect())
}

fn email_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        Regex::new(r"[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}").unwrap()
    })
}

fn emails_in_text(text: &str) -> Vec<String> {
    let d = deobfuscate(text);
    email_re().find_iter(&d).filter_map(|m| clean_email(m.as_str())).collect()
}

// ---------- phones ----------

/// (country, calling code, trunk zero, national number length range).
const CALLING_CODES: [(&str, &str, bool, usize, usize); 14] = [
    ("GB", "44", true, 9, 10),
    ("IE", "353", true, 7, 9),
    ("AU", "61", true, 9, 9),
    ("NZ", "64", true, 8, 9),
    ("DE", "49", true, 6, 11),
    ("AT", "43", true, 6, 12),
    ("CH", "41", true, 9, 9),
    ("FR", "33", true, 9, 9),
    ("NL", "31", true, 9, 9),
    ("BE", "32", true, 8, 9),
    ("ES", "34", false, 9, 9),
    ("IT", "39", false, 6, 11),
    ("US", "1", false, 10, 10),
    ("CA", "1", false, 10, 10),
];

/// extract.ts countryFromHost: a country from a country-code domain ("acme.co.uk" is GB).
pub fn country_from_host(host: &str) -> Option<String> {
    let host = host.to_lowercase();
    let tld = host.rsplit('.').next().unwrap_or("");
    let c = match tld {
        "uk" => "GB",
        "ie" => "IE",
        "au" => "AU",
        "nz" => "NZ",
        "de" => "DE",
        "at" => "AT",
        "ch" => "CH",
        "fr" => "FR",
        "nl" => "NL",
        "be" => "BE",
        "es" => "ES",
        "it" => "IT",
        "us" => "US",
        "ca" => "CA",
        _ => return None,
    };
    Some(c.into())
}

/// extract.ts normaliseCountry: a two-letter code ("UK" as GB) or a known country name, as an ISO code.
pub fn normalise_country(raw: Option<&str>) -> Option<String> {
    let raw = raw.filter(|s| !s.is_empty())?;
    let s = trim(raw);
    if s.len() == 2 && s.bytes().all(|c| c.is_ascii_alphabetic()) {
        let up = s.to_ascii_uppercase();
        return Some(if up == "UK" { "GB".into() } else { up });
    }
    let c = match s.to_lowercase().as_str() {
        "united kingdom" | "uk" | "great britain" | "england" | "scotland" | "wales" | "northern ireland" => "GB",
        "ireland" => "IE",
        "australia" => "AU",
        "new zealand" => "NZ",
        "germany" | "deutschland" => "DE",
        "austria" => "AT",
        "switzerland" => "CH",
        "france" => "FR",
        "netherlands" => "NL",
        "belgium" => "BE",
        "spain" => "ES",
        "italy" => "IT",
        "united states" | "usa" | "us" => "US",
        "canada" => "CA",
        _ => return None,
    };
    Some(c.into())
}

/// extract.ts normalisePhone: E.164 when the country can be worked out, else the tidied number, else None.
pub fn normalise_phone(raw: &str, country: Option<&str>) -> Option<String> {
    let t = js_re!("^tel:", i).replace(raw, "");
    let t = js_re!(r"\s*(?:ext|x|extension)\.?\s*\d+$", i).replace(&t, "");
    let trimmed = trim(&t).to_string();
    let mut digits: String = trimmed.chars().filter(|c| c.is_ascii_digit() || *c == '+').collect();
    if digits.find('+').is_some_and(|p| p > 0) {
        return None;
    }
    if let Some(rest) = digits.strip_prefix("00") {
        digits = format!("+{rest}");
    }
    // "+44 (0)20 ..." keeps a trunk zero after the country code: /^\+(\d{1,3})0(?=\d{8,})/.
    if let Some(rest) = digits.strip_prefix('+') {
        let b = rest.as_bytes();
        for n in (1..=3).rev() {
            let ok = b.len() > n
                && b[..n].iter().all(u8::is_ascii_digit)
                && b[n] == b'0'
                && b[n + 1..].iter().take_while(|c| c.is_ascii_digit()).count() >= 8;
            if ok {
                let cc = &rest[..n];
                if CALLING_CODES.iter().any(|c| c.1 == cc && c.2) {
                    digits = format!("+{cc}{}", &rest[n + 1..]);
                }
                break;
            }
        }
    }
    if let Some(n) = digits.strip_prefix('+') {
        return (n.len() >= 8 && n.len() <= 15).then(|| format!("+{n}"));
    }
    if digits.len() < 7 || digits.len() > 15 {
        return None;
    }
    if let Some(info) = country.and_then(|c| CALLING_CODES.iter().find(|x| x.0 == c)) {
        let mut nsn = digits.as_str();
        if info.1 == "1" && nsn.len() == 11 && nsn.starts_with('1') {
            nsn = &nsn[1..];
        }
        if info.2 && nsn.starts_with('0') {
            nsn = &nsn[1..];
        }
        if nsn.len() >= info.3 && nsn.len() <= info.4 {
            return Some(format!("+{}{}", info.1, nsn));
        }
    }
    (digits.len() >= 9).then(|| collapse(&trimmed))
}

/// `text.slice(Math.max(0, at - 24), at)` in UTF-16 units (a split surrogate pair left out).
fn before_window(text: &str, at: usize) -> &str {
    let mut units = 0;
    let mut start = at;
    for (i, c) in text[..at].char_indices().rev() {
        units += c.len_utf16();
        if units > 24 {
            break;
        }
        start = i;
    }
    &text[start..at]
}

fn phones_in_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for m in js_re!(r"(?:\+|00)?\(?\d[\d\s().\-/]{6,18}\d").find_iter(text) {
        let cand = trim(m.as_str());
        let digits = cand.bytes().filter(u8::is_ascii_digit).count();
        if !(9..=15).contains(&digits) {
            continue;
        }
        if js_re!(r"^\d{4}[-/.]\d{2}[-/.]\d{2}$").is_match(cand) || js_re!(r"^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$").is_match(cand) {
            continue; // dates
        }
        let before = before_window(text, m.start());
        let labelled = js_re!(r"(?:tel|telephone|phone|call(?:\s+us)?|mobile|mob|fax|whatsapp|t|p|ph)\s*[.:]?\s*$", i).is_match(before);
        let shaped = js_re!(r"^(?:\+|00|\(?0)").is_match(cand);
        if !labelled && !shaped {
            continue;
        }
        if js_re!(r"fax\s*[.:]?\s*$", i).is_match(before) {
            continue;
        }
        out.push(cand.to_string());
    }
    out
}

// ---------- socials ----------

fn host_is(host: &str, domain: &str) -> bool {
    host == domain || host.strip_suffix(domain).is_some_and(|p| p.ends_with('.'))
}

/// extract.ts socialFromUrl: a company or person profile on a social network, with a canonical address.
pub fn social_from_url(raw: &str) -> Option<Social> {
    let u = Url::parse(&if raw.starts_with("//") { format!("https:{raw}") } else { raw.to_string() }).ok()?;
    if u.scheme() != "https" && u.scheme() != "http" {
        return None;
    }
    let host = u.host_str().unwrap_or("").to_lowercase();
    let network: &'static str = if host_is(&host, "linkedin.com") {
        "linkedin"
    } else if host_is(&host, "facebook.com") || host_is(&host, "fb.com") {
        "facebook"
    } else if host_is(&host, "instagram.com") {
        "instagram"
    } else if host_is(&host, "twitter.com") || host_is(&host, "x.com") {
        "x"
    } else if host_is(&host, "youtube.com") {
        "youtube"
    } else if host_is(&host, "tiktok.com") {
        "tiktok"
    } else {
        return None;
    };
    let path = u.path().trim_end_matches('/');
    let seg: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let first = seg.first()?.to_lowercase();
    let f = first.as_str();
    let ok = match network {
        "linkedin" => ["company", "in", "school", "showcase"].contains(&f) && seg.len() >= 2,
        "facebook" => !["sharer", "sharer.php", "share", "share.php", "dialog", "plugins", "tr", "login", "events", "groups", "hashtag"].contains(&f),
        "instagram" => !["p", "reel", "reels", "explore", "stories", "accounts"].contains(&f),
        "x" => !["intent", "share", "home", "search", "hashtag", "i"].contains(&f) && seg.len() == 1,
        "youtube" => f.starts_with('@') || ["channel", "c", "user"].contains(&f),
        _ => f.starts_with('@'),
    };
    if !ok {
        return None;
    }
    let id = if network == "facebook" && f == "profile.php" { u.query_pairs().find(|(k, _)| k == "id").map(|(_, v)| v.into_owned()).filter(|v| !v.is_empty()) } else { None };
    let keep = id.map(|v| format!("?id={v}")).unwrap_or_default();
    let canonical = match network {
        "linkedin" => "www.linkedin.com",
        "facebook" => "www.facebook.com",
        "instagram" => "www.instagram.com",
        "x" => "x.com",
        "youtube" => "www.youtube.com",
        _ => "www.tiktok.com",
    };
    Some(Social { network, url: format!("https://{canonical}{path}{keep}") })
}

// ---------- people ----------

const NOT_NAME_WORDS: &str = "our the team meet about contact us services service home welcome book now read more opening hours find get in touch \
staff people practice clinic office news blog privacy policy terms cookies menu call email phone address location \
locations view all profile join careers jobs story history mission values testimonials reviews gallery pricing \
appointments appointment treatments treatment new patients patient dental care company limited ltd llc inc group \
street road lane avenue house floor suite london manchester sydney toronto york management leadership board directors \
chief officer president vice director manager advisor adviser founder co-founder cofounder ceo cfo coo cto cmo cio \
chairman chairwoman chairperson executive senior junior associate partner principal consultant engineer specialist \
coordinator assistant administrator analyst representative supervisor secretary treasurer trustee \
public private sector data center centers centre centres building buildings energy solutions industries industrial \
commercial residential results insights resources expertise ventures strategy audits engineering financing \
implementation certifications reporting compliance newsroom products product features platform pricing support \
development marketing sales operations finance consulting design digital media technology technologies software";

fn not_name_words() -> &'static HashSet<&'static str> {
    static S: OnceLock<HashSet<&'static str>> = OnceLock::new();
    S.get_or_init(|| NOT_NAME_WORDS.split(' ').collect())
}

fn name_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let word = r"\p{Lu}(?:['’]\p{Lu})?[\p{Ll}'’-]+(?:\p{Lu}[\p{Ll}'’-]+)?";
        js_regex(
            &format!(r"^(?:(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof)\.?\s+)?{word}(?:\s+(?:\p{{Lu}}\.\s+)?(?:(?:van|von|de|da|del|der|den|di|le|la|du|bin|al|el)\s+)*{word}){{1,3}}(?:,?\s+(?:Jr|Sr)\.?|\s+(?:II|III|IV))?$"),
            false,
        )
    })
}

/// extract.ts looksLikeName: the name as written (ranks, letters after it and asides dropped) when it reads as a
/// person's name, else None.
pub fn looks_like_name(raw: &str) -> Option<String> {
    let s = collapse(raw);
    let s = js_re!(r"\s*\([^)]*\)").replace_all(&s, "");
    let s = js_re!(r",\s*(?:[A-Z][A-Za-z.]{1,7})(?:[\s,]+[A-Z][A-Za-z.]{1,7})*$").replace(&s, "");
    let s = js_re!(r"^(?:(?:Gov|Sen|Rep|Hon|Col|Gen|Lt|Ret|Capt|Cpt|Maj|Sgt|Adm|Cmdr|Rev|Fr|Sir|Dame|Judge|Amb)\.?\s+)+").replace(&s, "");
    let s = trim(&s);
    let n = len16(s);
    if !(4..=50).contains(&n) || !name_re().is_match(s) {
        return None;
    }
    let lower = s.to_lowercase().replace('.', "");
    if js_re!(r"\s+").split(&lower).any(|w| not_name_words().contains(w)) {
        return None;
    }
    Some(s.to_string())
}

fn looks_like_role(raw: &str) -> Option<String> {
    let s = collapse(raw);
    let n = len16(&s);
    if !(2..=80).contains(&n) {
        return None;
    }
    if js_re!(r"@|https?:|www\.|\d{4,}").is_match(&s) {
        return None;
    }
    if s.split(' ').count() > 10 {
        return None;
    }
    if looks_like_name(&s).is_some() {
        return None;
    }
    Some(s)
}

fn card_class(s: &str) -> bool {
    js_re!(r"\b(team|staff|member|person|people|profile|bio|employee|doctor|dentist|practitioner|clinician|our-people|leadership|founder)", i).is_match(s)
}

fn role_class(s: &str) -> bool {
    js_re!(r"\b(role|position|job|title|designation|subtitle|occupation)\b", i).is_match(s)
}

fn name_class(s: &str) -> bool {
    js_re!(r"\b(name|fullname|full-name)\b", i).is_match(s)
}

fn is_heading(tag: &str) -> bool {
    matches!(tag, "h2" | "h3" | "h4" | "h5" | "h6" | "strong" | "b")
}

fn people_from_cards(p: &Page) -> Vec<PagePerson> {
    let dom = p.dom;
    let mut cards = Vec::new();
    walk(dom, dom.root(), |el, _| {
        let cls = format!("{} {}", p.attr(el, "class").unwrap_or(""), p.attr(el, "id").unwrap_or(""));
        if card_class(&cls) {
            cards.push(el);
        }
    });
    let mut out = Vec::new();
    for card in cards {
        let Some(&name_el) = find_descendants(dom, card, |e| name_class(p.class(e)) || is_heading(dom.name(e)), true).first() else { continue };
        let Some(name) = looks_like_name(&p.text_of(name_el)) else { continue };
        // Role: an element with a role-ish class, else the next sibling text block after the name.
        let mut role = None;
        if let Some(&role_el) = find_descendants(dom, card, |e| e != name_el && role_class(p.class(e)) && !name_class(p.class(e)), true).first() {
            role = looks_like_role(&p.text_of(role_el));
        }
        if role.is_none() {
            let mut sib = dom.next_sibling(name_el);
            while let Some(s) = sib {
                if dom.is_element(s) || (dom.is_text(s) && !collapse(dom.data(s)).is_empty()) {
                    break;
                }
                sib = dom.next_sibling(s);
            }
            if let Some(s) = sib {
                role = looks_like_role(&if dom.is_element(s) { p.text_of(s) } else { dom.data(s).to_string() });
            }
        }
        // Only take an email or LinkedIn profile when the card holds exactly one person, so a section wrapping
        // several people never hands one person's details to another.
        let mut names: HashSet<String> = HashSet::new();
        for e in find_descendants(dom, card, |e| name_class(p.class(e)) || is_heading(dom.name(e)), false) {
            if let Some(n) = looks_like_name(&p.text_of(e)) {
                names.insert(n);
            }
        }
        let mut mails: Vec<String> = Vec::new();
        let mut profiles: Vec<String> = Vec::new();
        if names.len() == 1 {
            for a in find_descendants(dom, card, |e| dom.name(e) == "a", false) {
                let href = p.attr(a, "href").unwrap_or("");
                if js_re!("^mailto:", i).is_match(href) {
                    if let Some(e) = clean_email(href) {
                        if !mails.contains(&e) {
                            mails.push(e);
                        }
                    }
                } else if let Some(s) = social_from_url(href) {
                    if s.network == "linkedin" && s.url.contains("/in/") && !profiles.contains(&s.url) {
                        profiles.push(s.url);
                    }
                }
            }
        }
        out.push(PagePerson {
            name,
            role,
            email: (mails.len() == 1).then(|| mails.remove(0)),
            linkedin: (profiles.len() == 1).then(|| profiles.remove(0)),
        });
    }
    out
}

fn job_words(s: &str) -> bool {
    js_re!(
        r"\b(chief|officer|ceo|cfo|coo|cto|cmo|cio|president|founder|co-?founder|owner|partner|director|manager|head|lead|vp|vice|chair|chairman|chairwoman|chairperson|advisor|adviser|principal|associate|engineer|developer|designer|consultant|analyst|specialist|coordinator|administrator|accountant|attorney|lawyer|counsel|dentist|doctor|physician|surgeon|nurse|hygienist|therapist|architect|agent|broker|realtor|secretary|treasurer|trustee|executive|supervisor|superintendent|dean|professor|lecturer|teacher|editor|producer|chef|stylist|technician|representative|recruiter|assistant|controller|strategist|scientist|researcher|officer|board member)\b",
        i
    )
    .is_match(s)
}

fn is_text_block(tag: &str) -> bool {
    matches!(tag, "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "p" | "li" | "strong" | "b" | "span" | "div" | "dt" | "dd" | "figcaption" | "em")
}

fn is_chrome(tag: &str) -> bool {
    matches!(tag, "nav" | "header" | "footer" | "aside" | "form" | "button" | "select")
}

/// People laid out without team classes (page builders such as Elementor, Divi, Wix, Squarespace): a name in a
/// heading, its job title in the next text block or the one after. Kept only on a team/about-type page with 2+
/// such pairs, or on any page with 3+, and only when the line reads as a job title.
fn people_from_headings(p: &Page, page_url: &str) -> Vec<PagePerson> {
    let dom = p.dom;
    // Whether an element holds a block-level element other than <br> (findDescendants(...).length), bottom up.
    let mut has_block = vec![false; dom.len()];
    for id in (1..dom.len()).rev() {
        if !dom.is_element(id) {
            continue;
        }
        let name = dom.name(id);
        if has_block[id] || (is_block(name) && name != "br") {
            if let Some(parent) = dom.parent(id) {
                has_block[parent] = true;
            }
        }
    }
    struct Block {
        text: String,
        nameish: bool,
    }
    let mut blocks: Vec<Block> = Vec::new();
    walk(dom, dom.root(), |el, parents| {
        let tag = dom.name(el);
        if !is_text_block(tag) || is_chrome(tag) || parents.iter().any(|&q| is_chrome(dom.name(q)) || is_skip_text(dom.name(q))) {
            return;
        }
        if has_block[el] {
            return;
        }
        let text = p.text_of(el);
        if text.is_empty() || blocks.last().is_some_and(|b| b.text == text) {
            return;
        }
        let nameish = is_heading(tag) || name_class(p.class(el)) || parents.iter().rev().take(2).any(|&q| is_heading(dom.name(q)));
        blocks.push(Block { text, nameish });
    });
    let mut out: Vec<PagePerson> = Vec::new();
    for (i, b) in blocks.iter().enumerate() {
        if !b.nameish {
            continue;
        }
        let Some(name) = looks_like_name(&b.text) else { continue };
        for next in blocks.iter().skip(i + 1).take(2) {
            if looks_like_name(&next.text).is_some() {
                break; // the next person: this one has no title
            }
            // A job title is a label, not a sentence ("Chief among our clients are cities." is copy).
            if let Some(role) = looks_like_role(&next.text) {
                if job_words(&role) && !js_re!(r"[.!?]$").is_match(&role) && !js_re!(r"\b(are|is|our|we|you|your|for every)\b", i).is_match(&role) {
                    out.push(PagePerson { name: name.clone(), role: Some(role), email: None, linkedin: None });
                    break;
                }
            }
        }
    }
    let path = Url::parse(page_url).map(|u| u.path().to_string()).unwrap_or_else(|_| "/".into());
    let distinct: HashSet<String> = out.iter().map(|p| p.name.to_lowercase()).collect();
    let team_page = js_re!(
        r"(^|/)(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|leaders|founders?|management|board|about|about-us|who-we-are|our-story|company)(/|$)",
        i
    )
    .is_match(&path);
    if distinct.len() >= if team_page { 2 } else { 3 } {
        out
    } else {
        Vec::new()
    }
}

// ---------- JSON-LD ----------

#[derive(Default)]
struct JsonLdFacts {
    name: Option<String>,
    description: Option<String>,
    emails: Vec<String>,
    phones: Vec<String>,
    same_as: Vec<String>,
    people: Vec<PagePerson>,
    address: Option<String>,
    country: Option<String>,
}

const PERSON_PARENT_KEYS: [&str; 13] = ["employee", "employees", "founder", "founders", "member", "members", "staff", "owner", "director", "directors", "contactPoint", "@graph", ""];
const BUSINESS_SKIP_TYPES: [&str; 15] = [
    "Person", "PostalAddress", "WebSite", "WebPage", "BreadcrumbList", "ListItem", "ImageObject", "SearchAction", "Review", "Rating", "AggregateRating", "Article", "BlogPosting", "Offer", "Product",
];

/// `asArray(v)`: [] for null or missing, the items of an array, else [v].
fn as_array(v: Option<&J>) -> Vec<&J> {
    match v {
        None | Some(J::Null) => Vec::new(),
        Some(J::Arr(a)) => a.iter().collect(),
        Some(x) => vec![x],
    }
}

fn strs(v: Option<&J>) -> impl Iterator<Item = &str> {
    as_array(v).into_iter().filter_map(J::as_str)
}

fn postal_to_string(a: Option<&J>) -> (Option<String>, Option<String>) {
    match a {
        Some(J::Str(s)) => (Some(collapse(s)).filter(|t| !t.is_empty()), None),
        Some(o @ (J::Obj(_) | J::Arr(_))) => {
            let country = match o.get("addressCountry") {
                Some(c @ (J::Obj(_) | J::Arr(_))) => c.get("name"),
                other => other,
            };
            let parts: Vec<String> = [o.get("streetAddress"), o.get("addressLocality"), o.get("addressRegion"), o.get("postalCode"), country]
                .iter()
                .map(|p| p.and_then(J::as_str).map(collapse).unwrap_or_default())
                .filter(|p| !p.is_empty())
                .collect();
            let text = (!parts.is_empty()).then(|| parts.join(", "));
            (text, normalise_country(country.and_then(J::as_str)))
        }
        _ => (None, None),
    }
}

fn visit(facts: &mut JsonLdFacts, node: &J, parent_key: &str, depth: usize) {
    if depth > 8 {
        return;
    }
    let o = match node {
        J::Arr(items) => {
            for n in items {
                visit(facts, n, parent_key, depth + 1);
            }
            return;
        }
        J::Obj(_) => node,
        _ => return,
    };
    let types: Vec<String> = as_array(o.get("@type"))
        .iter()
        .map(|t| {
            let s = t.js_string();
            let rest = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")).and_then(|r| r.strip_prefix("schema.org/"));
            rest.map(str::to_string).unwrap_or(s)
        })
        .collect();
    if types.iter().any(|t| t == "Person") {
        if PERSON_PARENT_KEYS.contains(&parent_key) {
            if let Some(raw) = o.get("name").and_then(J::as_str) {
                let name = looks_like_name(raw).or_else(|| (js_re!(r"\s+").split(trim(raw)).count() >= 2).then(|| collapse(raw)));
                if let Some(name) = name {
                    // A staff member's work email and profile, as the business itself publishes them.
                    let email = o.get("email").and_then(J::as_str).and_then(clean_email);
                    let linkedin = as_array(o.get("sameAs"))
                        .into_iter()
                        .chain(as_array(o.get("url")))
                        .filter_map(|u| u.as_str().and_then(social_from_url))
                        .find(|x| x.network == "linkedin" && x.url.contains("/in/"))
                        .map(|x| x.url);
                    let role = o.get("jobTitle").and_then(J::as_str).map(collapse);
                    facts.people.push(PagePerson { name, role, email, linkedin });
                }
            }
        }
        return; // never take a person's own email/phone from markup of reviewers or authors
    }
    if parent_key == "review" || parent_key == "author" || parent_key == "creator" {
        return;
    }
    let is_business = !types.is_empty() && !types.iter().any(|t| BUSINESS_SKIP_TYPES.contains(&t.as_str()));
    if is_business || types.iter().any(|t| t == "ContactPoint") {
        if is_business && facts.name.is_none() {
            if let Some(n) = o.get("name").and_then(J::as_str) {
                facts.name = Some(collapse(n));
            }
        }
        if is_business && facts.description.is_none() {
            if let Some(d) = o.get("description").and_then(J::as_str) {
                facts.description = Some(collapse(d));
            }
        }
        facts.emails.extend(strs(o.get("email")).map(str::to_string));
        facts.phones.extend(strs(o.get("telephone")).map(str::to_string));
        facts.same_as.extend(strs(o.get("sameAs")).map(str::to_string));
        if is_business && facts.address.is_none() && o.get("address").is_some_and(J::truthy) {
            let (text, country) = postal_to_string(as_array(o.get("address")).first().copied());
            facts.address = text;
            facts.country = country;
        }
    }
    if let J::Obj(entries) = o {
        for (k, v) in entries {
            if k == "address" || k == "sameAs" || k == "@context" {
                continue;
            }
            if matches!(v, J::Obj(_) | J::Arr(_)) {
                visit(facts, v, k, depth + 1);
            }
        }
    }
}

fn parse_json_ld(blocks: &[String]) -> JsonLdFacts {
    let mut facts = JsonLdFacts::default();
    for raw in blocks {
        let s = trim(raw);
        let s = s.strip_prefix("<!--").unwrap_or(s);
        let s = s.strip_suffix("-->").unwrap_or(s);
        if let Some(v) = json::parse(s) {
            visit(&mut facts, &v, "", 0);
        }
    }
    facts
}

// ---------- page ----------

/// extract.ts extractPage: the public business contact facts on one HTML page.
pub fn extract_page(html: &str, page_url: &str, country_hint: Option<&str>) -> PageFacts {
    extract_page_dom(&parse_document(html), page_url, country_hint)
}

/// [`extract_page`] on a page already parsed with [`parse_document`].
pub fn extract_page_dom(dom: &Dom, page_url: &str, country_hint: Option<&str>) -> PageFacts {
    let p = Page::new(dom);
    let base = Url::parse(page_url).ok();
    let mut title: Option<String> = None;
    let mut meta: Vec<(String, String)> = Vec::new();
    let mut links: Vec<PageLink> = Vec::new();
    let mut json_ld: Vec<String> = Vec::new();
    let mut emails: Vec<String> = Vec::new();
    let mut phones: Vec<String> = Vec::new();
    let mut address_blocks: Vec<String> = Vec::new();
    let mut microdata: BTreeMap<String, String> = BTreeMap::new();

    walk(dom, dom.root(), |el, _| {
        let tag = dom.name(el);
        if tag == "title" && title.is_none() {
            title = Some(p.text_of(el)).filter(|t| !t.is_empty());
        }
        if tag == "meta" {
            let key = p.attr(el, "name").or_else(|| p.attr(el, "property")).map(str::to_lowercase);
            if let (Some(key), Some(content)) = (key, p.attr(el, "content")) {
                if !key.is_empty() && !content.is_empty() && !meta.iter().any(|(k, _)| *k == key) {
                    meta.push((key, collapse(content)));
                }
            }
        }
        if tag == "script" && p.attr(el, "type").unwrap_or("").to_lowercase().contains("ld+json") {
            json_ld.push(dom.children(el).iter().map(|&c| dom.data(c)).collect());
        }
        if tag == "a" {
            if let Some(href) = p.attr(el, "href").filter(|h| !h.is_empty()) {
                let text = p.text_of(el);
                if js_re!("^mailto:", i).is_match(href) {
                    emails.extend(clean_email(href));
                } else if js_re!("^tel:", i).is_match(href) {
                    phones.push(js_re!("^tel:", i).replace(href, "").into_owned());
                } else if let Some(cf) = js_re!(r"/cdn-cgi/l/email-protection#([0-9a-f]+)", i).captures(href) {
                    emails.extend(clean_email(&decode_cf_email(&cf[1]).unwrap_or_default()));
                } else if let Some(u) = base.as_ref().and_then(|b| b.join(href).ok()) {
                    links.push(PageLink { href: u.to_string(), text });
                }
            }
        }
        if let Some(cf) = p.attr(el, "data-cfemail").filter(|c| !c.is_empty()) {
            emails.extend(clean_email(&decode_cf_email(cf).unwrap_or_default()));
        }
        if tag == "address" {
            address_blocks.push(p.text_of(el));
        }
        if let Some(prop) = p.attr(el, "itemprop").filter(|s| !s.is_empty()) {
            let key = prop.to_lowercase();
            if ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry", "telephone", "email"].contains(&key.as_str()) {
                let v = p.attr(el, "content").map(str::to_string).unwrap_or_else(|| p.text_of(el));
                if !v.is_empty() && !microdata.contains_key(&key) {
                    microdata.insert(key, v);
                }
            }
        }
    });

    let ld = parse_json_ld(&json_ld);
    let body = visible_text(dom, dom.root());
    emails.extend(emails_in_text(&body));
    emails.extend(ld.emails.iter().filter_map(|e| clean_email(e)));
    if let Some(e) = microdata.get("email") {
        emails.extend(clean_email(e));
    }
    phones.extend(phones_in_text(&js_re!(r"[ \t]+").replace_all(&body, " ")));
    phones.extend(ld.phones.iter().cloned());
    if let Some(t) = microdata.get("telephone") {
        phones.push(t.clone());
    }

    let micro_address = ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry"]
        .iter()
        .filter_map(|k| microdata.get(*k).map(|v| collapse(v)))
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
    let address = ld.address.clone().or_else(|| (!micro_address.is_empty()).then_some(micro_address));
    let country = ld.country.clone().or_else(|| normalise_country(microdata.get("addresscountry").map(String::as_str))).or_else(|| country_hint.map(str::to_string));

    let phone_out = unique(phones.iter().filter_map(|ph| normalise_phone(ph, country.as_deref())));

    let mut socials: Vec<(String, Social)> = Vec::new();
    for href in links.iter().map(|l| l.href.as_str()).chain(ld.same_as.iter().map(String::as_str)) {
        if let Some(s) = social_from_url(href) {
            let key = s.url.to_lowercase();
            match socials.iter_mut().find(|(k, _)| *k == key) {
                Some(slot) => slot.1 = s,
                None => socials.push((key, s)),
            }
        }
    }

    let mut people: Vec<(String, PagePerson)> = Vec::new();
    let found = ld.people.iter().cloned().chain(people_from_cards(&p)).chain(people_from_headings(&p, page_url));
    for person in found {
        let key = person.name.to_lowercase();
        match people.iter_mut().find(|(k, _)| *k == key) {
            Some((_, prev)) => {
                *prev = PagePerson {
                    name: prev.name.clone(),
                    role: prev.role.clone().or(person.role),
                    email: prev.email.clone().or(person.email),
                    linkedin: prev.linkedin.clone().or(person.linkedin),
                };
            }
            None => people.push((key, person)),
        }
    }

    let meta_get = |k: &str| meta.iter().find(|(x, _)| x == k).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    PageFacts {
        title: title.or_else(|| meta_get("og:title")).or_else(|| ld.name.clone().filter(|n| !n.is_empty())),
        description: meta_get("description").or_else(|| meta_get("og:description")).or_else(|| ld.description.clone().filter(|d| !d.is_empty())),
        emails: unique(emails),
        phones: phone_out,
        socials: socials.into_iter().map(|(_, s)| s).collect(),
        people: people.into_iter().map(|(_, p)| p).collect(),
        links,
        address: address.or_else(|| address_blocks.iter().map(|a| collapse(a)).find(|a| len16(a) > 8 && len16(a) < 300)),
        country,
    }
}

/// `[...new Set(items)]`: first occurrences, in order.
fn unique(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    items.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

// ---------- website.ts ----------

/// website.ts `segments`: a path's non-empty parts without .html/.php/.aspx endings.
fn segments(path: &str) -> Vec<String> {
    path.split('/').filter(|s| !s.is_empty()).map(|s| js_re!(r"\.(html?|php|aspx?)$", i).replace(s, "").into_owned()).collect()
}

/// The site's own pricing, careers, team and about pages (website.ts watchPagesFromLinks).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WatchPages {
    pub pricing: Option<String>,
    pub careers: Option<String>,
    pub team: Option<String>,
    pub about: Option<String>,
}

impl WatchPages {
    pub fn to_json(&self) -> Value {
        json!({ "pricing": self.pricing, "careers": self.careers, "team": self.team, "about": self.about })
    }
}

/// website.ts watchPagesFromLinks: the site's own pricing, careers, team and about pages among a page's links (first
/// match wins; only pages on the same site; the team and about page must be the link's last path segment).
pub fn watch_pages_from_links(links: &[PageLink], home: &Url) -> WatchPages {
    let mut out = WatchPages::default();
    let origin = home.origin().ascii_serialization();
    for l in links {
        let Ok(u) = Url::parse(&l.href) else { continue };
        if (u.scheme() != "https" && u.scheme() != "http") || !same_site(&u, home) || u.path() == "/" {
            continue;
        }
        let segs = segments(u.path());
        let at = format!("{origin}{}", u.path());
        let text = l.text.as_str();
        if out.pricing.is_none()
            && (segs.iter().any(|s| js_re!(r"^(pricing|prices|plans|plans-and-pricing|plans-pricing|price-list|pricelist|fees|our-fees|rates|tariffs?)$", i).is_match(s))
                || js_re!(r"^\s*(pricing|prices|plans( (and|&) pricing)?|price list|fees|our fees|rates)\s*$", i).is_match(text))
        {
            out.pricing = Some(at.clone());
        }
        if out.careers.is_none()
            && (segs.iter().any(|s| js_re!(r"^(careers?|jobs|join-us|join-our-team|work-with-us|work-for-us|vacancies|hiring|open-positions)$", i).is_match(s))
                || js_re!(r"^\s*(careers?|jobs|join (us|our team)|work with us|we'?re hiring|vacancies|open (positions|roles))\s*$", i).is_match(text))
        {
            out.careers = Some(at.clone());
        }
        let last = segs.last().map(String::as_str).unwrap_or("");
        if out.team.is_none()
            && (js_re!(r"^(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|founders?|management)$", i).is_match(last)
                || js_re!(r"^\s*((meet )?(the |our )?team|our people|people|leadership|founders?|staff)\s*$", i).is_match(text))
        {
            out.team = Some(at.clone());
        }
        if out.about.is_none()
            && (js_re!(r"^(about|about-us|aboutus|our-story|story|who-we-are|company)$", i).is_match(last) || js_re!(r"^\s*(about( us)?|our story|who we are|company)\s*$", i).is_match(text))
        {
            out.about = Some(at);
        }
    }
    out
}

/// website.ts isHtml: the content type says HTML or XML, or (with none) the body starts like an HTML page.
pub fn is_html(headers: &BTreeMap<String, String>, body: &str) -> bool {
    match headers.get("content-type").filter(|c| !c.is_empty()) {
        Some(ct) => js_re!("html|xml", i).is_match(ct),
        None => js_re!("<html|<body|<!doctype html", i).is_match(&cut(body, 2000)),
    }
}

/// website.ts looksLikeBotWall: a firewall's challenge page in place of the site ("Just a moment...", "Attention
/// Required!", a captcha), which holds no facts.
pub fn looks_like_bot_wall(status: u16, html: &str) -> bool {
    if len16(html) > 60_000 {
        return false;
    }
    let head = cut(html, 6_000);
    js_re!(r"<title>\s*(just a moment|attention required|access denied|checking your browser|please wait|security check|ddos-guard)", i).is_match(&head)
        || (status == 202 && js_re!("captcha|challenge", i).is_match(&head))
        || js_re!("cf-browser-verification|_cf_chl_opt|perimeterx|px-captcha|datadome", i).is_match(&head)
}

// ---------- watch.ts ----------

/// watch.ts SKIP_TAGS: elements whose text is not the page's visible text.
pub const SKIP_TAGS: [&str; 9] = ["script", "style", "noscript", "svg", "template", "head", "iframe", "object", "canvas"];

/// watch.ts normalisePageText: a page's visible text, normalised so only real edits change it.
pub fn normalise_page_text(html: &str) -> String {
    normalise_page_text_dom(&parse_document(html))
}

/// [`normalise_page_text`] on a page already parsed.
pub fn normalise_page_text_dom(dom: &Dom) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let mut stack = vec![dom.root()];
    while let Some(n) = stack.pop() {
        if dom.is_text(n) {
            parts.push(dom.data(n));
        }
        let name = dom.name(n);
        if !name.is_empty() && SKIP_TAGS.contains(&name) {
            continue;
        }
        stack.extend(dom.children(n).iter().rev().copied());
    }
    super::watch::clean_page_text(&parts.join(" "))
}

// ---------- render.ts ----------

/// render.ts RenderVerdict.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderVerdict {
    pub client_rendered: bool,
    pub text_chars: usize,
    pub reasons: Vec<String>,
}

impl RenderVerdict {
    pub fn to_json(&self) -> Value {
        json!({ "clientRendered": self.client_rendered, "textChars": self.text_chars, "reasons": self.reasons })
    }
}

fn skip_blocks() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let alts: Vec<String> = ["script", "style", "noscript", "template", "svg", "head"].iter().map(|t| format!(r"<{t}\b(?s:.)*?</{t}>")).collect();
        js_regex(&alts.join("|"), true)
    })
}

fn empty_root() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let ids = "root|app|__next|___gatsby|__nuxt|q-app|svelte|application|main-app|react-root|ember-app";
        let alts: Vec<String> = ["div", "main", "section"].iter().map(|t| format!(r#"<{t}\b[^>]*\bid\s*=\s*["']?(?:{ids})["']?[^>]*>\s*(?:<!--(?s:.)*?-->\s*)?</{t}>"#)).collect();
        js_regex(&alts.join("|"), true)
    })
}

/// render.ts visibleTextLength: the visible text a plain read gets from a page (rough, for the heuristic), in
/// UTF-16 units.
pub fn visible_text_length(html: &str) -> usize {
    let body = js_re!(r"<body\b[^>]*>((?s:.)*)</body>", i).captures(html).map(|c| c.get(1).map_or("", |m| m.as_str())).unwrap_or(html);
    let s = skip_blocks().replace_all(body, " ");
    let s = js_re!("<[^>]+>").replace_all(&s, " ");
    let s = js_re!("&[a-z#0-9]+;", i).replace_all(&s, " ");
    let s = squash(&s);
    len16(trim(&s))
}

/// render.ts looksClientRendered: whether a page was most likely built in the browser (very little visible text,
/// plus an empty app root or a framework's marks).
pub fn looks_client_rendered(html: &str) -> RenderVerdict {
    let text_chars = visible_text_length(html);
    let mut reasons: Vec<String> = Vec::new();
    let empty = empty_root().is_match(html);
    if empty {
        reasons.push("empty app root".into());
    }
    let markers: [(&Regex, &str); 9] = [
        (js_re!(r"<app-root\b[^>]*>\s*</app-root>", i), "Angular app root"),
        (js_re!(r"\bng-version\s*=", i), "Angular"),
        (js_re!(r"\bdata-reactroot\b", i), "React"),
        (js_re!(r#"window\.__NUXT__|\bid=["']__nuxt["']"#, i), "Nuxt"),
        (js_re!(r#"\bid=["']___gatsby["']"#, i), "Gatsby"),
        (js_re!(r"\bdata-server-rendered\b", i), "Vue"),
        (js_re!(r"<noscript>[^<]{0,200}\b(enable|turn on|requires?)\s+javascript", i), "asks for JavaScript"),
        (js_re!(r#"\bsrc=["'][^"']*/(main|app|bundle|index|vendor|runtime|chunk-vendors)[.-][a-z0-9]{6,}\.js"#, i), "bundled app script"),
        (js_re!(r#"\btype=["']module["'][^>]*\bsrc=["'][^"']*/assets/index-[A-Za-z0-9_-]{6,}\.js"#, i), "Vite bundle"),
    ];
    for (re, why) in markers {
        if re.is_match(html) {
            reasons.push(why.into());
        }
    }
    let scripts = js_re!(r"<script\b[^>]*\bsrc\s*=", i).find_iter(html).count();
    if scripts >= 3 {
        reasons.push(format!("{scripts} scripts"));
    }
    let client_rendered = (text_chars < 200 && !reasons.is_empty()) || (text_chars < 600 && empty);
    RenderVerdict { client_rendered, text_chars, reasons }
}

// ---------- company-sources.ts ----------

/// company-sources.ts githubLinksIn: the github.com links among a page's links (at most 20, no repeats).
pub fn github_links_in(links: &[PageLink]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in links {
        if js_re!(r"^https?://(www\.)?github\.com/[^/?#]+", i).is_match(&l.href) && !out.contains(&l.href) {
            out.push(l.href.clone());
        }
        if out.len() >= 20 {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert_eq!(clean_email("mailto:Jane.Doe@Acme.co.uk?subject=hi").as_deref(), Some("jane.doe@acme.co.uk"));
        assert_eq!(clean_email("logo@2x.png"), None);
        assert_eq!(deobfuscate("jane [at] acme [dot] com"), "jane@acme.com");
        assert_eq!(deobfuscate("write to jane at acme dot co dot uk today"), "write to jane@acme.co.uk today");
        assert_eq!(decode_cf_email("422b2c242d0223212f276c212d2f").as_deref(), Some("info@acme.com"));
        assert_eq!(normalise_phone("+44 (0)20 7946 0018", None).as_deref(), Some("+442079460018"));
        assert_eq!(normalise_phone("020 7946 0018", Some("GB")).as_deref(), Some("+442079460018"));
        assert_eq!(social_from_url("https://linkedin.com/company/acme/").map(|s| s.url).as_deref(), Some("https://www.linkedin.com/company/acme"));
        assert_eq!(looks_like_name("Dr. Jane O’Shea, BDS MSc").as_deref(), Some("Dr. Jane O’Shea"));
        assert_eq!(looks_like_name("Senior Advisor"), None);
    }

    #[test]
    fn page() {
        let html = r#"<html><head><title>Acme | Team</title></head><body>
            <div class="team-member"><h3>Jane Doe</h3><p class="role">Chief Executive Officer</p>
              <a href="mailto:jane@acme.com">Email</a><a href="https://www.linkedin.com/in/janedoe/">in</a></div>
            <footer>Call us: 020 7946 0018 · <a href="/contact">Contact</a> <a href="https://x.com/acme">X</a></footer></body></html>"#;
        let f = extract_page(html, "https://acme.co.uk/team", Some("GB"));
        assert_eq!(f.title.as_deref(), Some("Acme | Team"));
        assert_eq!(f.emails, ["jane@acme.com"]);
        assert_eq!(f.phones, ["+442079460018"]);
        assert_eq!(f.people.len(), 1);
        assert_eq!(f.people[0].role.as_deref(), Some("Chief Executive Officer"));
        assert_eq!(f.people[0].linkedin.as_deref(), Some("https://www.linkedin.com/in/janedoe"));
        assert_eq!(f.links[1].href, "https://acme.co.uk/contact");
        assert_eq!(f.socials.len(), 2);
    }
}
