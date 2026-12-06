//! A value a staff member types into a person's field (rpc.ts cleanValue), normalised like an import's: the
//! packages/leads normalisers the edit used (normaliseEmail with pickEmail's typo fixes, cleanPhone, normaliseLinkedIn,
//! normaliseWebsite, domainFrom, countryCode, and the job start, seniority, department and geo readers), with the
//! import's own data tables (climbos_directory::local::normalise_data).

use std::sync::OnceLock;

use regex::Regex;

use climbos_directory::clean::js;
use climbos_directory::local::fields::{format_geo_value, map_department_value, map_seniority_value, parse_geo, parse_job_start, today_days, JobStart};
use climbos_directory::local::normalise_data::lists;

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).expect("a valid pattern"))
}

/// pickEmail(): the first address of an email column, its typing fixed ("John.Smith @ Gmial.con" ->
/// "john.smith@gmail.com"); None without an "@".
pub fn pick_email(raw: &str) -> Option<String> {
    static MAILTO: OnceLock<Regex> = OnceLock::new();
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    static AROUND: OnceLock<Regex> = OnceLock::new();
    static ANGLE: OnceLock<Regex> = OnceLock::new();
    static DOTS: OnceLock<Regex> = OnceLock::new();
    static ENDS: OnceLock<Regex> = OnceLock::new();
    let spaced = re(&MAILTO, "(?i)^mailto:").replace(raw, "").into_owned();
    let split = re(&SPLIT, &format!("(?:[;,]|{})+", js::WS_CLASS));
    let plain = |t: &str| -> Option<String> {
        let part = split.split(t).find(|p| p.contains('@'))?;
        Some(js::lower(&re(&ANGLE, "^<|>$").replace_all(js::trim(part), "")))
    };
    let tight = re(&AROUND, &format!("{ws}*([@.]){ws}*", ws = js::WS_CLASS)).replace_all(&spaced, "$1").into_owned();
    let e = plain(&tight)?;
    let at = e.rfind('@')?;
    let tidy = |s: &str| re(&ENDS, r"^\.+|\.+$").replace_all(&re(&DOTS, r"\.{2,}").replace_all(s, "."), "").into_owned();
    let local = tidy(&e[..at]);
    let mut domain = tidy(&e[at + 1..]);
    let typos = &lists().d.tld_typos;
    let typo = |t: &str| typos.iter().find(|(k, _)| k == t).map(|(_, v)| v.clone());
    // Two-part endings first, for the co.uk slips.
    let labels: Vec<&str> = domain.split('.').collect();
    let two = labels[labels.len().saturating_sub(2)..].join(".");
    let tld = if typo(&two).is_some() { two } else { domain.rsplit('.').next().unwrap_or_default().to_string() };
    if let Some(fix) = typo(&tld) {
        domain = format!("{}{fix}", &domain[..domain.len() - tld.len()]);
    }
    if let Some((_, good)) = lists().d.email_typos.iter().find(|(bad, _)| *bad == domain) {
        domain = good.clone();
    }
    Some(format!("{local}@{domain}"))
}

/// normaliseEmail(): the column's first address, typos fixed, when it is a valid address.
pub fn normalise_email(raw: &str) -> Option<String> {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    let e = pick_email(raw)?;
    let ok = re(&EMAIL, r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,24}|xn--[a-z0-9-]+)$");
    (js::len16(&e) <= 254 && ok.is_match(&e) && js::len16(e.split('@').next().unwrap_or_default()) <= 64).then_some(e)
}

/// domainFrom(): "https://www.Acme.com/about" -> "acme.com".
pub fn domain_from(raw: &str) -> Option<String> {
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    static USER: OnceLock<Regex> = OnceLock::new();
    static CUT: OnceLock<Regex> = OnceLock::new();
    static WWW: OnceLock<Regex> = OnceLock::new();
    static DOMAIN: OnceLock<Regex> = OnceLock::new();
    let s = js::lower(js::trim(raw));
    if s.is_empty() {
        return None;
    }
    let s = re(&SCHEME, r"^[a-z][a-z0-9+.-]*://").replace(&s, "").into_owned();
    let s = re(&USER, r"^[^@/]*@").replace(&s, "").into_owned();
    let s = re(&CUT, &format!("[/?#:]|{}", js::WS_CLASS)).split(&s).next().unwrap_or_default().to_string();
    let s = re(&WWW, r"^www\d?\.").replace(&s, "").into_owned();
    let s = s.strip_suffix('.').unwrap_or(&s).to_string();
    let ok = re(&DOMAIN, r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}$");
    (s.len() <= 253 && ok.is_match(&s)).then_some(s)
}

fn has_scheme(t: &str) -> bool {
    let l = t.to_ascii_lowercase();
    l.starts_with("http://") || l.starts_with("https://")
}

