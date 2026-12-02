//! The bundle pages' Content Security Policy, worked out in Rust (static-ui.ts `contentSecurityPolicy` with
//! `scheme: true`): the bundle's own scripts and its inline before-paint script by hash, the shell's IPC, and the
//! error-tracking host. The DSN is baked in at build time (CLIMBOS_SENTRY_DSN, as scripts/error-tracking-config.mjs
//! gives the engine); index.html is read when the bundle is served, so a rebuilt bundle gets its new hashes.

use base64::Engine as _;
use sha2::{Digest, Sha256};

/// The error-tracking DSN this build reports to ("" without one).
pub fn dsn() -> &'static str {
    option_env!("CLIMBOS_SENTRY_DSN").unwrap_or("")
}

/// The origin error reports go to, from a DSN (https://key@host/project); None unless it is https.
pub fn report_origin(dsn: &str) -> Option<String> {
    let u = url::Url::parse(dsn.trim()).ok()?;
    if u.scheme() != "https" {
        return None;
    }
    Some(u.origin().ascii_serialization())
}

/// `'sha256-…'` sources for the page's inline scripts (those without `src`), as CSP wants them.
pub fn inline_script_hashes(html: &str) -> Vec<String> {
    let re = regex::Regex::new(r"(?is)<script([^>]*)>(.*?)</script>").expect("pattern");
    let src = regex::Regex::new(r"(?i)\bsrc=").expect("pattern");
    re.captures_iter(html)
        .filter(|c| !src.is_match(&c[1]))
        .filter(|c| !c[2].trim().is_empty())
        .map(|c| format!("'sha256-{}'", base64::engine::general_purpose::STANDARD.encode(Sha256::digest(c[2].as_bytes()))))
        .collect()
}

/// The policy for a page of the bundle on climbos://.
pub fn content_security_policy(html: &str, dsn: &str) -> String {
    let report = report_origin(dsn);
    let me = "'self' climbos:";
    let ipc = " ipc: http://ipc.localhost";
    [
        format!("default-src {me}"),
        format!("script-src {me} 'wasm-unsafe-eval' {}", inline_script_hashes(html).join(" ")).trim().to_string(),
        // Tailwind and component libraries set style attributes.
        format!("style-src {me} 'unsafe-inline'"),
        // Company logos and favicons come from the companies' own sites.
        format!("img-src {me} data: blob: https:"),
        format!("font-src {me} data:"),
        format!("connect-src {me}{ipc}{}", report.map(|r| format!(" {r}")).unwrap_or_default()),
        format!("worker-src {me} blob:"),
        format!("frame-src {me}"),
        "object-src 'none'".into(),
        format!("base-uri {me}"),
        format!("form-action {me}"),
        "frame-ancestors 'none'".into(),
    ]
    .join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_static_ui() {
        let html = r#"<html><script>document.documentElement.dataset.t="d"</script><script type="module" src="/assets/a.js"></script><script> </script></html>"#;
        let hashes = inline_script_hashes(html);
        assert_eq!(hashes.len(), 1);
        // sha256 of the before-paint script's text, base64 (what node:crypto gives).
        let want = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(br#"document.documentElement.dataset.t="d""#));
        assert_eq!(hashes[0], format!("'sha256-{want}'"));
        let csp = content_security_policy(html, "https://abc@o1.ingest.sentry.io/42");
        assert!(csp.starts_with("default-src 'self' climbos:; script-src 'self' climbos: 'wasm-unsafe-eval' 'sha256-"));
        assert!(csp.contains("connect-src 'self' climbos: ipc: http://ipc.localhost https://o1.ingest.sentry.io; worker-src"));
        assert!(csp.ends_with("form-action 'self' climbos:; frame-ancestors 'none'"));
        let plain = content_security_policy("<html></html>", "");
        assert!(plain.contains("script-src 'self' climbos: 'wasm-unsafe-eval'; style-src"));
        assert!(plain.contains("connect-src 'self' climbos: ipc: http://ipc.localhost; worker-src"));
        assert_eq!(report_origin("http://x@host/1"), None);
    }
}
