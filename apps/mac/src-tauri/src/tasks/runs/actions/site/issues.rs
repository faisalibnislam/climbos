//! packages/runs/src/site/issues.ts: the fix brief for growth plan items no other recipe covers
//! (fix-what-the-site-check-found). For each problem the website check found, the exact change on each page, with a
//! ready snippet where climbOS can write one. Keep the wording identical to the TypeScript.

use serde_json::{json, Value};

use super::links::{escape_html, short_url, status_text};
use crate::tasks::runs::schemas::{arr, len16, n, opt, plural, s, strings};

/// Pages listed per problem, at most.
pub const ISSUE_PAGES_MAX: usize = 10;
/// Changes in one brief, at most.
pub const ISSUE_ITEMS_MAX: usize = 30;

/// pageName(): the page's title before " | " or " - ", else its address in words, else "Home".
pub fn page_name(page: Option<&Value>, url: &str) -> String {
    let title = page.and_then(|p| opt(p, "title")).unwrap_or("").trim().to_string();
    if !title.is_empty() {
        for sep in [" | ", " - "] {
            if let Some(i) = title.find(sep) {
                if i > 0 {
                    return title[..i].trim().to_string();
                }
            }
        }
        return title;
    }
    let path = url::Url::parse(url).map(|u| u.path().to_string()).unwrap_or_else(|_| url.to_string());
    let last = path.split('/').filter(|x| !x.is_empty()).next_back().unwrap_or("").to_string();
    // Drop a file extension (".html"), then dashes and underscores become spaces.
    let stem = match last.rfind('.') {
        Some(i) if i + 1 < last.len() && last[i + 1..].chars().all(|c| c.is_ascii_alphanumeric()) => last[..i].to_string(),
        _ => last,
    };
    let mut words = String::new();
    let mut gap = false;
    for c in stem.chars() {
        if c == '-' || c == '_' {
            gap = true;
        } else {
            if gap {
                words.push(' ');
                gap = false;
            }
            words.push(c);
        }
    }
    if gap {
        words.push(' ');
    }
    let words = words.trim();
    let mut cs = words.chars();
    match cs.next() {
        Some(f) => f.to_uppercase().collect::<String>() + cs.as_str(),
        None => "Home".into(),
    }
}

fn item(what: String, why: String, snippet: Option<String>) -> Value {
    let mut v = json!({ "what": what, "why": why });
    if let Some(sn) = snippet {
        v["language"] = json!("html");
        v["snippet"] = json!(sn);
    }
    v
}

/// The change for one problem on one page (without "where").
fn change(code: &str, title: &str, url: &str, page: Option<&Value>, audit: &Value) -> Value {
    let site = s(audit, "url");
    let name = page_name(page, url);
    match code {
        "noindex" => item("Remove the noindex tag so search engines can list this page".into(), "It tells search engines to leave the page out of their results.".into(), Some("<meta name=\"robots\" content=\"index, follow\">".into())),
        "canonical-conflict" => item("Point the page's canonical link to its own address".into(), "Its canonical link names another page, so search engines may show that one instead.".into(), Some(format!("<link rel=\"canonical\" href=\"{}\">", escape_html(url)))),
        "missing-h1" => item(format!("Add one main heading: “{name}”"), "Each page needs one main heading that says what it is about.".into(), Some(format!("<h1>{}</h1>", escape_html(&name)))),
        "multiple-h1" => {
            let h1 = page.map(|p| strings(p.get("h1"))).unwrap_or_default();
            let why = if h1.len() > 1 { format!("It has {} main headings, which blurs what the page is about.", h1.len()) } else { "It has more than one main heading, which blurs what the page is about.".into() };
            let snippet = (h1.len() > 1).then(|| {
                let mut lines = vec![format!("<h1>{}</h1>", escape_html(&h1[0]))];
                lines.extend(h1[1..].iter().map(|h| format!("<h2>{}</h2>", escape_html(h))));
                lines.join("\n")
            });
            item("Keep one main heading and make the others subheadings".into(), why, snippet)
        }
        "heading-order-skip" => item("Use headings in order: H1, then H2, then H3".into(), "It skips a heading level, which makes the page harder to follow for search engines and screen readers.".into(), None),
        "images-missing-alt" => item("Describe each image in a few words (alt text)".into(), "Images without a description are invisible to search engines and screen readers.".into(), Some("<img src=\"photo.jpg\" alt=\"Describe what the photo shows\">".into())),
        "orphan-page" => item(format!("Link to “{name}” from a related page or your menu"), "No other page links to it, so visitors and search engines rarely find it.".into(), Some(format!("<a href=\"{}\">{}</a>", escape_html(&short_url(url, Some(site))), escape_html(&name)))),
        "no-outgoing-links" => {
            let contact = arr(audit, "pages").iter().find(|p| n(p, "status") == 200.0 && short_url(s(p, "url"), Some(site)).to_lowercase().contains("contact") && s(p, "url") != url);
            item(
                if contact.is_some() { "Add links from this page to related pages, like your contact page".into() } else { "Add links from this page to related pages".into() },
                "It links nowhere, so visitors reach a dead end.".into(),
                contact.map(|c| format!("<a href=\"{}\">Contact us</a>", escape_html(&short_url(s(c, "url"), Some(site))))),
            )
        }
        "redirect-chain" => {
            let fin = page.and_then(|p| opt(p, "finalUrl")).filter(|f| !f.is_empty() && *f != url);
            match fin {
                Some(f) => item(
                    format!("Point links to {} directly", short_url(f, Some(site))),
                    format!("{} redirects more than once before it loads, which slows visitors and search engines.", short_url(url, Some(site))),
                    Some(format!("<a href=\"{}\">{}</a>", escape_html(&short_url(f, Some(site))), escape_html(&name))),
                ),
                None => item("Point links straight to the page's final address".into(), "It redirects more than once before it loads, which slows visitors and search engines.".into(), None),
            }
        }
        "thin-content" => item(
            "Add more useful text: what you offer, who it is for, prices and how to get in touch".into(),
            match page {
                Some(p) => format!("It has {}, too few for search engines to know what it offers.", plural(n(p, "wordCount"), "word", "words")),
                None => "It has too little text for search engines to know what it offers.".into(),
            },
            None,
        ),
        "duplicate-content" => item("Rewrite this page's text so it is its own, or point its canonical link to the main version".into(), "Its text matches another page, so search engines pick one and may hide the other.".into(), None),
        "missing-title" => item(format!("Give the page a title of about 50 to 60 characters, starting with “{name}”"), "It has no title, which is what people read in search results before they click.".into(), Some(format!("<title>{}</title>", escape_html(&name)))),
        "title-too-long" | "title-too-short" | "duplicate-title" => {
            let t = page.and_then(|p| opt(p, "title")).filter(|t| !t.is_empty());
            item(
                "Write a title of about 50 to 60 characters that says what this page offers".into(),
                match t {
                    Some(t) => format!("Its title is “{t}” ({}).", plural(len16(t) as f64, "character", "characters")),
                    None => "Its title is missing or the wrong length.".into(),
                },
                None,
            )
        }
        "missing-meta-description" | "meta-description-too-long" | "meta-description-too-short" | "duplicate-meta-description" => {
            let d = page.and_then(|p| opt(p, "metaDescription")).filter(|d| !d.is_empty());
            item(
                "Write a description of about 120 to 155 characters that tells searchers why to click".into(),
                match d {
                    Some(d) => format!("Its description is {} long.", plural(len16(d) as f64, "character", "characters")),
                    None => "It has no description, so search engines pick some text for it.".into(),
                },
                None,
            )
        }
        "slow-response" => item(
            "Ask your web host to speed up how fast this page starts loading".into(),
            match page {
                Some(p) => format!("It took {} ms to start answering.", crate::tasks::social::text::num_str(n(p, "responseMs"))),
                None => "It is slow to start answering.".into(),
            },
            None,
        ),
        "broken-page" | "server-error" => item(
            "Fix this page or redirect it to a page that works".into(),
            match page {
                Some(p) => format!("It {}.", status_text(n(p, "status"))),
                None => "It doesn't load.".into(),
            },
            None,
        ),
        "redirect-loop" => item("Fix the redirect so this page loads".into(), "It redirects in a loop and never loads.".into(), None),
        _ => item(format!("Fix: {title}"), "The website check found this on this page.".into(), None),
    }
}

