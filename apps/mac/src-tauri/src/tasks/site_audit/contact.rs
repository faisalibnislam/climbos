//! packages/seo/src/contact.ts: the contact details a page shows (tel: and mailto: links, phone numbers in the visible
//! text, <address> blocks and schema.org business data in JSON-LD), so a site's name, address and phone can be
//! checked for agreement everywhere.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::super::js;
use super::super::livoform::insights::{is_js_ws, js_trim, JS_WS};

const MAX_ITEMS: usize = 5;
const MAX_JSONLD_CHARS: usize = 60_000;

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// What one page says about how to reach the business (PageContact).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Contact {
    pub phones: Vec<String>,
    pub emails: Vec<String>,
    pub addresses: Vec<String>,
    pub names: Vec<String>,
    pub schema_types: Vec<String>,
}

#[derive(Clone, Copy)]
pub enum Field {
    Phones,
    Emails,
    Addresses,
    Names,
    SchemaTypes,
}

impl Contact {
    pub fn to_json(&self) -> Value {
        json!({ "phones": self.phones, "emails": self.emails, "addresses": self.addresses, "names": self.names, "schemaTypes": self.schema_types })
    }
    pub fn is_empty(&self) -> bool {
        self.phones.is_empty() && self.emails.is_empty() && self.addresses.is_empty() && self.names.is_empty() && self.schema_types.is_empty()
    }
    fn list(&mut self, f: Field) -> &mut Vec<String> {
        match f {
            Field::Phones => &mut self.phones,
            Field::Emails => &mut self.emails,
            Field::Addresses => &mut self.addresses,
            Field::Names => &mut self.names,
            Field::SchemaTypes => &mut self.schema_types,
        }
    }
    /// contact.ts `addContact`.
    pub fn add(&mut self, f: Field, value: Option<&str>) {
        push(self.list(f), value, MAX_ITEMS, matches!(f, Field::Phones));
    }
}

/// `s.replace(/\s+/g, " ").trim()`.
pub fn collapse_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for c in s.chars() {
        if is_js_ws(c) {
            if !in_ws {
                out.push(' ');
            }
            in_ws = true;
        } else {
            out.push(c);
            in_ws = false;
        }
    }
    js_trim(&out).to_string()
}

/// contact.ts `phoneDigits`: the digits, without a leading international 00.
pub fn phone_digits(s: &str) -> String {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    d.strip_prefix("00").map(String::from).unwrap_or(d)
}

/// `s.slice(-10)` on ASCII digits.
fn last10(s: &str) -> &str {
    &s[s.len().saturating_sub(10)..]
}

fn key_of(v: &str, phone: bool) -> String {
    if phone {
        last10(&phone_digits(v)).to_string()
    } else {
        v.to_lowercase()
    }
}

fn push(list: &mut Vec<String>, value: Option<&str>, max: usize, phone: bool) {
    let v = js::slice(&collapse_ws(value.unwrap_or("")), 200);
    if v.is_empty() || list.len() >= max || list.iter().any(|x| key_of(x, phone) == key_of(&v, phone)) {
        return;
    }
    list.push(v);
}

/// contact.ts `phonesInText`: 10 to 15 digits with the usual separators, not dates or prices.
pub fn phones_in_text(text: &str, max: usize) -> Vec<String> {
    static PHONE: OnceLock<Regex> = OnceLock::new();
    static DATE: OnceLock<Regex> = OnceLock::new();
    let phone = re(&PHONE, &format!(r"(?:\+|\(|(?-u:\b))[0-9][0-9{JS_WS}().-]{{7,18}}[0-9](?-u:\b)"));
    let date = re(&DATE, r"^[0-9]{4}[-./][0-9]{1,2}[-./][0-9]{1,2}$");
    let mut out = Vec::new();
    for m in phone.find_iter(text) {
        let raw = js_trim(m.as_str());
        let digits = phone_digits(raw);
        if digits.len() < 10 || digits.len() > 15 {
            continue;
        }
        let all_digits = raw.chars().all(|c| c.is_ascii_digit()) && !raw.is_empty();
        if date.is_match(raw) || (all_digits && !raw.starts_with('0')) {
            continue;
        }
        push(&mut out, Some(raw), max, true);
    }
    out
}

/// JavaScript's `String(n)` for the numbers JSON-LD carries.
fn num_str(n: &serde_json::Number) -> String {
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    if let Some(u) = n.as_u64() {
        return u.to_string();
    }
    let f = n.as_f64().unwrap_or(0.0);
    if f.fract() == 0.0 && f.abs() < 1e21 {
        format!("{f:.0}")
    } else {
        f.to_string()
    }
}

