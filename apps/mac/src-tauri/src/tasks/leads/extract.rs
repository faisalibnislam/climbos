//! Public business contact facts out of one HTML page (packages/leads/src/extract.ts): title, description, emails
//! (mailto links, Cloudflare's protection, text with "[at]" spellings, JSON-LD, microdata), phones, social profiles,
//! the staff a business lists (JSON-LD, team cards, page-builder headings), links, the address and the country.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::{json, Value};

use super::dom::Doc;
use crate::ejs;
use crate::tasks::outreach::js;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct PageLink {
    pub href: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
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
}

#[derive(Debug, Clone, PartialEq)]
pub struct Social {
    pub network: &'static str,
    pub url: String,
}

impl Social {
    pub fn to_json(&self) -> Value {
        json!({ "network": self.network, "url": self.url })
    }
}

#[derive(Debug, Clone, PartialEq)]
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
            "title": self.title, "description": self.description, "emails": self.emails, "phones": self.phones,
            "socials": self.socials.iter().map(Social::to_json).collect::<Vec<_>>(),
            "people": self.people.iter().map(PagePerson::to_json).collect::<Vec<_>>(),
            "links": self.links.iter().map(|l| json!({ "href": l.href, "text": l.text })).collect::<Vec<_>>(),
            "address": self.address, "country": self.country,
        })
    }
}

const SKIP_TEXT_TAGS: &[&str] = &["script", "style", "noscript", "template", "svg", "head", "iframe", "object"];
const BLOCK_TAGS: &[&str] = &[
    "p", "div", "section", "article", "li", "ul", "ol", "br", "tr", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "address", "header", "footer", "nav", "aside", "main", "figure", "figcaption", "dd", "dt",
    "table", "form", "label", "span",
];

fn collapse(s: &str) -> String {
    js::trim(&js::collapse_spaces(s)).to_string()
}

fn visible_text(d: &Doc, n: usize, out: &mut Vec<String>) {
    if let Some(t) = d.text(n) {
        out.push(t.to_string());
        return;
    }
    if let Some(tag) = d.name(n) {
        if SKIP_TEXT_TAGS.contains(&tag) {
            return;
        }
        let block = BLOCK_TAGS.contains(&tag);
        if block {
            out.push("\n".into());
        }
        for &c in d.children(n) {
            visible_text(d, c, out);
        }
        if block {
            out.push("\n".into());
        }
        return;
    }
    for &c in d.children(n) {
        visible_text(d, c, out);
    }
}

fn text_of(d: &Doc, n: usize) -> String {
    let mut out = Vec::new();
    visible_text(d, n, &mut out);
    collapse(&out.join(" "))
}

fn walk(d: &Doc, n: usize, parents: &mut Vec<usize>, f: &mut dyn FnMut(usize, &[usize])) {
    if d.is_element(n) {
        f(n, parents);
        parents.push(n);
        for &c in d.children(n) {
            walk(d, c, parents, f);
        }
        parents.pop();
        return;
    }
    for &c in d.children(n) {
        walk(d, c, parents, f);
    }
}

fn find_descendants(d: &Doc, n: usize, pred: &dyn Fn(usize) -> bool, out: &mut Vec<usize>) {
    for c in d.element_children(n) {
        if pred(c) {
            out.push(c);
        }
        find_descendants(d, c, pred, out);
    }
}

fn descendants(d: &Doc, n: usize, pred: &dyn Fn(usize) -> bool) -> Vec<usize> {
    let mut out = Vec::new();
    find_descendants(d, n, pred, &mut out);
    out
}

// ---------------------------------------------------------------- emails

/// `decodeURIComponent(s)`: None when it would throw (a bad escape or bytes that aren't UTF-8).
pub fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

