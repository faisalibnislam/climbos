//! RSS and Atom feeds (packages/leads/src/feeds.ts parseFeed and readFeed): an RSS 2.0, RSS 1.0 (RDF) or Atom
//! document's title and posts, read the way htmlparser2 reads XML (tag names as written, XML entities and numeric
//! references decoded, CDATA kept as text, comments and declarations left out), cached in the worker's shared cache.

use serde_json::{json, Value};

use super::sources::{cache_get, cache_set, iso_date, safe_fetch, SafeOpts, HOUR_MS};
use super::{cut, squash, trim};
use crate::tasks::db::Db;
use crate::tasks::http::Http;

#[derive(Debug, Clone, PartialEq)]
pub struct FeedPost {
    pub title: String,
    pub link: String,
    pub published: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Feed {
    pub url: String,
    pub title: Option<String>,
    pub posts: Vec<FeedPost>,
}

impl Feed {
    pub fn to_json(&self) -> Value {
        json!({ "url": self.url, "title": self.title, "posts": self.posts.iter().map(|p| json!({ "title": p.title, "link": p.link, "published": p.published })).collect::<Vec<_>>() })
    }
    pub fn from_json(v: &Value) -> Feed {
        Feed {
            url: v["url"].as_str().unwrap_or("").into(),
            title: v["title"].as_str().map(str::to_string),
            posts: v["posts"]
                .as_array()
                .map(|a| a.iter().map(|p| FeedPost { title: p["title"].as_str().unwrap_or("").into(), link: p["link"].as_str().unwrap_or("").into(), published: p["published"].as_str().map(str::to_string) }).collect())
                .unwrap_or_default(),
        }
    }
}

// ---------------------------------------------------------------- a small XML tree

#[derive(Debug, Clone)]
enum Node {
    Tag(Element),
    Text(String),
}

#[derive(Debug, Clone, Default)]
struct Element {
    name: String,
    attribs: Vec<(String, String)>,
    children: Vec<Node>,
}

impl Element {
    fn attr(&self, name: &str) -> Option<&str> {
        self.attribs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// XML's entities and numeric references (entities' decodeXML); anything else is left as written.
fn decode_xml(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest[1..].find(';').map(|e| e + 1).filter(|e| *e <= 12);
        let decoded = end.and_then(|e| {
            let name = &rest[1..e];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if name.starts_with("#x") || name.starts_with("#X") => u32::from_str_radix(&name[2..], 16).ok().and_then(char::from_u32),
                _ if name.starts_with('#') => name[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            }?;
            Some((c, e))
        });
        match decoded {
            Some((c, e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn parse_attrs(s: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let re = crate::js_re!(r#"([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?"#);
    for c in re.captures_iter(s) {
        let v = c.get(2).or(c.get(3)).or(c.get(4)).map(|m| decode_xml(m.as_str())).unwrap_or_default();
        out.push((c[1].to_string(), v));
    }
    out
}

/// The document's top-level nodes.
fn parse_xml(xml: &str) -> Vec<Node> {
    let mut stack: Vec<Element> = vec![Element::default()];
    let push = |stack: &mut Vec<Element>, n: Node| {
        if let Some(top) = stack.last_mut() {
            top.children.push(n);
        }
    };
    let mut rest = xml;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            push(&mut stack, Node::Text(decode_xml(rest)));
            break;
        };
        if lt > 0 {
            push(&mut stack, Node::Text(decode_xml(&rest[..lt])));
        }
        rest = &rest[lt..];
        if let Some(r) = rest.strip_prefix("<!--") {
            rest = r.find("-->").map(|e| &r[e + 3..]).unwrap_or("");
        } else if let Some(r) = rest.strip_prefix("<![CDATA[") {
            let e = r.find("]]>").unwrap_or(r.len());
            push(&mut stack, Node::Text(r[..e].to_string()));
            rest = r.get(e + 3..).unwrap_or("");
        } else if rest.starts_with("<?") || rest.starts_with("<!") {
            rest = rest.find('>').map(|e| &rest[e + 1..]).unwrap_or("");
        } else if let Some(r) = rest.strip_prefix("</") {
            let e = r.find('>').unwrap_or(r.len());
            let name = trim(&r[..e]).to_string();
            rest = r.get(e + 1..).unwrap_or("");
            if let Some(pos) = stack.iter().rposition(|el| el.name == name).filter(|p| *p > 0) {
                while stack.len() > pos {
                    let el = stack.pop().unwrap_or_default();
                    push(&mut stack, Node::Tag(el));
                }
            }
        } else {
            // An opening tag: its name, attributes, and whether it closes itself.
            let body = &rest[1..];
            let mut end = None;
            let mut quote: Option<char> = None;
            for (i, c) in body.char_indices() {
                match quote {
                    Some(q) if c == q => quote = None,
                    Some(_) => {}
                    None if c == '"' || c == '\'' => quote = Some(c),
                    None if c == '>' => {
                        end = Some(i);
                        break;
                    }
                    None => {}
                }
            }
            let Some(end) = end else {
                push(&mut stack, Node::Text(decode_xml(rest)));
                break;
            };
            let inner = &body[..end];
            rest = &body[end + 1..];
            let name_end = inner.find(|c: char| c.is_whitespace() || c == '/').unwrap_or(inner.len());
            let name = &inner[..name_end];
            if name.is_empty() {
                push(&mut stack, Node::Text(format!("<{inner}>")));
                continue;
            }
            let self_closing = inner.ends_with('/');
            let attrs = parse_attrs(inner[name_end..].trim_end_matches('/'));
            let el = Element { name: name.to_string(), attribs: attrs, children: vec![] };
            if self_closing {
                push(&mut stack, Node::Tag(el));
            } else {
                stack.push(el);
            }
        }
    }
    while stack.len() > 1 {
        let el = stack.pop().unwrap_or_default();
        push(&mut stack, Node::Tag(el));
    }
    stack.pop().map(|r| r.children).unwrap_or_default()
}

fn text_content(nodes: &[Node], out: &mut String) {
    for n in nodes {
        match n {
            Node::Text(t) => out.push_str(t),
            Node::Tag(e) => text_content(&e.children, out),
        }
    }
}

/// `text(n)`: the node's text with spaces squashed and trimmed ("" without a node).
fn text(e: Option<&Element>) -> String {
    let Some(e) = e else { return String::new() };
    let mut s = String::new();
    text_content(&e.children, &mut s);
    trim(&squash(&s)).to_string()
}

fn child<'a>(el: &'a Element, names: &[&str]) -> Option<&'a Element> {
    el.children.iter().find_map(|c| match c {
        Node::Tag(e) if names.contains(&e.name.to_lowercase().as_str()) => Some(e),
        _ => None,
    })
}

/// domutils `getElementsByTagName` with a test, depth first, at most `limit`.
fn elements<'a>(nodes: &'a [Node], test: &dyn Fn(&str) -> bool, limit: usize, out: &mut Vec<&'a Element>) {
    for n in nodes {
        if out.len() >= limit {
            return;
        }
        if let Node::Tag(e) = n {
            if test(&e.name) {
                out.push(e);
                if out.len() >= limit {
                    return;
                }
            }
            elements(&e.children, test, limit, out);
        }
    }
}

/// An RSS 2.0, RSS 1.0 (RDF) or Atom document's title and posts (newest first, at most 50); None when it isn't a feed.
pub fn parse_feed(xml: &str, feed_url: &str) -> Option<Feed> {
    if !crate::js_re!(r"<(rss|feed|rdf:RDF)\b", i).is_match(&cut(xml, 3000)) {
        return None;
    }
    let doc = parse_xml(xml);
    let mut roots = Vec::new();
    elements(&doc, &|n| ["rss", "feed", "rdf:rdf"].contains(&n.to_lowercase().as_str()), 1, &mut roots);
    let root = *roots.first()?;
    let atom = root.name.to_lowercase() == "feed";
    let channel = if atom { root } else { child(root, &["channel"]).unwrap_or(root) };
    let title = Some(text(child(channel, &["title"]))).filter(|t| !t.is_empty());
    let mut items = Vec::new();
    elements(&root.children, &|n| if atom { n.to_lowercase() == "entry" } else { n.to_lowercase() == "item" }, 200, &mut items);
    let base = url::Url::parse(feed_url).ok();
    let mut posts = Vec::new();
    for item in items {
        let t = text(child(item, &["title"]));
        let link = if atom {
            let links: Vec<&Element> = item
                .children
                .iter()
                .filter_map(|c| match c {
                    Node::Tag(e) if e.name.to_lowercase() == "link" => Some(e),
                    _ => None,
                })
                .collect();
            let best = links.iter().find(|l| l.attr("rel").is_none_or(|r| r.is_empty() || r == "alternate")).or(links.first());
            best.and_then(|l| l.attr("href")).unwrap_or("").to_string()
        } else {
            let l = text(child(item, &["link"]));
            if !l.is_empty() {
                l
            } else if child(item, &["guid"]).and_then(|g| g.attr("isPermaLink")) != Some("false") {
                text(child(item, &["guid"]))
            } else {
                String::new()
            }
        };
        let when = text(child(item, &["pubdate", "published", "updated", "dc:date", "issued"]));
        if t.is_empty() || link.is_empty() {
            continue;
        }
        let abs = match &base {
            Some(b) => b.join(&link).ok(),
            None => url::Url::parse(&link).ok(),
        };
        let Some(abs) = abs else { continue };
        let abs = abs.to_string();
        if !crate::js_re!(r"^https?://").is_match(&abs) {
            continue;
        }
        posts.push(FeedPost { title: cut(&t, 300), link: cut(&abs, 2000), published: iso_date(&when) });
    }
    posts.sort_by(|a, b| crate::tasks::js::locale_compare(b.published.as_deref().unwrap_or(""), a.published.as_deref().unwrap_or("")));
    posts.truncate(50);
    Some(Feed { url: feed_url.into(), title, posts })
}

pub const FEED_TTL_MS: f64 = 6.0 * HOUR_MS;

/// Reads one feed through the shared cache (6 hours; a feed that isn't there is remembered for a day). The request
/// is checked for private addresses and pinned (an address someone pasted). An error reading it is passed on.
pub async fn read_feed(db: &Db, http: &dyn Http, url: &str, timeout_ms: u64) -> Result<Option<Feed>, String> {
    let key = format!("feed:v1:{url}");
    let value = match cache_get(db, &key).await {
        Some(v) => v,
        None => {
            let o = SafeOpts { timeout_ms, max_bytes: 2_000_000, accept: Some("application/rss+xml,application/atom+xml,application/xml;q=0.9,text/xml;q=0.8,*/*;q=0.1".into()), ..Default::default() };
            let res = safe_fetch(http, url, &o).await?;
            let v = if res.status >= 400 { None } else { parse_feed(&res.body, &res.url) }.map(|f| f.to_json()).unwrap_or(json!({ "missing": true }));
            let ttl = if v.get("missing").is_some() { 24.0 * HOUR_MS } else { FEED_TTL_MS };
            cache_set(db, &key, &v, ttl).await;
            v
        }
    };
    Ok(if value.get("missing").is_some() { None } else { Some(Feed::from_json(&value)) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_rss_atom_and_rdf() {
        let rss = r#"<?xml version="1.0"?><rss version="2.0"><channel><title>Acme &amp; Co <![CDATA[News]]></title>
          <item><title>Old</title><link>https://acme.test/old</link><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
          <item><title>New &#8211; one</title><guid>https://acme.test/new</guid><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item>
          <item><title>No link</title><guid isPermaLink="false">x</guid></item></channel></rss>"#;
        let f = parse_feed(rss, "https://acme.test/feed").unwrap();
        assert_eq!(f.title.as_deref(), Some("Acme & Co News"));
        assert_eq!(f.posts.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["New \u{2013} one", "Old"]);
        assert_eq!(f.posts[0].published.as_deref(), Some("2026-12-01T10:00:00.000Z"));
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>Alerts</title><entry><title type="html">A &lt;b&gt;Acme&lt;/b&gt; raise</title>
          <link rel="self" href="/self"/><link href="https://www.google.com/url?q=x"/><published>2026-12-01T09:00:00Z</published></entry></feed>"#;
        let f = parse_feed(atom, "https://www.google.com/alerts/feeds/1/2").unwrap();
        assert_eq!(f.posts[0].title, "A <b>Acme</b> raise");
        assert_eq!(f.posts[0].link, "https://www.google.com/url?q=x");
        assert!(parse_feed("<html></html>", "https://x.test").is_none());
    }
}