/// issueItems(): every change for the given problems, page by page (pages in the order they first appear), and the
/// codes still open and those the audit no longer finds. `pages` (when not empty) keeps only those pages.
pub fn issue_items(audit: &Value, codes: &[String], pages: &[String]) -> (Vec<(String, Value)>, Vec<String>, Vec<String>) {
    let keep = |u: &str| pages.is_empty() || pages.iter().any(|p| p == u);
    let site = s(audit, "url");
    let mut items: Vec<(String, Value)> = vec![];
    let (mut open, mut fixed) = (vec![], vec![]);
    for code in codes {
        let issue = arr(audit, "issues").iter().find(|i| s(i, "code") == code);
        let at: Vec<String> = issue.map(|i| strings(i.get("pages"))).unwrap_or_default().into_iter().filter(|u| keep(u)).collect();
        let Some(issue) = issue.filter(|_| !at.is_empty()) else {
            fixed.push(code.clone());
            continue;
        };
        open.push(code.clone());
        let links = arr(issue, "links");
        if code == "broken-internal-link" && !links.is_empty() {
            for l in links.iter().filter(|l| keep(s(l, "from"))).take(ISSUE_PAGES_MAX) {
                let text = opt(l, "text").map(String::from).unwrap_or_else(|| short_url(s(l, "to"), Some(site)));
                let from = s(l, "from");
                items.push((
                    from.to_string(),
                    json!({
                        "what": format!("Point the link “{text}” to a page that works, or remove it"),
                        "where": short_url(from, Some(site)),
                        "why": format!("It goes to {}, which {}.", short_url(s(l, "to"), Some(site)), status_text(n(l, "status"))),
                    }),
                ));
            }
            continue;
        }
        for url in at.iter().take(ISSUE_PAGES_MAX) {
            // The last page with that address, as the TypeScript's Map keeps it.
            let page = arr(audit, "pages").iter().rev().find(|p| s(p, "url") == url);
            let mut v = change(code, s(issue, "title"), url, page, audit);
            v["where"] = json!(short_url(url, Some(site)));
            items.push((url.clone(), v));
        }
    }
    let mut order: Vec<String> = vec![];
    for (pg, _) in &items {
        if !order.contains(pg) {
            order.push(pg.clone());
        }
    }
    let grouped = order.iter().flat_map(|pg| items.iter().filter(move |(p2, _)| p2 == pg).cloned()).collect();
    (grouped, open, fixed)
}

/// taskItems(): the brief's items for a plan item without problem codes: its own steps.
pub fn task_items(tasks: &[String], title: &str) -> Vec<(String, Value)> {
    let name = title.trim_end_matches(['.', '!', '?']);
    tasks.iter().map(|t| ("your website".to_string(), json!({ "what": t, "where": "Your website", "why": format!("From your growth plan: {name}.") }))).collect()
}
