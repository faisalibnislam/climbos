//! packages/runs/src/site/speed.ts: a PageSpeed report as a fix brief: plain words, the biggest saving first, the exact
//! files with their sizes, and code to paste.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};

use super::links::{escape_html, short_url};
use crate::tasks::runs::schemas::{arr, n, opt, s};
use crate::tasks::social::text::to_fixed;

fn num_opt(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

/// bytes(): "1.2 MB", "900 KB".
pub fn bytes(x: Option<f64>) -> String {
    match x {
        Some(b) if b > 0.0 => {
            if b >= 1_000_000.0 {
                format!("{} MB", to_fixed(b / 1_000_000.0, 1))
            } else {
                format!("{} KB", (1f64).max(crate::tasks::runs::schemas::js_round(b / 1000.0)) as i64)
            }
        }
        _ => "0 KB".into(),
    }
}

/// seconds(): "7.2 s", or "unknown".
pub fn seconds(ms: Option<f64>) -> String {
    match ms {
        None => "unknown".into(),
        Some(m) => format!("{} s", to_fixed(m / 1000.0, 1)),
    }
}

/// `x || default` for an optional number (0 counts as missing).
fn truthy(x: Option<f64>) -> Option<f64> {
    x.filter(|v| *v != 0.0 && !v.is_nan())
}

fn list(r: &Value, items: &[&Value], show: &dyn Fn(&Value) -> String) -> String {
    items.iter().take(5).map(|i| format!("{} ({})", short_url(s(i, "url"), Some(s(r, "url"))), show(i))).collect::<Vec<_>>().join("; ")
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

fn webp(u: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)\.(jpe?g|png|gif)$").replace(u, ".webp").into_owned()
}

fn item(what: String, where_: String, why: String, lang_snippet: Option<(&str, String)>) -> Value {
    let mut v = json!({ "what": what, "where": where_, "why": why });
    if let Some((l, sn)) = lang_snippet {
        v["language"] = json!(l);
        v["snippet"] = json!(sn);
    }
    v
}

/// speedItems(): one brief item per kind of fix, biggest saving first.
pub fn speed_items(r: &Value) -> Vec<Value> {
    static IMG: OnceLock<Regex> = OnceLock::new();
    static JS: OnceLock<Regex> = OnceLock::new();
    static CSS: OnceLock<Regex> = OnceLock::new();
    let mut out = vec![];
    let page = short_url(s(r, "url"), None);
    let lcp_image: Option<String> = opt(r, "lcpElement").filter(|x| !x.is_empty()).and_then(|e| re(&IMG, r#"(?i)<img[^>]*\ssrc="([^"]+)""#).captures(e).map(|c| c[1].to_string()));
    let ru = s(r, "url");
    for f in arr(r, "findings") {
        let save = if let Some(ms) = truthy(num_opt(f, "savingsMs")) {
            format!(" Saves about {} on phones.", seconds(Some(ms)))
        } else if let Some(b) = truthy(num_opt(f, "savingsBytes")) {
            format!(" Saves about {}.", bytes(Some(b)))
        } else {
            String::new()
        };
        let all: Vec<&Value> = arr(f, "items").iter().collect();
        let files: Vec<&Value> = all.iter().copied().filter(|i| s(i, "url").starts_with("http:") || s(i, "url").starts_with("https:")).collect();
        match s(f, "category") {
            "images" => {
                let first = files.first();
                let lazy = files.iter().skip(1).take(2);
                let mut lines: Vec<String> = vec!["<!-- Export each image at the width it's shown (twice that for sharp phone screens), as WebP or AVIF. -->".into()];
                if let Some(fi) = first {
                    let last = lcp_image.as_deref().map(|l| l.split('/').next_back().unwrap_or_default().to_string()).unwrap_or_else(|| "\u{0}".into());
                    let prio = lcp_image.is_some() && s(fi, "url").ends_with(&last);
                    lines.push(format!("<img src=\"{}\" width=\"1200\" height=\"800\" alt=\"Describe the image\"{}>", escape_html(&webp(&short_url(s(fi, "url"), Some(ru)))), if prio { " fetchpriority=\"high\"" } else { "" }));
                }
                for i in lazy {
                    lines.push(format!("<img src=\"{}\" loading=\"lazy\" decoding=\"async\" width=\"600\" height=\"400\" alt=\"Describe the image\">", escape_html(&webp(&short_url(s(i, "url"), Some(ru))))));
                }
                lines.push("<!-- Set width and height to the image's real size so the page doesn't jump while it loads. -->".into());
                out.push(item(
                    format!("Shrink {} and serve them as WebP or AVIF at the size they're shown", if files.len() == 1 { "this image".to_string() } else { format!("these {} images", files.len()) }),
                    format!("{page}: {}", list(r, &files, &|i| format!("{}{}", bytes(num_opt(i, "totalBytes")), truthy(num_opt(i, "wastedBytes")).map(|w| format!(", could save {}", bytes(Some(w)))).unwrap_or_default()))),
                    format!("Images are the heaviest part of this page, and phones on mobile data wait for them.{save}"),
                    Some(("html", lines.into_iter().filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n"))),
                ));
            }
            "render-blocking" => {
                let js: Vec<&&Value> = files.iter().filter(|i| re(&JS, r"(?i)\.m?js(\?|$)").is_match(s(i, "url"))).collect();
                let css: Vec<&&Value> = files.iter().filter(|i| re(&CSS, r"(?i)\.css(\?|$)").is_match(s(i, "url"))).collect();
                let mut lines: Vec<String> = js.iter().take(3).map(|i| format!("<script src=\"{}\" defer></script>", escape_html(s(i, "url")))).collect();
                lines.extend(css.iter().take(3).map(|i| {
                    let u = escape_html(s(i, "url"));
                    format!("<link rel=\"stylesheet\" href=\"{u}\" media=\"print\" onload=\"this.media='all'\">\n<noscript><link rel=\"stylesheet\" href=\"{u}\"></noscript>")
                }));
                if !css.is_empty() {
                    lines.push("<!-- Keep the CSS for the top of the page inline in a <style> tag, so it still looks right before the rest loads. -->".into());
                }
                out.push(item(
                    format!("Stop {} from holding up the first paint", if files.len() == 1 { "this file".to_string() } else { format!("these {} files", files.len()) }),
                    format!("The <head> of {page}: {}", list(r, &files, &|i| format!("{}{}", bytes(num_opt(i, "totalBytes")), truthy(num_opt(i, "wastedMs")).map(|w| format!(", blocks {}", seconds(Some(w)))).unwrap_or_default()))),
                    format!("The browser shows nothing until these load.{save}"),
                    Some(("html", lines.join("\n"))),
                ));
            }
            "fonts" => {
                let src = if files.is_empty() { &all } else { &files };
                let mut lines: Vec<String> = ["@font-face {", "  /* ...your existing font-family and src lines... */", "  font-display: swap;", "}"].iter().map(|x| x.to_string()).collect();
                lines.extend(files.iter().take(2).map(|i| format!("/* In the <head>: <link rel=\"preload\" href=\"{}\" as=\"font\" type=\"font/woff2\" crossorigin> */", s(i, "url"))));
                lines.push("/* Google Fonts: add &display=swap to the end of the fonts.googleapis.com link. */".into());
                out.push(item(
                    "Show text straight away while web fonts load".into(),
                    format!("{page}: {}", list(r, src, &|i| match truthy(num_opt(i, "wastedMs")) {
                        Some(w) => format!("{} of invisible text", seconds(Some(w))),
                        None => bytes(num_opt(i, "totalBytes")),
                    })),
                    format!("Until the font arrives, text stays invisible.{save}"),
                    Some(("css", lines.join("\n"))),
                ));
            }
            "third-party" => {
                let wh = all.iter().take(5).map(|i| format!("{} ({}{})", s(i, "url"), bytes(num_opt(i, "totalBytes")), truthy(num_opt(i, "wastedMs")).map(|w| format!(", {} of work on the phone", seconds(Some(w)))).unwrap_or_default())).collect::<Vec<_>>().join("; ");
                let snippet = [
                    "<!-- Load a chat or review widget a few seconds after the page, instead of in the <head>: -->",
                    "<script>",
                    "  window.addEventListener(\"load\", function () {",
                    "    setTimeout(function () {",
                    "      var s = document.createElement(\"script\");",
                    "      s.src = \"PASTE THE WIDGET'S SCRIPT ADDRESS HERE\";",
                    "      s.async = true;",
                    "      document.body.appendChild(s);",
                    "    }, 3000);",
                    "  });",
                    "</script>",
                ]
                .join("\n");
                out.push(item(
                    "Load outside widgets and trackers after the page, or remove the ones you don't use".into(),
                    format!("{page}: {wh}"),
                    format!("Each one downloads and runs code on the visitor's phone before the page settles.{save}"),
                    Some(("html", snippet)),
                ));
            }
            c @ ("javascript" | "css") => {
                let kind = if c == "javascript" { "JavaScript" } else { "CSS" };
                let snippet = (c == "javascript").then(|| ("html", files.iter().take(3).map(|i| format!("<!-- Only on pages that need it, and deferred: -->\n<script src=\"{}\" defer></script>", escape_html(s(i, "url")))).collect::<Vec<_>>().join("\n")));
                out.push(item(
                    format!("Remove {kind} this page doesn't use"),
                    format!("{page}: {}", list(r, &files, &|i| format!("{}{}", bytes(num_opt(i, "totalBytes")), truthy(num_opt(i, "wastedBytes")).map(|w| format!(", {} unused", bytes(Some(w)))).unwrap_or_default()))),
                    format!("Phones download and read all of it, even the parts the page never uses.{save}"),
                    snippet,
                ));
            }
            "server" => {
                let ms = num_opt(r, "serverMs").or_else(|| num_opt(f, "savingsMs"));
                out.push(item(
                    format!("Make the server answer faster (it takes {} to start sending the page)", seconds(ms)),
                    format!("{page} (your hosting or website platform)"),
                    "Nothing else can start until the first byte arrives. Google's target is under 0.8 s.".into(),
                    Some(("text", "Turn on page caching in your website platform (for WordPress: a caching plugin), or put the site behind a CDN such as Cloudflare.\nFor pages that rarely change, send this header:\nCache-Control: public, max-age=300, stale-while-revalidate=86400".into())),
                ));
            }
            "caching" => out.push(item(
                "Let browsers keep your images, styles and scripts between visits".into(),
                format!("{page}: {}", list(r, &files, &|i| bytes(num_opt(i, "totalBytes")))),
                format!("Returning visitors download them again every time.{save}"),
                Some(("text", "For files whose name changes when they change (images, .css, .js), send:\nCache-Control: public, max-age=31536000, immutable".into())),
            )),
            "compression" => out.push(item(
                "Turn on compression for text files".into(),
                format!("{page}: {}", list(r, &files, &|i| format!("{}{}", bytes(num_opt(i, "totalBytes")), truthy(num_opt(i, "wastedBytes")).map(|w| format!(", {} smaller compressed", bytes(Some(w)))).unwrap_or_default()))),
                format!("HTML, CSS and JavaScript shrink to about a quarter when compressed.{save}"),
                Some(("nginx", "gzip on;\ngzip_types text/css application/javascript application/json image/svg+xml;\n# Or turn on Brotli or gzip in your host's or CDN's settings.".into())),
            )),
            "layout-shift" => {
                let shown = all.iter().take(3).map(|i| short_url(s(i, "url"), Some(ru))).collect::<Vec<_>>().join("; ");
                out.push(item(
                    "Stop the page jumping while it loads".into(),
                    format!("{page}: {}", if shown.is_empty() { "images and embeds near the top".to_string() } else { shown }),
                    "Content that moves makes people tap the wrong thing, and Google counts it against the page.".into(),
                    Some(("html", "<img src=\"photo.webp\" width=\"800\" height=\"600\" alt=\"...\">\n<!-- Reserve space for banners and embeds: -->\n<div style=\"min-height: 250px\">...</div>".into())),
                ));
            }
            _ => {}
        }
    }
    out.truncate(10);
    out
}

/// speedBrief(): the fix brief for the slowest page, with last time's numbers when there are any.
pub fn speed_brief(r: &Value, previous: Option<&Value>) -> Value {
    let page = short_url(s(r, "url"), None);
    let perf = |v: &Value, none: &str| v.get("performance").and_then(Value::as_f64).map(crate::tasks::social::text::num_str).unwrap_or_else(|| none.to_string());
    let then = previous.filter(|p| !p.is_null()).map(|p| format!(" Last time: {} of 100, {}.", perf(p, "no"), seconds(num_opt(p, "lcpMs")))).unwrap_or_default();
    json!({
        "title": format!("Speed up {page} on phones"),
        "summary": format!("On phones, {page} scores {} of 100 and its main content appears after {} (Google's target is 2.5 s).{then} The changes below are in order of how much time they save.", perf(r, "no score"), seconds(num_opt(r, "lcpMs"))),
        "items": speed_items(r),
    })
}

#[allow(dead_code)]
fn _unused(v: &Value) -> f64 {
    n(v, "x")
}
