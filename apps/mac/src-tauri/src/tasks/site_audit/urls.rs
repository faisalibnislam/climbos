//! STUB of packages/seo/src/url-utils.ts for the page analyzer (normalizeUrl, isSameOrigin). The crawl branch's
//! urls.rs is the full port and replaces this file at merge; keep these two signatures.

const TRACKING_PARAMS: &[&str] = &["_pos", "_sid", "_ss", "_kx", "srsltid", "fbclid", "gclid", "gbraid", "wbraid", "dclid", "msclkid", "mc_cid", "mc_eid"];

/// url-utils.ts `normalizeUrl`: resolved against `base`, no fragment, tracking parameters dropped (unless kept),
/// the query sorted by key (stable) and the host lower-cased; None when it isn't http(s) or can't be parsed.
pub fn normalize_url(raw: &str, base: Option<&str>, keep_tracking_params: bool) -> Option<String> {
    let mut u = match base {
        Some(b) => url::Url::parse(b).ok()?.join(raw).ok()?,
        None => url::Url::parse(raw).ok()?,
    };
    if u.scheme() != "http" && u.scheme() != "https" {
        return None;
    }
    u.set_fragment(None);
    if u.query().is_some() {
        let mut pairs: Vec<(String, String)> = u.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        if !keep_tracking_params {
            pairs.retain(|(k, _)| !TRACKING_PARAMS.contains(&k.as_str()) && !k.starts_with("utm_"));
        }
        // URLSearchParams.sort(): stable, by UTF-16 code units of the name.
        pairs.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        if pairs.is_empty() {
            u.set_query(None);
        } else {
            let q = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs.iter()).finish();
            u.set_query(Some(&q));
        }
    }
    Some(u.to_string())
}

fn effective_port(u: &url::Url) -> String {
    match u.port() {
        Some(p) => p.to_string(),
        None => if u.scheme() == "https" { "443" } else { "80" }.to_string(),
    }
}

fn equivalent_hosts(a: &str, b: &str) -> bool {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    a == b || a == format!("www.{b}") || b == format!("www.{a}")
}

/// url-utils.ts `isSameOrigin`: the same host (www or not), protocol and port, or an http → https upgrade on default
/// ports.
pub fn is_same_origin(url: &str, origin: &str) -> bool {
    let (Ok(u), Ok(o)) = (url::Url::parse(url), url::Url::parse(origin)) else { return false };
    if !equivalent_hosts(u.host_str().unwrap_or(""), o.host_str().unwrap_or("")) {
        return false;
    }
    let (op, up) = (effective_port(&o), effective_port(&u));
    if o.scheme() == u.scheme() {
        return op == up;
    }
    o.scheme() == "http" && u.scheme() == "https" && op == "80" && up == "443"
}