const FILE_TLDS: &[&str] = &["png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "css", "js", "ico", "pdf", "mp4", "woff", "woff2"];

pub fn clean_email(raw: &str) -> Option<String> {
    let mut s = js::trim(raw).to_string();
    if let Some(d) = decode_uri_component(&s) {
        s = d;
    }
    let s = ejs!("^mailto:", "i").replace(&s, "").into_owned();
    let s = s.split('?').next().unwrap_or_default();
    let s = js::trim(s).to_lowercase();
    let s = js::replace_all(ejs!(r"^[.]+|[.]+$"), &s, "");
    if !js::test(ejs!(r"^[a-z0-9][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,24}$"), &s) {
        return None;
    }
    let (local, domain) = s.split_once('@')?;
    if local.len() > 64 || domain.len() > 253 {
        return None;
    }
    if FILE_TLDS.contains(&domain.rsplit('.').next().unwrap_or_default()) {
        return None;
    }
    if js::test(ejs!(r"(^|\.)(example\.(com|org|net)|domain\.com|yourdomain\.com|email\.com|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|test\.com|localhost)$", "i"), domain) {
        return None;
    }
    if js::test(ejs!(r"^(?:your|name|user|email|you|someone|firstname|first\.last)$"), local) {
        return None;
    }
    Some(s)
}

/// "jane [at] acme [dot] com", "jane(at)acme(dot)com" and "jane at acme dot com" as addresses.
pub fn deobfuscate(text: &str) -> String {
    let t = js::replace_all(ejs!(r"\s*[[({<]\s*(?:at|@)\s*[\])}>]\s*", "gi"), text, "@");
    let t = js::replace_all(ejs!(r"\s*[[({<]\s*(?:dot|\.)\s*[\])}>]\s*", "gi"), &t, ".");
    let re = ejs!(r"\b([a-z0-9][a-z0-9._-]{0,63})\s+(?:at|AT)\s+([a-z0-9-]{1,63}(?:\s+(?:dot|DOT)\s+[a-z0-9-]{1,63})+)\b", "g");
    re.replace_all(&t, |c: &fancy_regex::Captures| {
        let rest = js::replace_all(ejs!(r"\s+(?:dot|DOT)\s+", "g"), &c[2], ".");
        format!("{}@{rest}", &c[1])
    })
    .into_owned()
}

/// Cloudflare "email protection": the first byte is the XOR key.
pub fn decode_cf_email(hex: &str) -> Option<String> {
    if !js::test(ejs!("^[0-9a-f]{4,}$", "i"), hex) || hex.len() % 2 == 1 {
        return None;
    }
    let key = u8::from_str_radix(&hex[..2], 16).ok()?;
    let mut out = String::new();
    let mut i = 2;
    while i < hex.len() {
        out.push(char::from(u8::from_str_radix(&hex[i..i + 2], 16).ok()? ^ key));
        i += 2;
    }
    Some(out)
}

fn emails_in_text(text: &str) -> Vec<String> {
    let t = deobfuscate(text);
    let re = ejs!(r"[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*\.[a-z]{2,24}", "gi");
    re.find_iter(&t).filter_map(|m| m.ok()).filter_map(|m| clean_email(m.as_str())).collect()
}

// ---------------------------------------------------------------- phones

/// (country, code, trunk zero, national number length range).
const CALLING_CODES: &[(&str, &str, bool, usize, usize)] = &[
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

const TLD_COUNTRY: &[(&str, &str)] = &[("uk", "GB"), ("ie", "IE"), ("au", "AU"), ("nz", "NZ"), ("de", "DE"), ("at", "AT"), ("ch", "CH"), ("fr", "FR"), ("nl", "NL"), ("be", "BE"), ("es", "ES"), ("it", "IT"), ("us", "US"), ("ca", "CA")];

pub fn country_from_host(host: &str) -> Option<String> {
    let h = host.to_lowercase();
    let tld = h.rsplit('.').next().unwrap_or_default();
    TLD_COUNTRY.iter().find(|(t, _)| *t == tld).map(|(_, c)| c.to_string())
}

const COUNTRY_NAMES: &[(&str, &str)] = &[
    ("united kingdom", "GB"), ("uk", "GB"), ("great britain", "GB"), ("england", "GB"), ("scotland", "GB"), ("wales", "GB"), ("northern ireland", "GB"), ("ireland", "IE"), ("australia", "AU"),
    ("new zealand", "NZ"), ("germany", "DE"), ("deutschland", "DE"), ("austria", "AT"), ("switzerland", "CH"), ("france", "FR"), ("netherlands", "NL"), ("belgium", "BE"), ("spain", "ES"),
    ("italy", "IT"), ("united states", "US"), ("usa", "US"), ("us", "US"), ("canada", "CA"),
];

pub fn normalise_country(raw: Option<&str>) -> Option<String> {
    let raw = raw.filter(|r| !r.is_empty())?;
    let s = js::trim(raw);
    if s.len() == 2 && s.chars().all(|c| c.is_ascii_alphabetic()) {
        let u = s.to_uppercase();
        return Some(if u == "UK" { "GB".into() } else { u });
    }
    let l = s.to_lowercase();
    COUNTRY_NAMES.iter().find(|(n, _)| *n == l).map(|(_, c)| c.to_string())
}

/// An E.164 number when the country can be worked out, else a tidied number, else None.
pub fn normalise_phone(raw: &str, country: Option<&str>) -> Option<String> {
    let t = ejs!("^tel:", "i").replace(raw, "").into_owned();
    let t = ejs!(r"\s*(?:ext|x|extension)\.?\s*\d+$", "i").replace(&t, "").into_owned();
    let trimmed = js::trim(&t).to_string();
    let mut digits: String = trimmed.chars().filter(|c| c.is_ascii_digit() || *c == '+').collect();
    if digits.find('+').is_some_and(|i| i > 0) {
        return None;
    }
    if let Some(rest) = digits.strip_prefix("00") {
        digits = format!("+{rest}");
    }
    if let Ok(Some(c)) = ejs!(r"^\+(\d{1,3})0(?=\d{8,})").captures(&digits) {
        let cc = c[1].to_string();
        let whole = c[0].len();
        if CALLING_CODES.iter().any(|x| x.1 == cc && x.2) {
            digits = format!("+{cc}{}", &digits[whole..]);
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
            return Some(format!("+{}{nsn}", info.1));
        }
    }
    (digits.len() >= 9).then(|| collapse(&trimmed))
}

/// The text of up to `n` UTF-16 units just before byte `at`.
fn before16(text: &str, at: usize, n: usize) -> &str {
    let mut units = 0;
    let mut start = at;
    for (i, c) in text[..at].char_indices().rev() {
        if units + c.len_utf16() > n {
            break;
        }
        units += c.len_utf16();
        start = i;
    }
    &text[start..at]
}

fn phones_in_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for m in ejs!(r"(?:\+|00)?\(?\d[\d\s().\-/]{6,18}\d", "g").find_iter(text).filter_map(|m| m.ok()) {
        let cand = js::trim(m.as_str());
        let digits = cand.chars().filter(|c| c.is_ascii_digit()).count();
        if !(9..=15).contains(&digits) {
            continue;
        }
        if js::test(ejs!(r"^\d{4}[-/.]\d{2}[-/.]\d{2}$"), cand) || js::test(ejs!(r"^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$"), cand) {
            continue;
        }
        let before = before16(text, m.start(), 24);
        let labelled = js::test(ejs!(r"(?:tel|telephone|phone|call(?:\s+us)?|mobile|mob|fax|whatsapp|t|p|ph)\s*[.:]?\s*$", "i"), before);
        let shaped = js::test(ejs!(r"^(?:\+|00|\(?0)"), cand);
        if !labelled && !shaped {
            continue;
        }
        if js::test(ejs!(r"fax\s*[.:]?\s*$", "i"), before) {
            continue;
        }
        out.push(cand.to_string());
    }
    out
}

// ---------------------------------------------------------------- socials

pub fn social_from_url(raw: &str) -> Option<Social> {
    let u = url::Url::parse(&if raw.starts_with("//") { format!("https:{raw}") } else { raw.to_string() }).ok()?;
    if u.scheme() != "https" && u.scheme() != "http" {
        return None;
    }
    let host = u.host_str()?.to_lowercase();
    let host_is = |d: &str| host == d || host.ends_with(&format!(".{d}"));
    let network = if host_is("linkedin.com") {
        "linkedin"
    } else if host_is("facebook.com") || host_is("fb.com") {
        "facebook"
    } else if host_is("instagram.com") {
        "instagram"
    } else if host_is("twitter.com") || host_is("x.com") {
        "x"
    } else if host_is("youtube.com") {
        "youtube"
    } else if host_is("tiktok.com") {
        "tiktok"
    } else {
        return None;
    };
    let path = u.path().trim_end_matches('/').to_string();
    let seg: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if seg.is_empty() {
        return None;
    }
    let first = seg[0].to_lowercase();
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
    let id = u.query_pairs().find(|(k, _)| k == "id").map(|(_, v)| v.into_owned()).filter(|v| !v.is_empty());
    let keep = match (network, f, id) {
        ("facebook", "profile.php", Some(id)) => format!("?id={id}"),
        _ => String::new(),
    };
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

// ---------------------------------------------------------------- people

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

fn not_name_word(w: &str) -> bool {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| NOT_NAME_WORDS.split(' ').collect()).contains(w)
}

fn name_re() -> &'static regex::Regex {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| {
        let word = r"\p{Lu}(?:['’]\p{Lu})?[\p{Ll}'’-]+(?:\p{Lu}[\p{Ll}'’-]+)?";
        regex::Regex::new(&format!(
            r"^(?:(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof)\.?\s+)?{word}(?:\s+(?:\p{{Lu}}\.\s+)?(?:(?:van|von|de|da|del|der|den|di|le|la|du|bin|al|el)\s+)*{word}){{1,3}}(?:,?\s+(?:Jr|Sr)\.?|\s+(?:II|III|IV))?$"
        ))
        .unwrap()
    })
}