fn str_of(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(num_str(n)),
        _ => None,
    }
}

fn as_array(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Array(a)) => a.clone(),
        None | Some(Value::Null) => vec![],
        Some(v) => vec![v.clone()],
    }
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn address_line(v: &Value) -> Option<String> {
    if let Value::String(s) = v {
        return Some(s.clone());
    }
    let o = v.as_object()?;
    let parts: Vec<String> = ["streetAddress", "addressLocality", "addressRegion", "postalCode", "addressCountry"]
        .iter()
        .filter_map(|k| {
            let p = o.get(*k);
            match p {
                Some(x) if x.is_object() || x.is_array() => {
                    if truthy(p) {
                        str_of(x.get("name"))
                    } else {
                        None
                    }
                }
                _ => str_of(p),
            }
        })
        .filter(|p| !p.is_empty() && !js_trim(p).is_empty())
        .collect();
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// contact.ts `readJsonLd`: schema.org business data from one JSON-LD block (with @graph and arrays).
pub fn read_json_ld(text: &str, into: &mut Contact) {
    if text.encode_utf16().count() > MAX_JSONLD_CHARS {
        return;
    }
    let Ok(data) = serde_json::from_str::<Value>(text) else { return };
    fn visit(node: &Value, depth: usize, into: &mut Contact) {
        if depth > 6 {
            return;
        }
        match node {
            Value::Array(a) => {
                for n in a.iter().take(50) {
                    visit(n, depth + 1, into);
                }
            }
            Value::Object(o) => {
                let types: Vec<String> = as_array(o.get("@type")).iter().filter_map(|t| str_of(Some(t))).filter(|t| !t.is_empty()).collect();
                let business = types.iter().any(|t| !["WebSite", "WebPage", "BreadcrumbList", "PostalAddress", "ImageObject"].contains(&t.as_str()));
                if business && (truthy(o.get("telephone")) || truthy(o.get("address")) || truthy(o.get("email"))) {
                    for t in &types {
                        push(&mut into.schema_types, Some(t), MAX_ITEMS, false);
                    }
                    push(&mut into.names, str_of(o.get("name")).as_deref(), MAX_ITEMS, false);
                    for t in as_array(o.get("telephone")) {
                        push(&mut into.phones, str_of(Some(&t)).as_deref(), MAX_ITEMS, true);
                    }
                    static MAILTO: OnceLock<Regex> = OnceLock::new();
                    for e in as_array(o.get("email")) {
                        let v = str_of(Some(&e)).map(|s| re(&MAILTO, "(?i)^mailto:").replace(&s, "").into_owned());
                        push(&mut into.emails, v.as_deref(), MAX_ITEMS, false);
                    }
                    for a in as_array(o.get("address")) {
                        push(&mut into.addresses, address_line(&a).as_deref(), MAX_ITEMS, false);
                    }
                }
                if truthy(o.get("@graph")) {
                    visit(&o["@graph"], depth + 1, into);
                }
            }
            _ => {}
        }
    }
    visit(&data, 0, into);
}

/// `decodeURIComponent`: None where it would throw (a bad escape or bytes that aren't UTF-8).
pub fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = |c: u8| (c as char).to_digit(16);
            let (Some(hi), Some(lo)) = (b.get(i + 1).and_then(|c| h(*c)), b.get(i + 2).and_then(|c| h(*c))) else { return None };
            out.push((hi * 16 + lo) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub enum Reach {
    Phone(String),
    Email(String),
}

/// contact.ts `contactHref`: a tel: or mailto: href's value.
pub fn contact_href(href: &str) -> Option<Reach> {
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    let h = js_trim(href);
    let stripped = re(&SCHEME, "(?i)^(tel|mailto):").replace(h, "");
    let first = stripped.split('?').next().unwrap_or("").to_string();
    let value = decode_uri_component(&first).unwrap_or(first);
    let lower = h.to_ascii_lowercase();
    if lower.starts_with("tel:") {
        let v = js_trim(&value);
        return (!v.is_empty()).then(|| Reach::Phone(v.to_string()));
    }
    if lower.starts_with("mailto:") {
        let v = js_trim(&value);
        let ok = re(&EMAIL, &format!("^[^{JS_WS}@]+@[^{JS_WS}@]+\\.[^{JS_WS}@]+$")).is_match(v);
        return ok.then(|| Reach::Email(v.to_lowercase()));
    }
    None
}

/// contact.ts `contactIsEmpty` on a stored PageContact.
pub fn contact_is_empty(c: &Value) -> bool {
    c.as_object().is_none_or(|o| o.values().all(|v| v.as_array().is_none_or(Vec::is_empty) && v.as_str().is_none_or(str::is_empty)))
}