/// normaliseWebsite(): "https://acme.com" or "https://acme.com/shop" (the page's path kept).
pub fn normalise_website(raw: &str) -> Option<String> {
    let d = domain_from(raw)?;
    let t = js::trim(raw);
    let url = if has_scheme(t) { t.to_string() } else { format!("https://{t}") };
    match url::Url::parse(&url) {
        Ok(u) => {
            let path = if u.path() == "/" { "" } else { u.path() };
            let out = format!("{}://{}{path}", if u.scheme() == "http" { "http" } else { "https" }, u.host_str().unwrap_or_default().to_lowercase());
            Some(js::slice16(&out, 300).into_owned())
        }
        Err(_) => Some(format!("https://{d}")),
    }
}

/// decodeURIComponent, or None when it can't be decoded.
fn decode_uri_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// normaliseLinkedIn(): a personal LinkedIn profile link, as https://www.linkedin.com/in/<slug>.
pub fn normalise_linkedin(raw: &str) -> Option<String> {
    static HOST: OnceLock<Regex> = OnceLock::new();
    static PATH: OnceLock<Regex> = OnceLock::new();
    static SLUG: OnceLock<Regex> = OnceLock::new();
    let t = js::trim(raw);
    let u = url::Url::parse(&if has_scheme(t) { t.to_string() } else { format!("https://{t}") }).ok()?;
    if !re(&HOST, r"(?i)(^|\.)linkedin\.com$").is_match(u.host_str().unwrap_or_default()) {
        return None;
    }
    let m = re(&PATH, r"(?i)^/in/([^/?#]+)/?").captures(u.path())?;
    let slug = js::lower(&decode_uri_component(&m[1])?);
    re(&SLUG, r"^[\p{L}\p{N}_.%-]{2,100}$").is_match(&slug).then(|| format!("https://www.linkedin.com/in/{slug}"))
}

/// isFakeDigits(): a sequence or one repeated digit (0000000, 1234567890).
fn is_fake_digits(national: &str) -> bool {
    if national.len() < 4 {
        return true;
    }
    let first = national.as_bytes()[0];
    if national.bytes().all(|c| c == first) {
        return true;
    }
    ["0123456", "1234567", "2345678", "9876543", "8765432"].iter().any(|p| national.starts_with(p)) || ["0123456789", "1234567890", "9876543210"].iter().any(|p| national.ends_with(p))
}

/// isFakeNanp(): a US or Canadian number that can't be real.
fn is_fake_nanp(ten: &str) -> bool {
    if ten.len() != 10 || !ten.bytes().all(|c| c.is_ascii_digit()) {
        return true;
    }
    let (area, exch, line) = (&ten[0..3], &ten[3..6], &ten[6..]);
    let n11 = |s: &str| s.as_bytes()[0] >= b'2' && &s[1..] == "11";
    matches!(area.as_bytes()[0], b'0' | b'1') || matches!(exch.as_bytes()[0], b'0' | b'1') || area == "555" || n11(area) || n11(exch) || (exch == "555" && line.starts_with("01"))
}

/// cleanPhone(raw, hint).phone: "+<digits>" when the number's country is known (from the number or the row's
/// country), else digits as written; None for fake numbers and ones too short or long for their country. The
/// five-digit starts table is the one the import reads (phonePrefixInfo).
pub fn normalise_phone(raw: &str, hint: Option<&str>) -> Option<String> {
    static EXT: OnceLock<Regex> = OnceLock::new();
    let t = re(&EXT, &format!(r"(?i)(?:{ws})*(?:ext\.?|x|#)(?:{ws})*\d+$", ws = js::WS_CLASS)).replace(js::trim(raw), "").into_owned();
    let mut plus = t.starts_with('+');
    let mut d: String = t.chars().filter(char::is_ascii_digit).collect();
    if !plus && d.starts_with("00") {
        plus = true;
        d = d[2..].to_string();
    }
    let l = &lists().d;
    let plan = hint.and_then(|h| l.dial_plans.iter().find(|p| p.0 == h));
    if !plus && matches!(hint, Some("US") | Some("CA")) {
        if d.starts_with("011") && d.len() > 10 {
            plus = true;
            d = d[3..].to_string();
        } else if d.len() == 10 {
            plus = true;
            d = format!("1{d}");
        } else if d.len() == 11 && d.starts_with('1') {
            plus = true;
        }
    } else if let (false, Some((_, dial, trunk, min, max))) = (plus, plan) {
        let n = d.len() as i32;
        let fits = |len: i32| len >= *min && len <= *max;
        if !trunk.is_empty() && d.starts_with(dial.as_str()) && fits(n - dial.len() as i32) {
            plus = true;
        } else if !trunk.is_empty() && d.starts_with(trunk.as_str()) && !d.starts_with("00") && fits(n - trunk.len() as i32) {
            plus = true;
            d = format!("{dial}{}", &d[trunk.len()..]);
        } else if trunk.is_empty() && fits(n) {
            plus = true;
            d = format!("{dial}{d}");
        }
    }
    if d.len() < 6 || d.len() > 15 {
        return None;
    }
    if !plus {
        return (!is_fake_digits(&d)).then_some(d);
    }
    let start: u32 = d[..5].parse().ok()?;
    let run = l.phone_prefixes.iter().find(|r| start >= r.0 && start < r.0 + r.1)?;
    let (min_d, max_d, dial_len) = (run.5 as usize, run.6 as usize, run.7 as usize);
    if d.len() < min_d || d.len() > max_d {
        return None;
    }
    let national = &d[dial_len.min(d.len())..];
    if is_fake_digits(national) || (d.starts_with('1') && is_fake_nanp(national)) {
        return None;
    }
    Some(format!("+{d}"))
}