pub fn looks_like_name(raw: &str) -> Option<String> {
    let s = collapse(raw);
    let s = js::replace_all(ejs!(r"\s*\([^)]*\)", "g"), &s, "");
    let s = ejs!(r",\s*(?:[A-Z][A-Za-z.]{1,7})(?:[\s,]+[A-Z][A-Za-z.]{1,7})*$").replace(&s, "").into_owned();
    let s = ejs!(r"^(?:(?:Gov|Sen|Rep|Hon|Col|Gen|Lt|Ret|Capt|Cpt|Maj|Sgt|Adm|Cmdr|Rev|Fr|Sir|Dame|Judge|Amb)\.?\s+)+").replace(&s, "").into_owned();
    let s = js::trim(&s).to_string();
    let n = s.encode_utf16().count();
    if !(4..=50).contains(&n) || !name_re().is_match(&s) {
        return None;
    }
    let lower = s.to_lowercase().replace('.', "");
    if lower.split(js::is_space).filter(|w| !w.is_empty()).any(not_name_word) {
        return None;
    }
    Some(s)
}

fn looks_like_role(raw: &str) -> Option<String> {
    let s = collapse(raw);
    let n = s.encode_utf16().count();
    if !(2..=80).contains(&n) {
        return None;
    }
    if js::test(ejs!(r"@|https?:|www\.|\d{4,}"), &s) {
        return None;
    }
    if s.split(' ').count() > 10 || looks_like_name(&s).is_some() {
        return None;
    }
    Some(s)
}

