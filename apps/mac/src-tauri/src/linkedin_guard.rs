//! climbOS never loads or reads LinkedIn pages (owner, 2026-12-07, docs/gaps-2026-12.md G17). A pasted LinkedIn link
//! is matched against the Directory and against web search results (the search provider's API, never linkedin.com);
//! company websites may be read. Every way the app reaches the web asks [`refuses`] first: the tasks' HTTP client
//! (tasks/http.rs, which the company-name reader, enrichment and every job use), the pinned fetch (net.rs), the hidden
//! page reader (page_reader.rs) and the import download checks. The tests below also scan the source so a new code
//! path that builds a LinkedIn request fails the build's tests.

/// What a refused request says.
pub const REFUSED: &str = "climbOS never loads LinkedIn pages: LinkedIn links are matched against the Directory and web search results only.";

/// Hosts that serve LinkedIn pages or its link shortener and media.
const HOSTS: [&str; 4] = ["linkedin.com", "lnkd.in", "licdn.com", "linkedin.cn"];

/// True when `host` is LinkedIn's (any subdomain, any case, a trailing dot ignored).
pub fn is_linkedin_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    HOSTS.iter().any(|d| h == *d || h.ends_with(&format!(".{d}")))
}

/// True when a request to `url` must not be made: its host is LinkedIn's. Text that doesn't parse as a URL is judged
/// by what looks like its host, so "linkedin.com/in/x" without a scheme is refused too.
pub fn refuses(url: &str) -> bool {
    let t = url.trim();
    if let Ok(u) = url::Url::parse(t) {
        if let Some(h) = u.host_str() {
            return is_linkedin_host(h);
        }
    }
    let rest = t.split_once("://").map(|(_, r)| r).unwrap_or(t);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit_once('@').map(|(_, h)| h).unwrap_or(host);
    let host = host.split(':').next().unwrap_or("");
    is_linkedin_host(host)
}

/// Redirects followed up to `max` hops, never to LinkedIn: a company site or short link that forwards to LinkedIn
/// stops there with [`REFUSED`] (reqwest's default would follow it).
pub fn redirect_policy(max: usize) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if refuses(attempt.url().as_str()) {
            attempt.error(REFUSED)
        } else if attempt.previous().len() >= max {
            attempt.error("too many redirects")
        } else {
            attempt.follow()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linkedin_hosts_are_refused_and_others_are_not() {
        for u in [
            "https://www.linkedin.com/in/jane-doe",
            "http://uk.linkedin.com/company/acme",
            "https://LINKEDIN.COM./in/x",
            "linkedin.com/in/jane",
            "https://lnkd.in/abc",
            "https://media.licdn.com/dms/image/x.jpg",
            "https://user:pw@www.linkedin.com:443/feed",
        ] {
            assert!(refuses(u), "{u}");
        }
        for u in ["https://acme.com", "https://notlinkedin.com/in/x", "https://linkedin.com.evil.example/x", "https://google.serper.dev/search", "https://acme.com/?ref=linkedin.com"] {
            assert!(!refuses(u), "{u}");
        }
    }

    #[cfg(feature = "app")]
    #[test]
    fn the_page_reader_never_opens_linkedin() {
        let u = url::Url::parse("https://www.linkedin.com/in/jane-doe").unwrap();
        assert!(!crate::page_reader::allowed_url(&u));
        assert!(crate::page_reader::allowed_url(&url::Url::parse("https://acme.com/team").unwrap()));
    }

    #[test]
    fn the_tasks_http_client_refuses_linkedin_without_sending() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let http = crate::tasks::http::app_client();
        let r = rt.block_on(http.send(crate::tasks::http::HttpRequest { method: "GET".into(), url: "https://www.linkedin.com/in/jane-doe".into(), timeout_ms: 1, ..Default::default() }));
        let e = r.expect_err("refused");
        assert_eq!(e.kind, crate::tasks::http::HttpErrorKind::Blocked);
        assert_eq!(e.message, REFUSED);
        // The pinned path too (the address is never contacted).
        let pr = crate::net::PinnedRequest::new("https://www.linkedin.com/in/x".into(), "93.184.216.34".into(), "GET".into(), vec![], 1000, 1000, true);
        let e = rt.block_on(crate::net::fetch_pinned(pr, vec![])).unwrap_err();
        assert!(e.contains("EBLOCKED"), "{e}");
    }

    #[test]
    fn a_redirect_to_linkedin_is_not_followed() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = l.local_addr().unwrap().port();
            tokio::spawn(async move {
                if let Ok((mut s, _)) = l.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = s.read(&mut buf).await;
                    let _ = s.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://www.linkedin.com/in/jane-doe\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                }
            });
            let http = crate::tasks::http::app_client();
            let r = http.send(crate::tasks::http::HttpRequest { method: "GET".into(), url: format!("http://127.0.0.1:{port}/team"), timeout_ms: 5000, ..Default::default() }).await;
            let e = r.expect_err("the redirect is refused");
            assert_eq!(e.kind, crate::tasks::http::HttpErrorKind::Blocked);
            assert_eq!(e.message, REFUSED);
        });
    }

    /// Source guard: no code outside this file builds a request to LinkedIn. A line that names a LinkedIn host and
    /// also makes a request (reqwest, the tasks' HttpRequest, the page reader, fetch) fails here. LinkedIn URLs may
    /// still appear as data: stored profile links, search queries sent to the search provider, test fixtures.
    #[test]
    fn no_code_path_fetches_linkedin_pages() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut dirs = vec![root.join("src"), root.join("../../web/src"), root.join("../src"), root.join("../../../packages")];
        let request_words = ["reqwest::", ".get(\"http", ".post(\"http", "HttpRequest {", "safe_fetch(", "fetch_home(", "fetch(", "navigate(", "WebviewUrl::External", "fetch_pinned("];
        let mut bad = vec![];
        while let Some(d) = dirs.pop() {
            let Ok(rd) = std::fs::read_dir(&d) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if p.is_dir() {
                    if !matches!(name, "node_modules" | "target" | ".next" | "dist" | "out") {
                        dirs.push(p);
                    }
                    continue;
                }
                let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("");
                if !matches!(ext, "rs" | "ts" | "tsx") || name == "linkedin_guard.rs" || name.contains(".test.") || name.ends_with("tests.rs") {
                    continue;
                }
                let Ok(text) = std::fs::read_to_string(&p) else { continue };
                for (n, line) in text.lines().enumerate() {
                    let l = line.to_ascii_lowercase();
                    if !HOSTS.iter().any(|h| l.contains(h)) || l.trim_start().starts_with("//") || l.trim_start().starts_with('*') {
                        continue;
                    }
                    if request_words.iter().any(|w| line.contains(w)) {
                        bad.push(format!("{}:{}: {}", p.display(), n + 1, line.trim()));
                    }
                }
            }
        }
        assert!(bad.is_empty(), "these lines look like they load LinkedIn pages:\n{}", bad.join("\n"));
    }
}
