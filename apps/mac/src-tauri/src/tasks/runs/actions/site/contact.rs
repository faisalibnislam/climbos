//! packages/runs/src/site/contact.ts: contact details across a crawled site, and where they disagree with the
//! business's own (name, address and phone consistency).

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::links::escape_html;
use crate::tasks::runs::schemas::{n, opt, s, strings};

/// The last ten digits of a phone number.
pub fn phone_key(t: &str) -> String {
    let digits: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
    let d = digits.strip_prefix("00").unwrap_or(&digits);
    let len = d.len();
    d[len.saturating_sub(10)..].to_string()
}

fn abbreviation(w: &str) -> Option<&'static str> {
    Some(match w {
        "street" => "st",
        "avenue" => "ave",
        "road" => "rd",
        "suite" => "ste",
        "boulevard" => "blvd",
        "drive" => "dr",
        "lane" => "ln",
        "court" => "ct",
        "place" => "pl",
        "square" => "sq",
        "highway" => "hwy",
        "parkway" => "pkwy",
        "north" => "n",
        "south" => "s",
        "east" => "e",
        "west" => "w",
        "floor" => "fl",
        "unit" => "unit",
        "apartment" => "apt",
        _ => return None,
    })
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// Address words, lowercased, with common abbreviations folded.
pub fn address_words(t: Option<&str>) -> Vec<String> {
    static NON: OnceLock<Regex> = OnceLock::new();
    let lower = t.unwrap_or_default().to_lowercase();
    let spaced = re(&NON, r"[^\p{L}\p{N}]+").replace_all(&lower, " ");
    spaced.trim().split(' ').filter(|w| !w.is_empty()).map(|w| abbreviation(w).map(String::from).unwrap_or_else(|| w.to_string())).collect()
}

fn postcode(t: &str) -> Option<String> {
    static PC: OnceLock<Regex> = OnceLock::new();
    re(&PC, r"(?i-u)\b([A-Z]{1,2}[0-9][A-Z0-9]?\s*[0-9][A-Z]{2}|[0-9]{5}(?:-[0-9]{4})?)\b").captures(t).and_then(|c| c.get(1)).map(|m| m.as_str().split_whitespace().collect::<String>().to_lowercase())
}

/// True when a page's address names the same street and, when both have one, the same postcode.
pub fn same_address(official: &str, shown: &str) -> bool {
    let street = address_words(official.split(',').next());
    let page: Vec<String> = address_words(Some(shown));
    if street.is_empty() {
        return false;
    }
    let core: Vec<&String> = street.iter().filter(|w| !["st", "ave", "rd", "ste", "blvd", "dr", "ln"].contains(&w.as_str())).take(3).collect();
    if !core.iter().all(|w| page.contains(w)) {
        return false;
    }
    match (postcode(official), postcode(shown)) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

fn same_name(a: &str, b: &str) -> bool {
    static NON: OnceLock<Regex> = OnceLock::new();
    static END: OnceLock<Regex> = OnceLock::new();
    let norm = |t: &str| {
        let l = t.to_lowercase().replace('&', "and");
        let x = re(&NON, r"[^\p{L}\p{N}]+").replace_all(&l, "").into_owned();
        re(&END, r"(ltd|llc|inc|limited|co)$").replace(&x, "").into_owned()
    };
    norm(a) == norm(b)
}

/// The business's own details.
#[derive(Debug, Clone, PartialEq)]
pub struct Official {
    pub name: String,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub address: Option<String>,
}

impl Official {
    pub fn to_json(&self) -> Value {
        json!({ "name": self.name, "phone": self.phone, "email": self.email, "address": self.address })
    }
    pub fn read(v: &Value) -> Official {
        Official { name: s(v, "name").into(), phone: opt(v, "phone").map(String::from), email: opt(v, "email").map(String::from), address: opt(v, "address").map(String::from) }
    }
}

/// Distinct values with the pages showing each.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub value: String,
    pub pages: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SiteContacts {
    pub phones: Vec<Found>,
    pub emails: Vec<Found>,
    pub addresses: Vec<Found>,
    pub names: Vec<Found>,
    pub checked: Vec<String>,
    pub contact_page: Option<String>,
}

fn found_json(f: &[Found]) -> Value {
    json!(f.iter().map(|x| json!({ "value": x.value, "pages": x.pages })).collect::<Vec<_>>())
}

impl SiteContacts {
    pub fn to_json(&self) -> Value {
        json!({ "phones": found_json(&self.phones), "emails": found_json(&self.emails), "addresses": found_json(&self.addresses), "names": found_json(&self.names), "checked": self.checked, "contactPage": self.contact_page })
    }
}

fn contact_page_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)(contact|get-in-touch|find-us|location|visit-us|book)")
}