const HEADING: &[&str] = &["h2", "h3", "h4", "h5", "h6", "strong", "b"];

fn card_class(s: &str) -> bool {
    js::test(ejs!(r"\b(team|staff|member|person|people|profile|bio|employee|doctor|dentist|practitioner|clinician|our-people|leadership|founder)", "i"), s)
}
fn role_class(s: &str) -> bool {
    js::test(ejs!(r"\b(role|position|job|title|designation|subtitle|occupation)\b", "i"), s)
}
fn name_class(s: &str) -> bool {
    js::test(ejs!(r"\b(name|fullname|full-name)\b", "i"), s)
}

fn people_from_cards(d: &Doc) -> Vec<PagePerson> {
    let mut out = Vec::new();
    let mut cards = Vec::new();
    walk(d, d.root(), &mut Vec::new(), &mut |el, _| {
        let cls = format!("{} {}", d.attr(el, "class").unwrap_or(""), d.attr(el, "id").unwrap_or(""));
        if card_class(&cls) {
            cards.push(el);
        }
    });
    let cls = |e: usize| d.attr(e, "class").unwrap_or("").to_string();
    for card in cards {
        let Some(name_el) = descendants(d, card, &|e| name_class(&cls(e)) || HEADING.contains(&d.name(e).unwrap_or(""))).first().copied() else { continue };
        let Some(name) = looks_like_name(&text_of(d, name_el)) else { continue };
        let mut role = None;
        let role_el = descendants(d, card, &|e| e != name_el && role_class(&cls(e)) && !name_class(&cls(e))).first().copied();
        if let Some(r) = role_el {
            role = looks_like_role(&text_of(d, r));
        }
        if role.is_none() {
            let mut sib = d.next_sibling(name_el);
            while let Some(s) = sib {
                if d.is_element(s) || d.text(s).is_some_and(|t| !collapse(t).is_empty()) {
                    break;
                }
                sib = d.next_sibling(s);
            }
            if let Some(s) = sib {
                role = looks_like_role(&if d.is_element(s) { text_of(d, s) } else { d.text(s).unwrap_or("").to_string() });
            }
        }
        let names = descendants(d, card, &|e| (name_class(&cls(e)) || HEADING.contains(&d.name(e).unwrap_or(""))) && looks_like_name(&text_of(d, e)).is_some());
        let distinct: HashSet<Option<String>> = names.iter().map(|&e| looks_like_name(&text_of(d, e))).collect();
        let single = distinct.len() == 1;
        let anchors = if single { descendants(d, card, &|e| d.name(e) == Some("a")) } else { vec![] };
        let mut mails: Vec<String> = Vec::new();
        let mut profiles: Vec<String> = Vec::new();
        for a in anchors {
            let href = d.attr(a, "href").unwrap_or("");
            if js::test(ejs!("^mailto:", "i"), href) {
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
        out.push(PagePerson { name, role, email: (mails.len() == 1).then(|| mails[0].clone()), linkedin: (profiles.len() == 1).then(|| profiles[0].clone()) });
    }
    out
}

const TEXT_BLOCK: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "strong", "b", "span", "div", "dt", "dd", "figcaption", "em"];
const CHROME: &[&str] = &["nav", "header", "footer", "aside", "form", "button", "select"];

fn people_from_headings(d: &Doc, page_url: &str) -> Vec<PagePerson> {
    let mut blocks: Vec<(String, bool)> = Vec::new();
    walk(d, d.root(), &mut Vec::new(), &mut |el, parents| {
        let name = d.name(el).unwrap_or("");
        if !TEXT_BLOCK.contains(&name) || CHROME.contains(&name) || parents.iter().any(|&p| CHROME.contains(&d.name(p).unwrap_or("")) || SKIP_TEXT_TAGS.contains(&d.name(p).unwrap_or(""))) {
            return;
        }
        if !descendants(d, el, &|e| BLOCK_TAGS.contains(&d.name(e).unwrap_or("")) && d.name(e) != Some("br")).is_empty() {
            return;
        }
        let text = text_of(d, el);
        if text.is_empty() || blocks.last().is_some_and(|b| b.0 == text) {
            return;
        }
        let last2 = &parents[parents.len().saturating_sub(2)..];
        let nameish = HEADING.contains(&name) || name_class(d.attr(el, "class").unwrap_or("")) || last2.iter().any(|&p| HEADING.contains(&d.name(p).unwrap_or("")));
        blocks.push((text, nameish));
    });
    let mut out = Vec::new();
    for i in 0..blocks.len() {
        if !blocks[i].1 {
            continue;
        }
        let Some(name) = looks_like_name(&blocks[i].0) else { continue };
        for next in blocks.iter().skip(i + 1).take(2) {
            if looks_like_name(&next.0).is_some() {
                break;
            }
            if let Some(role) = looks_like_role(&next.0) {
                if job_words(&role) && !js::test(ejs!(r"[.!?]$"), &role) && !js::test(ejs!(r"\b(are|is|our|we|you|your|for every)\b", "i"), &role) {
                    out.push(PagePerson { name: name.clone(), role: Some(role), email: None, linkedin: None });
                    break;
                }
            }
        }
    }
    let path = url::Url::parse(page_url).map(|u| u.path().to_string()).unwrap_or_else(|_| "/".into());
    let distinct: HashSet<String> = out.iter().map(|p| p.name.to_lowercase()).collect();
    let team = js::test(ejs!(r"(^|/)(team|our-team|the-team|meet-the-team|meet-us|people|our-people|staff|leadership|leaders|founders?|management|board|about|about-us|who-we-are|our-story|company)(/|$)", "i"), &path);
    if distinct.len() >= if team { 2 } else { 3 } {
        out
    } else {
        vec![]
    }
}

fn job_words(s: &str) -> bool {
    js::test(ejs!(r"\b(chief|officer|ceo|cfo|coo|cto|cmo|cio|president|founder|co-?founder|owner|partner|director|manager|head|lead|vp|vice|chair|chairman|chairwoman|chairperson|advisor|adviser|principal|associate|engineer|developer|designer|consultant|analyst|specialist|coordinator|administrator|accountant|attorney|lawyer|counsel|dentist|doctor|physician|surgeon|nurse|hygienist|therapist|architect|agent|broker|realtor|secretary|treasurer|trustee|executive|supervisor|superintendent|dean|professor|lecturer|teacher|editor|producer|chef|stylist|technician|representative|recruiter|assistant|controller|strategist|scientist|researcher|officer|board member)\b", "i"), s)
}

// ---------------------------------------------------------------- JSON-LD (keys in document order, as JSON.parse)

/// JSON with object keys in the order written (Object.entries' order).
#[derive(Debug, Clone)]
enum OJ {
    Null,
    Bool,
    Num,
    Str(String),
    Arr(Vec<OJ>),
    Obj(Vec<(String, OJ)>),
}

impl OJ {
    fn get(&self, k: &str) -> Option<&OJ> {
        match self {
            OJ::Obj(m) => m.iter().rev().find(|(x, _)| x == k).map(|(_, v)| v),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            OJ::Str(s) => Some(s),
            _ => None,
        }
    }
    fn truthy(&self) -> bool {
        !matches!(self, OJ::Null) && !matches!(self, OJ::Str(s) if s.is_empty())
    }
}

/// Parses with serde_json's rules but keeps key order (duplicate keys: the last value, at its first place).
fn parse_ordered(s: &str) -> Option<OJ> {
    struct Seed;
    impl<'de> serde::de::DeserializeSeed<'de> for Seed {
        type Value = OJ;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<OJ, D::Error> {
            d.deserialize_any(V)
        }
    }
    struct V;
    impl<'de> serde::de::Visitor<'de> for V {
        type Value = OJ;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("json")
        }
        fn visit_unit<E>(self) -> Result<OJ, E> {
            Ok(OJ::Null)
        }
        fn visit_bool<E>(self, _: bool) -> Result<OJ, E> {
            Ok(OJ::Bool)
        }
        fn visit_i64<E>(self, _: i64) -> Result<OJ, E> {
            Ok(OJ::Num)
        }
        fn visit_u64<E>(self, _: u64) -> Result<OJ, E> {
            Ok(OJ::Num)
        }
        fn visit_f64<E>(self, _: f64) -> Result<OJ, E> {
            Ok(OJ::Num)
        }
        fn visit_str<E>(self, s: &str) -> Result<OJ, E> {
            Ok(OJ::Str(s.to_string()))
        }
        fn visit_string<E>(self, s: String) -> Result<OJ, E> {
            Ok(OJ::Str(s))
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut a: A) -> Result<OJ, A::Error> {
            let mut v = Vec::new();
            while let Some(x) = a.next_element_seed(Seed)? {
                v.push(x);
            }
            Ok(OJ::Arr(v))
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(self, mut a: A) -> Result<OJ, A::Error> {
            let mut m: Vec<(String, OJ)> = Vec::new();
            while let Some(k) = a.next_key::<String>()? {
                let v = a.next_value_seed(Seed)?;
                match m.iter_mut().find(|(x, _)| *x == k) {
                    Some(e) => e.1 = v,
                    None => m.push((k, v)),
                }
            }
            Ok(OJ::Obj(m))
        }
    }
    let mut de = serde_json::Deserializer::from_str(s);
    let v = serde::de::DeserializeSeed::deserialize(Seed, &mut de).ok()?;
    de.end().ok()?;
    Some(v)
}

fn as_array(v: Option<&OJ>) -> Vec<&OJ> {
    match v {
        None | Some(OJ::Null) => vec![],
        Some(OJ::Arr(a)) => a.iter().collect(),
        Some(x) => vec![x],
    }
}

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

const PERSON_PARENT_KEYS: &[&str] = &["employee", "employees", "founder", "founders", "member", "members", "staff", "owner", "director", "directors", "contactPoint", "@graph", ""];
const BUSINESS_SKIP_TYPES: &[&str] = &["Person", "PostalAddress", "WebSite", "WebPage", "BreadcrumbList", "ListItem", "ImageObject", "SearchAction", "Review", "Rating", "AggregateRating", "Article", "BlogPosting", "Offer", "Product"];

/// `String(v)` for a JSON-LD @type entry.
fn js_string(v: &OJ) -> String {
    match v {
        OJ::Str(s) => s.clone(),
        OJ::Null => "null".into(),
        OJ::Arr(_) | OJ::Obj(_) => "[object Object]".into(),
        _ => String::new(),
    }
}

fn types_of(o: &OJ) -> Vec<String> {
    as_array(o.get("@type")).into_iter().map(|t| ejs!(r"^https?://schema\.org/").replace(&js_string(t), "").into_owned()).collect()
}

fn postal_to_string(a: Option<&OJ>) -> (Option<String>, Option<String>) {
    match a {
        Some(OJ::Str(s)) => (Some(collapse(s)).filter(|x| !x.is_empty()), None),
        Some(o @ OJ::Obj(_)) => {
            let country = match o.get("addressCountry") {
                Some(c @ OJ::Obj(_)) => c.get("name"),
                other => other,
            };
            let parts: Vec<String> = [o.get("streetAddress"), o.get("addressLocality"), o.get("addressRegion"), o.get("postalCode"), country]
                .iter()
                .map(|p| p.and_then(OJ::as_str).map(collapse).unwrap_or_default())
                .filter(|p| !p.is_empty())
                .collect();
            (if parts.is_empty() { None } else { Some(parts.join(", ")) }, normalise_country(country.and_then(OJ::as_str)))
        }
        _ => (None, None),
    }
}

fn parse_json_ld(blocks: &[String]) -> JsonLdFacts {
    let mut f = JsonLdFacts::default();
    fn visit(node: &OJ, parent_key: &str, depth: usize, f: &mut JsonLdFacts) {
        if depth > 8 {
            return;
        }
        match node {
            OJ::Arr(a) => {
                for n in a {
                    visit(n, parent_key, depth + 1, f);
                }
                return;
            }
            OJ::Obj(_) => {}
            _ => return,
        }
        let o = node;
        let types = types_of(o);
        if types.iter().any(|t| t == "Person") {
            if let (true, Some(OJ::Str(n))) = (PERSON_PARENT_KEYS.contains(&parent_key), o.get("name")) {
                let name = looks_like_name(n).or_else(|| (js::trim(n).split(js::is_space).filter(|w| !w.is_empty()).count() >= 2).then(|| collapse(n)));
                if let Some(name) = name {
                    let email = o.get("email").and_then(OJ::as_str).and_then(clean_email);
                    let linkedin = as_array(o.get("sameAs"))
                        .into_iter()
                        .chain(as_array(o.get("url")))
                        .filter_map(|u| u.as_str().and_then(social_from_url))
                        .find(|x| x.network == "linkedin" && x.url.contains("/in/"))
                        .map(|x| x.url);
                    let role = o.get("jobTitle").and_then(OJ::as_str).map(collapse);
                    f.people.push(PagePerson { name, role, email, linkedin });
                }
            }
            return;
        }
        if ["review", "author", "creator"].contains(&parent_key) {
            return;
        }
        let is_business = !types.is_empty() && !types.iter().any(|t| BUSINESS_SKIP_TYPES.contains(&t.as_str()));
        if is_business || types.iter().any(|t| t == "ContactPoint") {
            if is_business && f.name.is_none() {
                if let Some(OJ::Str(n)) = o.get("name") {
                    f.name = Some(collapse(n));
                }
            }
            if is_business && f.description.is_none() {
                if let Some(OJ::Str(n)) = o.get("description") {
                    f.description = Some(collapse(n));
                }
            }
            f.emails.extend(as_array(o.get("email")).into_iter().filter_map(OJ::as_str).map(str::to_string));
            f.phones.extend(as_array(o.get("telephone")).into_iter().filter_map(OJ::as_str).map(str::to_string));
            f.same_as.extend(as_array(o.get("sameAs")).into_iter().filter_map(OJ::as_str).map(str::to_string));
            if is_business && f.address.is_none() && o.get("address").is_some_and(OJ::truthy) {
                let (text, country) = postal_to_string(as_array(o.get("address")).first().copied());
                f.address = text;
                f.country = country;
            }
        }
        if let OJ::Obj(m) = o {
            for (k, v) in m {
                if k == "address" || k == "sameAs" || k == "@context" {
                    continue;
                }
                if matches!(v, OJ::Obj(_) | OJ::Arr(_)) {
                    visit(v, k, depth + 1, f);
                }
            }
        }
    }
    for raw in blocks {
        let t = js::trim(raw);
        let t = js::replace_all(ejs!(r"^<!--|-->$", "g"), t, "");
        if let Some(v) = parse_ordered(&t) {
            visit(&v, "", 0, &mut f);
        }
    }
    f
}

// ---------------------------------------------------------------- page

/// `new URL(href, base).href`.
pub fn resolve_url(href: &str, base: &str) -> Option<String> {
    let b = url::Url::parse(base).ok()?;
    b.join(js::trim(href)).ok().map(|u| u.to_string())
}

pub fn extract_page(html_text: &str, page_url: &str, country_hint: Option<&str>) -> PageFacts {
    let d = Doc::parse(html_text);
    let mut title: Option<String> = None;
    let mut meta: HashMap<String, String> = HashMap::new();
    let mut links: Vec<PageLink> = Vec::new();
    let mut json_ld: Vec<String> = Vec::new();
    let mut emails: Vec<String> = Vec::new();
    let mut phones: Vec<String> = Vec::new();
    let mut address_blocks: Vec<String> = Vec::new();
    let mut micro: HashMap<String, String> = HashMap::new();
    walk(&d, d.root(), &mut Vec::new(), &mut |el, _| {
        let tag = d.name(el).unwrap_or("");
        if tag == "title" && title.is_none() {
            title = Some(text_of(&d, el)).filter(|t| !t.is_empty());
        }
        if tag == "meta" {
            let key = d.attr(el, "name").or_else(|| d.attr(el, "property")).map(str::to_lowercase);
            if let (Some(k), Some(c)) = (key, d.attr(el, "content")) {
                if !k.is_empty() && !c.is_empty() && !meta.contains_key(&k) {
                    meta.insert(k, collapse(c));
                }
            }
        }
        if tag == "script" && d.attr(el, "type").unwrap_or("").to_lowercase().contains("ld+json") {
            json_ld.push(d.children(el).iter().map(|&c| d.text(c).unwrap_or("").to_string()).collect());
        }
        if tag == "a" {
            if let Some(href) = d.attr(el, "href").filter(|h| !h.is_empty()) {
                let text = text_of(&d, el);
                if js::test(ejs!("^mailto:", "i"), href) {
                    if let Some(e) = clean_email(href) {
                        emails.push(e);
                    }
                } else if js::test(ejs!("^tel:", "i"), href) {
                    phones.push(ejs!("^tel:", "i").replace(href, "").into_owned());
                } else if let Some(cf) = js::group(ejs!(r"/cdn-cgi/l/email-protection#([0-9a-f]+)", "i"), href, 1) {
                    if let Some(e) = clean_email(&decode_cf_email(&cf).unwrap_or_default()) {
                        emails.push(e);
                    }
                } else if let Some(h) = resolve_url(href, page_url) {
                    links.push(PageLink { href: h, text });
                }
            }
        }
        if let Some(cf) = d.attr(el, "data-cfemail").filter(|c| !c.is_empty()) {
            if let Some(e) = clean_email(&decode_cf_email(cf).unwrap_or_default()) {
                emails.push(e);
            }
        }
        if tag == "address" {
            address_blocks.push(text_of(&d, el));
        }
        if let Some(prop) = d.attr(el, "itemprop").filter(|p| !p.is_empty()) {
            let p = prop.to_lowercase();
            if ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry", "telephone", "email"].contains(&p.as_str()) {
                let v = d.attr(el, "content").map(str::to_string).unwrap_or_else(|| text_of(&d, el));
                if !v.is_empty() && micro.get(&p).is_none_or(|x| x.is_empty()) {
                    micro.insert(p, v);
                }
            }
        }
    });
    let ld = parse_json_ld(&json_ld);
    let mut body = Vec::new();
    visible_text(&d, d.root(), &mut body);
    let body = body.join(" ");
    emails.extend(emails_in_text(&body));
    emails.extend(ld.emails.iter().filter_map(|e| clean_email(e)));
    if let Some(e) = micro.get("email").and_then(|e| clean_email(e)) {
        emails.push(e);
    }
    phones.extend(phones_in_text(&js::replace_all(ejs!(r"[ \t]+", "g"), &body, " ")));
    phones.extend(ld.phones.iter().cloned());
    if let Some(t) = micro.get("telephone") {
        phones.push(t.clone());
    }
    let micro_address: Vec<String> = ["streetaddress", "addresslocality", "addressregion", "postalcode", "addresscountry"].iter().filter_map(|k| micro.get(*k).map(|v| collapse(v))).filter(|v| !v.is_empty()).collect();
    let micro_address = micro_address.join(", ");
    let address = ld.address.clone().or_else(|| (!micro_address.is_empty()).then(|| micro_address.clone()));
    let country = ld.country.clone().or_else(|| normalise_country(micro.get("addresscountry").map(String::as_str))).or_else(|| country_hint.map(str::to_string));
    let mut phone_out: Vec<String> = Vec::new();
    for p in &phones {
        if let Some(n) = normalise_phone(p, country.as_deref()) {
            if !phone_out.contains(&n) {
                phone_out.push(n);
            }
        }
    }
    let mut socials: Vec<(String, Social)> = Vec::new();
    for href in links.iter().map(|l| l.href.clone()).chain(ld.same_as.iter().cloned()) {
        if let Some(s) = social_from_url(&href) {
            let k = s.url.to_lowercase();
            match socials.iter_mut().find(|(x, _)| *x == k) {
                Some(e) => e.1 = s,
                None => socials.push((k, s)),
            }
        }
    }
    let mut people: Vec<(String, PagePerson)> = Vec::new();
    for p in ld.people.iter().cloned().chain(people_from_cards(&d)).chain(people_from_headings(&d, page_url)) {
        let k = p.name.to_lowercase();
        match people.iter_mut().find(|(x, _)| *x == k) {
            Some(e) => {
                let prev = &e.1;
                e.1 = PagePerson { name: prev.name.clone(), role: prev.role.clone().or(p.role), email: prev.email.clone().or(p.email), linkedin: prev.linkedin.clone().or(p.linkedin) };
            }
            None => people.push((k, p)),
        }
    }
    let mut unique_emails: Vec<String> = Vec::new();
    for e in emails {
        if !unique_emails.contains(&e) {
            unique_emails.push(e);
        }
    }
    let address = address.or_else(|| address_blocks.iter().map(|a| collapse(a)).find(|a| (9..300).contains(&a.encode_utf16().count())));
    PageFacts {
        title: title.or_else(|| meta.get("og:title").cloned().filter(|t| !t.is_empty())).or_else(|| ld.name.clone().filter(|t| !t.is_empty())),
        description: meta.get("description").cloned().filter(|t| !t.is_empty()).or_else(|| meta.get("og:description").cloned().filter(|t| !t.is_empty())).or_else(|| ld.description.clone().filter(|t| !t.is_empty())),
        emails: unique_emails,
        phones: phone_out,
        socials: socials.into_iter().map(|(_, s)| s).collect(),
        people: people.into_iter().map(|(_, p)| p).collect(),
        links,
        address,
        country,
    }
}