/// rpc.ts cleanValue(): a value for a field, normalised like an import's; "" clears it; None when it isn't valid.
pub fn clean_value(field: &str, raw: &str, country: Option<&str>) -> Option<String> {
    let t = js::trim(raw);
    if t.is_empty() {
        return Some(String::new());
    }
    match field {
        "email" => normalise_email(t),
        "phone" => normalise_phone(t, country),
        "linkedin_url" => normalise_linkedin(t),
        "website" => normalise_website(t),
        "company_domain" => domain_from(t),
        "country" => climbos_directory::clean::places::country_code(Some(t)),
        "email_status" => ["unverified", "valid", "risky", "catch_all", "invalid"].contains(&t).then(|| t.to_string()),
        "job_start_date" => match parse_job_start(Some(t), today_days()) {
            Some(JobStart::Ok { value, .. }) => Some(value),
            _ => None,
        },
        "seniority" => map_seniority_value(Some(t), false).map(str::to_string),
        "department" => map_department_value(Some(t), false).map(str::to_string),
        "geo" => match parse_geo(Some(t), None) {
            Some(Some((g, _))) => Some(format_geo_value(&g)),
            _ => None,
        },
        _ => Some(js::slice16(t, 300).into_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_like_the_import() {
        assert_eq!(normalise_email("John.Smith @ Gmial.con").as_deref(), Some("john.smith@gmail.com"));
        assert_eq!(normalise_email("mailto:<Ann@Acme.COM>; bo@acme.com").as_deref(), Some("ann@acme.com"));
        assert_eq!(normalise_email("ann..lee.@acme.co.uk").as_deref(), Some("ann.lee@acme.co.uk"));
        assert_eq!(normalise_email("not-an-email"), None);
        assert_eq!(normalise_email("a@b"), None);
        assert_eq!(normalise_phone("(512) 867-5309 ext 12", Some("US")).as_deref(), Some("+15128675309"));
        assert_eq!(normalise_phone("020 7946 0958", Some("GB")).as_deref(), Some("+442079460958"));
        assert_eq!(normalise_phone("0412 345 678", Some("AU")).as_deref(), Some("+61412345678"));
        assert_eq!(normalise_phone("555-0100", Some("US")).as_deref(), Some("5550100"));
        assert_eq!(normalise_phone("(512) 555-0100", Some("US")), None);
        assert_eq!(normalise_phone("0000000000", None), None);
        assert_eq!(normalise_phone("44 7946 0958", None).as_deref(), Some("4479460958"));
        assert_eq!(normalise_linkedin("linkedin.com/in/Jane-Doe/").as_deref(), Some("https://www.linkedin.com/in/jane-doe"));
        assert_eq!(normalise_linkedin("https://www.linkedin.com/company/acme"), None);
        assert_eq!(normalise_linkedin("https://example.com/in/jane"), None);
        assert_eq!(normalise_website("WWW.Acme.com/").as_deref(), Some("https://www.acme.com"));
        assert_eq!(normalise_website("http://acme.com/shop").as_deref(), Some("http://acme.com/shop"));
        assert_eq!(domain_from("https://www.Acme.com/about").as_deref(), Some("acme.com"));
        assert_eq!(domain_from("nope"), None);
        assert_eq!(clean_value("country", "United Kingdom", None).as_deref(), Some("GB"));
        assert_eq!(clean_value("email_status", "valid", None).as_deref(), Some("valid"));
        assert_eq!(clean_value("email_status", "great", None), None);
        assert_eq!(clean_value("title", "  ", None).as_deref(), Some(""));
        assert_eq!(clean_value("job_start_date", "Jun 2017", None).as_deref(), Some("2017-06"));
        assert_eq!(clean_value("seniority", "VP", None).as_deref(), Some("vp"));
        assert!(clean_value("geo", "30.2672,-97.7431", None).is_some());
        assert_eq!(clean_value("geo", "somewhere", None), None);
    }
}