/// siteContacts(): what the working pages show.
pub fn site_contacts(pages: &[Value]) -> SiteContacts {
    let ok: Vec<&Value> = pages.iter().filter(|p| (200.0..300.0).contains(&n(p, "status")) && (n(p, "wordCount") > 0.0 || p.get("contact").is_some_and(|c| !c.is_null()))).collect();
    let collect = |field: &str, key_of: &dyn Fn(&str) -> String| -> Vec<Found> {
        let mut m: Vec<(String, Found)> = vec![];
        for p in &ok {
            for v in strings(p.get("contact").and_then(|c| c.get(field))) {
                let k = key_of(&v);
                if k.is_empty() {
                    continue;
                }
                let url = s(p, "url").to_string();
                match m.iter_mut().find(|(kk, _)| *kk == k) {
                    None => m.push((k, Found { value: v, pages: vec![url] })),
                    Some((_, e)) => {
                        if !e.pages.contains(&url) {
                            e.pages.push(url)
                        }
                    }
                }
            }
        }
        let mut out: Vec<Found> = m.into_iter().map(|(_, f)| f).collect();
        out.sort_by(|a, b| b.pages.len().cmp(&a.pages.len()));
        out
    };
    let contact_page = ok
        .iter()
        .find(|p| {
            let path = url::Url::parse(s(p, "url")).map(|u| u.path().to_string()).unwrap_or_default();
            contact_page_re().is_match(&path) || contact_page_re().is_match(opt(p, "title").unwrap_or_default())
        })
        .map(|p| s(p, "url").to_string());
    SiteContacts {
        phones: collect("phones", &|v| phone_key(v)),
        emails: collect("emails", &|v| v.to_lowercase()),
        addresses: collect("addresses", &|v| address_words(Some(v)).join(" ")),
        names: collect("names", &|v| v.to_lowercase().trim().to_string()),
        checked: ok.iter().map(|p| s(p, "url").to_string()).collect(),
        contact_page,
    }
}

/// A contact issue as the TypeScript object.
fn issue(kind: &str, value: Option<&str>, pages: &[String], all: Option<bool>) -> Value {
    let mut v = json!({ "kind": kind });
    if let Some(x) = value {
        v["value"] = json!(x);
    }
    v["pages"] = json!(pages);
    if let Some(a) = all {
        v["all"] = json!(a);
    }
    v
}

/// contactIssues(): where the business's details are missing or don't match.
pub fn contact_issues(found: &SiteContacts, official: &Official) -> Vec<Value> {
    let mut out = vec![];
    if found.checked.is_empty() {
        return out;
    }
    let with_phone: Vec<&String> = found.phones.iter().flat_map(|p| &p.pages).collect();
    let no_phone: Vec<String> = found.checked.iter().filter(|u| !with_phone.contains(u)).cloned().collect();
    if !no_phone.is_empty() {
        out.push(issue("missing_phone", None, &no_phone, Some(no_phone.len() == found.checked.len())));
    }
    if let Some(ph) = official.phone.as_deref().filter(|p| !p.is_empty()) {
        let want = phone_key(ph);
        for p in &found.phones {
            if phone_key(&p.value) != want {
                out.push(issue("other_phone", Some(&p.value), &p.pages, None));
            }
        }
    }
    let with_email: Vec<&String> = found.emails.iter().flat_map(|e| &e.pages).collect();
    if let Some(em) = official.email.as_deref().filter(|e| !e.is_empty()) {
        for e in &found.emails {
            if e.value.to_lowercase() != em.to_lowercase() {
                out.push(issue("other_email", Some(&e.value), &e.pages, None));
            }
        }
        let where_ = found.contact_page.clone().unwrap_or_else(|| found.checked[0].clone());
        if !with_email.contains(&&where_) {
            out.push(issue("missing_email", None, &[where_], None));
        }
    }
    if let Some(addr) = official.address.as_deref().filter(|a| !a.is_empty()) {
        for a in &found.addresses {
            if !same_address(addr, &a.value) {
                out.push(issue("address_mismatch", Some(&a.value), &a.pages, None));
            }
        }
        if !found.addresses.iter().any(|a| same_address(addr, &a.value)) {
            out.push(issue("missing_address", None, &[found.contact_page.clone().unwrap_or_else(|| found.checked[0].clone())], None));
        }
    }
    for nm in &found.names {
        if !official.name.is_empty() && !same_name(&nm.value, &official.name) {
            out.push(issue("name_mismatch", Some(&nm.value), &nm.pages, None));
        }
    }
    out
}

/// A footer block with the business's name, address, phone and email.
pub fn contact_snippet(o: &Official) -> String {
    let mut lines = vec!["<address class=\"business-contact\">".to_string(), format!("  <strong>{}</strong><br>", escape_html(&o.name))];
    if let Some(a) = o.address.as_deref().filter(|x| !x.is_empty()) {
        lines.push(format!("  {}<br>", escape_html(a)));
    }
    if let Some(p) = o.phone.as_deref().filter(|x| !x.is_empty()) {
        lines.push(format!("  <a href=\"tel:{}\">{}</a><br>", tel(p), escape_html(p)));
    }
    if let Some(e) = o.email.as_deref().filter(|x| !x.is_empty()) {
        lines.push(format!("  <a href=\"mailto:{}\">{}</a>", escape_html(e), escape_html(e)));
    }
    lines.push("</address>".into());
    lines.join("\n")
}

/// `phone.replace(/[^\d+]/g, "")`.
pub fn tel(p: &str) -> String {
    p.chars().filter(|c| c.is_ascii_digit() || *c == '+').collect()
}
