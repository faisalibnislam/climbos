//! @climbos/social's post rules, text measuring and validation (packages/social/src/{rules,text,validate}.ts), with
//! JavaScript's UTF-16 indexes, its `\s`, and `Intl.Segmenter` grapheme clusters (unicode-segmentation).

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Value};
use unicode_segmentation::UnicodeSegmentation;

// ---------------------------------------------------------------- rules.ts

pub const NETWORKS: [&str; 6] = ["linkedin", "x", "facebook", "instagram", "threads", "bluesky"];

pub fn is_network(v: &str) -> bool {
    NETWORKS.contains(&v)
}

#[derive(Clone, Copy, PartialEq)]
pub enum Counting {
    Chars,
    Graphemes,
    XWeighted,
}

#[derive(Clone, Copy, Default)]
pub struct MediaLimits {
    pub formats: &'static [&'static str],
    pub min_bytes: Option<f64>,
    pub max_bytes: Option<f64>,
    pub min_seconds: Option<f64>,
    pub max_seconds: Option<f64>,
    pub min_aspect: Option<f64>,
    pub max_aspect: Option<f64>,
    pub max_gif_bytes: Option<f64>,
}

pub struct Rules {
    pub label: &'static str,
    pub max_length: usize,
    pub counting: Counting,
    pub max_images: usize,
    pub max_videos: usize,
    pub no_mixed_media: bool,
    pub requires_media: bool,
    pub max_hashtags: Option<usize>,
    pub recommended_hashtags: usize,
    pub max_mentions: Option<usize>,
    pub max_links: Option<usize>,
    pub links_clickable: bool,
    pub link_note: &'static str,
    pub max_items: Option<usize>,
    pub max_alt_text: Option<usize>,
    pub video_alt_text: bool,
    pub image: MediaLimits,
    pub video: MediaLimits,
}

const MB: f64 = 1_000_000.0;
const JPEG: &str = "image/jpeg";
const PNG: &str = "image/png";
const GIF: &str = "image/gif";
const WEBP: &str = "image/webp";
const MP4: &str = "video/mp4";
const MOV: &str = "video/quicktime";

pub fn rules(network: &str) -> &'static Rules {
    static LINKEDIN: Rules = Rules {
        label: "LinkedIn",
        max_length: 3000,
        counting: Counting::Chars,
        max_images: 20,
        max_videos: 1,
        no_mixed_media: true,
        requires_media: false,
        max_hashtags: None,
        recommended_hashtags: 3,
        max_mentions: None,
        max_links: None,
        links_clickable: true,
        link_note: "The first link gets a preview card. Posts with links outside LinkedIn often reach fewer people.",
        max_items: None,
        max_alt_text: Some(4086),
        video_alt_text: false,
        image: MediaLimits { formats: &[JPEG, PNG, GIF], min_bytes: None, max_bytes: None, min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: None, max_gif_bytes: None },
        video: MediaLimits { formats: &[MP4], min_bytes: Some(75_000.0), max_bytes: Some(500.0 * MB), min_seconds: Some(3.0), max_seconds: Some(30.0 * 60.0), min_aspect: None, max_aspect: None, max_gif_bytes: None },
    };
    static X: Rules = Rules {
        label: "X",
        max_length: 280,
        counting: Counting::XWeighted,
        max_images: 4,
        max_videos: 1,
        no_mixed_media: true,
        requires_media: false,
        max_hashtags: None,
        recommended_hashtags: 2,
        max_mentions: None,
        max_links: None,
        links_clickable: true,
        link_note: "Every link counts as 23 characters, however long it is.",
        max_items: None,
        max_alt_text: Some(1000),
        video_alt_text: false,
        image: MediaLimits { formats: &[JPEG, PNG, GIF, WEBP], min_bytes: None, max_bytes: Some(5.0 * MB), min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: None, max_gif_bytes: Some(15.0 * MB) },
        video: MediaLimits { formats: &[MP4, MOV], min_bytes: None, max_bytes: Some(8_000.0 * MB), min_seconds: Some(0.5), max_seconds: Some(20.0 * 60.0), min_aspect: Some(1.0 / 3.0), max_aspect: Some(3.0), max_gif_bytes: None },
    };
    static FACEBOOK: Rules = Rules {
        label: "Facebook Page",
        max_length: 63206,
        counting: Counting::Chars,
        max_images: 10,
        max_videos: 1,
        no_mixed_media: true,
        requires_media: false,
        max_hashtags: None,
        recommended_hashtags: 3,
        max_mentions: None,
        max_links: None,
        links_clickable: true,
        link_note: "The first link gets a preview card unless the post has photos.",
        max_items: None,
        max_alt_text: None,
        video_alt_text: false,
        image: MediaLimits { formats: &[JPEG, "image/bmp", PNG, GIF, "image/tiff"], min_bytes: None, max_bytes: Some(10.0 * MB), min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: None, max_gif_bytes: None },
        video: MediaLimits { formats: &[MP4, MOV], min_bytes: None, max_bytes: None, min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: None, max_gif_bytes: None },
    };
    static INSTAGRAM: Rules = Rules {
        label: "Instagram",
        max_length: 2200,
        counting: Counting::Chars,
        max_images: 20,
        max_videos: 20,
        no_mixed_media: false,
        requires_media: true,
        max_hashtags: Some(30),
        recommended_hashtags: 5,
        max_mentions: Some(20),
        max_links: None,
        links_clickable: false,
        link_note: "Links in captions can't be clicked. Point people to the link in your bio instead.",
        max_items: Some(20),
        max_alt_text: Some(1000),
        video_alt_text: false,
        image: MediaLimits { formats: &[JPEG], min_bytes: None, max_bytes: Some(8.0 * MB), min_seconds: None, max_seconds: None, min_aspect: Some(4.0 / 5.0), max_aspect: Some(1.91), max_gif_bytes: None },
        video: MediaLimits { formats: &[MP4, MOV], min_bytes: None, max_bytes: Some(300.0 * MB), min_seconds: Some(3.0), max_seconds: Some(15.0 * 60.0), min_aspect: Some(0.01), max_aspect: Some(10.0), max_gif_bytes: None },
    };
    static THREADS: Rules = Rules {
        label: "Threads",
        max_length: 500,
        counting: Counting::Chars,
        max_images: 20,
        max_videos: 20,
        no_mixed_media: false,
        requires_media: false,
        max_hashtags: Some(1),
        recommended_hashtags: 1,
        max_mentions: None,
        max_links: Some(5),
        links_clickable: true,
        link_note: "Only one topic tag per post; the first link gets a preview card.",
        max_items: Some(20),
        max_alt_text: Some(1000),
        video_alt_text: true,
        image: MediaLimits { formats: &[JPEG, PNG], min_bytes: None, max_bytes: Some(8.0 * MB), min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: Some(10.0), max_gif_bytes: None },
        video: MediaLimits { formats: &[MP4, MOV], min_bytes: None, max_bytes: Some(1_000.0 * MB), min_seconds: None, max_seconds: Some(5.0 * 60.0), min_aspect: Some(0.01), max_aspect: Some(10.0), max_gif_bytes: None },
    };
    static BLUESKY: Rules = Rules {
        label: "Bluesky",
        max_length: 300,
        counting: Counting::Graphemes,
        max_images: 4,
        max_videos: 1,
        no_mixed_media: true,
        requires_media: false,
        max_hashtags: None,
        recommended_hashtags: 3,
        max_mentions: None,
        max_links: None,
        links_clickable: true,
        link_note: "Links are made clickable by climbOS; the full link counts towards the 300 characters.",
        max_items: None,
        max_alt_text: Some(2000),
        video_alt_text: true,
        image: MediaLimits { formats: &[JPEG, PNG, GIF, WEBP], min_bytes: None, max_bytes: Some(2.0 * MB), min_seconds: None, max_seconds: None, min_aspect: None, max_aspect: None, max_gif_bytes: None },
        video: MediaLimits { formats: &[MP4], min_bytes: None, max_bytes: Some(300.0 * MB), min_seconds: None, max_seconds: Some(10.0 * 60.0), min_aspect: None, max_aspect: None, max_gif_bytes: None },
    };
    match network {
        "linkedin" => &LINKEDIN,
        "x" => &X,
        "facebook" => &FACEBOOK,
        "instagram" => &INSTAGRAM,
        "threads" => &THREADS,
        _ => &BLUESKY,
    }
}

// ---------------------------------------------------------------- JavaScript string helpers

/// JavaScript's `\s` (with or without the u flag).
pub fn is_js_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\x0B' | '\x0C' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

const JS_WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// `s.length`.
pub fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The byte index of UTF-16 index `i` (a character boundary; past the end gives the length).
pub fn byte_at(s: &str, i: usize) -> usize {
    let mut n = 0;
    for (b, c) in s.char_indices() {
        if n >= i {
            return b;
        }
        n += c.len_utf16();
    }
    s.len()
}

/// `s.slice(start, end)` at character boundaries.
pub fn slice16(s: &str, start: usize, end: usize) -> &str {
    let (a, b) = (byte_at(s, start), byte_at(s, end));
    if a >= b {
        ""
    } else {
        &s[a..b]
    }
}

fn idx16(s: &str, byte: usize) -> usize {
    len16(&s[..byte])
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).unwrap())
}

/// A JavaScript number as `String(n)` writes it.
pub fn num_str(n: f64) -> String {
    crate::gateway::json::number_to_string(n)
}

/// `n.toLocaleString("en")` for a whole number.
pub fn grouped(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// `x.toFixed(digits)`: the nearest, a tie going up (on the number's exact value, as JavaScript does).
pub fn to_fixed(x: f64, digits: usize) -> String {
    let f = 10f64.powi(digits as i32);
    let scaled = x * f;
    if scaled.is_finite() && (scaled - scaled.floor()) == 0.5 {
        return format!("{:.*}", digits, (scaled.floor() + 1.0) / f);
    }
    format!("{x:.digits$}")
}

// ---------------------------------------------------------------- text.ts

#[derive(Debug, Clone, PartialEq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
    pub value: String,
}

impl Span {
    pub fn to_json(&self) -> Value {
        json!({ "start": self.start, "end": self.end, "value": self.value })
    }
}

const TLDS: &str = "com|org|net|io|co|uk|us|ca|au|nz|ie|de|fr|es|it|nl|app|dev|ai|shop|store|info|biz|me|tv|xyz|online|site|blog|social";

pub fn find_links(text: &str) -> Vec<Span> {
    static LINK: OnceLock<Regex> = OnceLock::new();
    static TRAILING: OnceLock<Regex> = OnceLock::new();
    let link = re(
        &LINK,
        &format!(r#"(?-u:\b)(?:(?i-u:https?://)[^{JS_WS}<>"]+|(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+(?i-u:{TLDS})(?-u:\b)(?:/[^{JS_WS}<>"]*)?)"#),
    );
    let trailing = re(&TRAILING, r#"[.,;:!?)\]}'"]+$"#);
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut out = Vec::new();
    for m in link.find_iter(text) {
        let start = idx16(text, m.start());
        // Skip the domain part of an email address.
        if start > 0 && units[start - 1] == u16::from(b'@') {
            continue;
        }
        let value = trailing.replace(m.as_str(), "").into_owned();
        if !value.contains('.') {
            continue;
        }
        out.push(Span { start, end: start + len16(&value), value });
    }
    out
}

fn inside_link(text: &str, index: usize) -> bool {
    find_links(text).iter().any(|l| index > l.start && index < l.end)
}

pub fn find_hashtags(text: &str) -> Vec<Span> {
    static HASHTAG: OnceLock<Regex> = OnceLock::new();
    let r = re(&HASHTAG, r"(^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)");
    let mut out = Vec::new();
    for c in r.captures_iter(text) {
        let start = idx16(text, c.get(2).unwrap().start()) - 1;
        let value = format!("#{}", &c[2]);
        if inside_link(text, start) {
            continue;
        }
        out.push(Span { start, end: start + len16(&value), value });
    }
    out
}

pub fn find_mentions(text: &str) -> Vec<Span> {
    static MENTION: OnceLock<Regex> = OnceLock::new();
    static TAIL: OnceLock<Regex> = OnceLock::new();
    let r = re(&MENTION, r"(?i)(^|[^\p{L}\p{N}_@.])@([a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?)");
    let tail = re(&TAIL, r"[.-]+$");
    let mut out = Vec::new();
    for c in r.captures_iter(text) {
        let start = idx16(text, c.get(2).unwrap().start()) - 1;
        let value = tail.replace(&format!("@{}", &c[2]), "").into_owned();
        out.push(Span { start, end: start + len16(&value), value });
    }
    out
}

pub fn graphemes(text: &str) -> Vec<&str> {
    text.graphemes(true).collect()
}

fn x_weight(g: &str) -> usize {
    static PICTO: OnceLock<Regex> = OnceLock::new();
    let cp = g.chars().next().map(|c| c as u32).unwrap_or(0);
    if len16(g) > 1 && cp > 0xffff {
        return 2;
    }
    if re(&PICTO, r"\p{Extended_Pictographic}").is_match(g) {
        return 2;
    }
    if cp <= 0x10ff || (0x2000..=0x200d).contains(&cp) || (0x2010..=0x201f).contains(&cp) || (0x2032..=0x2037).contains(&cp) {
        return 1;
    }
    2
}

const X_LINK_LENGTH: usize = 23;

pub fn count_length(text: &str, network: &str) -> usize {
    match rules(network).counting {
        Counting::Chars => len16(text),
        Counting::Graphemes => graphemes(text).len(),
        Counting::XWeighted => {
            let mut total = 0;
            let mut last = 0;
            for link in find_links(text) {
                total += graphemes(slice16(text, last, link.start)).iter().map(|g| x_weight(g)).sum::<usize>();
                total += X_LINK_LENGTH;
                last = link.end;
            }
            total + graphemes(slice16(text, last, usize::MAX)).iter().map(|g| x_weight(g)).sum::<usize>()
        }
    }
}

/// UTF-8 bytes (AT Protocol facets index by bytes).
pub fn utf8_length(text: &str) -> usize {
    text.len()
}

// ---------------------------------------------------------------- validate.ts

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Media {
    pub url: String,
    pub kind: Option<String>,
    pub alt_text: Option<String>,
    pub mime: Option<String>,
    pub bytes: Option<f64>,
    pub duration_seconds: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
}

impl Media {
    pub fn from_json(v: &Value) -> Media {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
        let n = |k: &str| v.get(k).and_then(Value::as_f64);
        Media { url: s("url").unwrap_or_default(), kind: s("kind"), alt_text: s("altText"), mime: s("mime"), bytes: n("bytes"), duration_seconds: n("durationSeconds"), width: n("width"), height: n("height") }
    }
}

pub fn media_kind(m: &Media) -> &'static str {
    match m.kind.as_deref() {
        Some("video") => return "video",
        Some("image") => return "image",
        _ => {}
    }
    if let Some(mime) = &m.mime {
        return if mime.starts_with("video/") { "video" } else { "image" };
    }
    static EXT: OnceLock<Regex> = OnceLock::new();
    if re(&EXT, r"(?i-u:\.(mp4|mov|m4v|webm))(\?|#|$)").is_match(&m.url) {
        "video"
    } else {
        "image"
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Problem {
    pub code: &'static str,
    pub error: bool,
    pub message: String,
}

impl Problem {
    pub fn to_json(&self) -> Value {
        json!({ "code": self.code, "severity": if self.error { "error" } else { "warning" }, "message": self.message })
    }
}

fn format_name(f: &str) -> &str {
    match f {
        "image/jpeg" => "JPEG",
        "image/png" => "PNG",
        "image/gif" => "GIF",
        "image/webp" => "WebP",
        "image/bmp" => "BMP",
        "image/tiff" => "TIFF",
        "video/mp4" => "MP4",
        "video/quicktime" => "MOV",
        f => f,
    }
}

fn format_list(formats: &[&str]) -> String {
    formats.iter().map(|f| format_name(f)).collect::<Vec<_>>().join(", ")
}

/// `${(bytes / 1e6).toLocaleString("en", { maximumFractionDigits: 1 })} MB`.
fn mb(bytes: f64) -> String {
    let v = bytes / 1_000_000.0;
    // Round half away from zero on the shortest decimal form, as Intl does.
    let s = num_str(v.abs());
    let (int, frac) = s.split_once('.').unwrap_or((&s, ""));
    let mut int_n: u128 = int.parse().unwrap_or(0);
    let mut tenth: u32 = frac.chars().next().and_then(|c| c.to_digit(10)).unwrap_or(0);
    if frac.chars().nth(1).and_then(|c| c.to_digit(10)).unwrap_or(0) >= 5 {
        tenth += 1;
        if tenth == 10 {
            tenth = 0;
            int_n += 1;
        }
    }
    let mut out = if v < 0.0 { "-".to_string() } else { String::new() };
    out += &grouped(int_n as usize);
    if tenth > 0 {
        out += &format!(".{tenth}");
    }
    format!("{out} MB")
}

fn duration(s: f64) -> String {
    if s >= 60.0 {
        format!("{} minutes", num_str(to_fixed(s / 60.0, 1).parse::<f64>().unwrap_or(0.0)))
    } else {
        format!("{} seconds", num_str(s))
    }
}

fn ratio(a: Option<f64>) -> String {
    let Some(a) = a else { return "any".into() };
    let known: [(f64, &str); 6] = [(4.0 / 5.0, "4:5"), (1.91, "1.91:1"), (1.0 / 3.0, "1:3"), (3.0, "3:1"), (10.0, "10:1"), (0.01, "1:100")];
    known.iter().find(|(v, _)| (v - a).abs() < 0.001).map(|(_, s)| s.to_string()).unwrap_or_else(|| format!("{}:1", num_str(to_fixed(a, 2).parse::<f64>().unwrap_or(0.0))))
}

fn plural(n: usize, one: &str, many: Option<&str>) -> String {
    let many = many.map(String::from).unwrap_or_else(|| format!("{one}s"));
    format!("{n} {}", if n == 1 { one.to_string() } else { many })
}

fn file_problems(m: &Media, kind: &str, lim: &MediaLimits, label: &str, position: usize) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let which = format!("{} {position}", if kind == "video" { "Video" } else { "Image" });
    let mime = m.mime.as_ref().map(|s| s.to_lowercase());
    if let Some(mm) = &mime {
        if !lim.formats.contains(&mm.as_str()) {
            out.push(("media_format", format!("{which}: {label} takes {} {}.", format_list(lim.formats), if kind == "video" { "videos" } else { "images" })));
        }
    }
    let max = if mime.as_deref() == Some("image/gif") && lim.max_gif_bytes.is_some() { lim.max_gif_bytes } else { lim.max_bytes };
    if let (Some(b), Some(max)) = (m.bytes, max) {
        if b > max {
            out.push(("media_too_large", format!("{which}: {label} takes files up to {}; this is {}.", mb(max), mb(b))));
        }
    }
    if let (Some(b), Some(min)) = (m.bytes, lim.min_bytes) {
        if b < min {
            out.push(("media_too_small", format!("{which}: {label} needs files of at least {}.", mb(min))));
        }
    }
    if kind == "video" {
        if let Some(d) = m.duration_seconds {
            if let Some(max) = lim.max_seconds.filter(|max| d > *max) {
                out.push(("video_too_long", format!("{which}: {label} takes videos up to {}; this is {}.", duration(max), duration(super::super::ads::rules::js_round(d)))));
            }
            if let Some(min) = lim.min_seconds.filter(|min| d < *min) {
                out.push(("video_too_short", format!("{which}: {label} needs videos of at least {}.", duration(min))));
            }
        }
    }
    if let (Some(w), Some(h)) = (m.width.filter(|w| *w != 0.0), m.height.filter(|h| *h != 0.0)) {
        let aspect = w / h;
        if lim.min_aspect.is_some_and(|a| aspect < a - 0.005) || lim.max_aspect.is_some_and(|a| aspect > a + 0.005) {
            out.push((
                "media_aspect",
                format!("{which}: {label} doesn't take this shape ({}×{}). Crop it to between {} and {}.", num_str(w), num_str(h), ratio(lim.min_aspect), ratio(lim.max_aspect)),
            ));
        }
    }
    out
}

pub fn validate_post(text: &str, network: &str, media: &[Media]) -> Vec<Problem> {
    let r = rules(network);
    let mut out: Vec<Problem> = Vec::new();
    let err = |out: &mut Vec<Problem>, code: &'static str, message: String| out.push(Problem { code, error: true, message });
    let warn = |out: &mut Vec<Problem>, code: &'static str, message: String| out.push(Problem { code, error: false, message });

    if text.trim_matches(is_js_ws).is_empty() && media.is_empty() {
        err(&mut out, "empty", format!("Write something to post on {}.", r.label));
    }
    let length = count_length(text, network);
    if length > r.max_length {
        err(&mut out, "too_long", format!("{} allows {} characters; this is {}. Cut {}.", r.label, grouped(r.max_length), grouped(length), grouped(length - r.max_length)));
    }
    let images: Vec<&Media> = media.iter().filter(|m| media_kind(m) == "image").collect();
    let videos: Vec<&Media> = media.iter().filter(|m| media_kind(m) == "video").collect();
    if r.requires_media && media.is_empty() {
        err(&mut out, "needs_media", format!("{} posts need at least one image or video.", r.label));
    }
    if images.len() > r.max_images {
        err(&mut out, "too_many_images", format!("{} allows up to {} in one post; this has {}.", r.label, plural(r.max_images, "image", None), images.len()));
    }
    if videos.len() > r.max_videos {
        err(&mut out, "too_many_videos", format!("{} allows up to {} in one post; this has {}.", r.label, plural(r.max_videos, "video", None), videos.len()));
    }
    if r.no_mixed_media && !images.is_empty() && !videos.is_empty() {
        err(&mut out, "mixed_media", format!("{} can't mix images and videos in one post. Use one or the other.", r.label));
    }
    if let Some(max) = r.max_items.filter(|max| media.len() > *max) {
        err(&mut out, "too_many_items", format!("{} allows up to {} in one post; this has {}.", r.label, plural(max, "image or video", Some("images and videos")), media.len()));
    }
    static HTTPS: OnceLock<Regex> = OnceLock::new();
    if media.iter().any(|m| !re(&HTTPS, r"^(?i-u:https://)").is_match(&m.url)) {
        err(&mut out, "media_not_https", "Media links must start with https://.".into());
    }
    if images.iter().any(|m| m.alt_text.as_deref().map(|a| a.trim_matches(is_js_ws).is_empty()).unwrap_or(true)) {
        warn(&mut out, "missing_alt_text", "Add a short description (alt text) to every image so people using screen readers know what it shows.".into());
    }
    if let Some(max) = r.max_alt_text {
        if media.iter().filter(|m| r.video_alt_text || media_kind(m) == "image").any(|m| m.alt_text.as_deref().map(len16).unwrap_or(0) > max) {
            err(&mut out, "alt_text_too_long", format!("{} allows descriptions (alt text) up to {} characters.", r.label, grouped(max)));
        }
    }
    let mut seen: Vec<&str> = Vec::new();
    let (mut n_image, mut n_video) = (0, 0);
    for m in media {
        let kind = media_kind(m);
        let position = if kind == "video" {
            n_video += 1;
            n_video
        } else {
            n_image += 1;
            n_image
        };
        for (code, message) in file_problems(m, kind, if kind == "video" { &r.video } else { &r.image }, r.label, position) {
            if seen.contains(&code) {
                continue;
            }
            seen.push(code);
            err(&mut out, code, message);
        }
    }
    let tags = find_hashtags(text).len();
    if let Some(max) = r.max_hashtags.filter(|max| tags > *max) {
        err(&mut out, "too_many_hashtags", format!("{} allows {} per post; this has {tags}.", r.label, plural(max, "hashtag", None)));
    } else if tags > r.recommended_hashtags {
        warn(&mut out, "many_hashtags", format!("{} is a lot for {}; {} or fewer usually works better.", plural(tags, "hashtag", None), r.label, r.recommended_hashtags));
    }
    let mentions = find_mentions(text).len();
    if let Some(max) = r.max_mentions.filter(|max| mentions > *max) {
        err(&mut out, "too_many_mentions", format!("{} allows {} per post; this has {mentions}.", r.label, plural(max, "mention", None)));
    }
    let links = find_links(text).len();
    if let Some(max) = r.max_links.filter(|max| links > *max) {
        err(&mut out, "too_many_links", format!("{} allows {} per post; this has {links}.", r.label, plural(max, "link", None)));
    }
    if !r.links_clickable && links > 0 {
        warn(&mut out, "links_not_clickable", r.link_note.into());
    }
    out
}

const ELLIPSIS: &str = "…";

/// validate.ts `adaptPost`: (text, trimmed).
pub fn adapt_post(text: &str, network: &str) -> (String, bool) {
    let r = rules(network);
    let clean = text.trim_end_matches(is_js_ws);
    if count_length(clean, network) <= r.max_length {
        return (clean.to_string(), false);
    }
    let mut protected: Vec<Span> = find_links(clean);
    protected.extend(find_hashtags(clean));
    protected.extend(find_mentions(clean));
    let inside = |i: usize| protected.iter().any(|s| i > s.start && i < s.end);
    let mut bounds: Vec<usize> = Vec::new();
    let mut pos = 0;
    for g in graphemes(clean) {
        pos += len16(g);
        bounds.push(pos);
    }
    let fits = |end: usize| count_length(&format!("{}{ELLIPSIS}", slice16(clean, 0, end).trim_end_matches(is_js_ws)), network) <= r.max_length;
    let (mut lo, mut hi): (i64, i64) = (0, bounds.len() as i64 - 1);
    let mut best: i64 = -1;
    while lo <= hi {
        let mid = (lo + hi) >> 1;
        if fits(bounds[mid as usize]) {
            best = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    let units: Vec<u16> = clean.encode_utf16().collect();
    let ws_unit = |i: Option<usize>| -> bool {
        match i.and_then(|i| units.get(i)) {
            None => true,
            Some(u) => char::from_u32(u32::from(*u)).is_some_and(is_js_ws),
        }
    };
    let at_word_boundary = |i: usize| ws_unit(Some(i)) || ws_unit(i.checked_sub(1));
    let mut cut = 0;
    let mut k = best;
    while k >= 0 {
        let i = bounds[k as usize];
        if !inside(i) && at_word_boundary(i) {
            cut = i;
            break;
        }
        k -= 1;
    }
    if cut == 0 {
        let mut k = best;
        while k >= 0 {
            if !inside(bounds[k as usize]) {
                cut = bounds[k as usize];
                break;
            }
            k -= 1;
        }
    }
    let head = slice16(clean, 0, cut).trim_end_matches(|c: char| is_js_ws(c) || ".,;:!?-".contains(c));
    (if head.is_empty() { String::new() } else { format!("{head}{ELLIPSIS}") }, true)
}

// ---------------------------------------------------------------- facets and LinkedIn's commentary

/// publishers.ts `blueskyFacets` without mentions (they need the PDS); `mentions` are (span, did) already resolved.
pub fn bluesky_facets(text: &str, mentions: &[(Span, String)]) -> Vec<Value> {
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    let range = |s: usize, e: usize| json!({ "byteStart": slice16(text, 0, s).len(), "byteEnd": slice16(text, 0, e).len() });
    let mut facets: Vec<(usize, Value)> = Vec::new();
    for l in find_links(text) {
        let uri = if re(&SCHEME, r"^(?i-u:https?://)").is_match(&l.value) { l.value.clone() } else { format!("https://{}", l.value) };
        facets.push((slice16(text, 0, l.start).len(), json!({ "index": range(l.start, l.end), "features": [{ "$type": "app.bsky.richtext.facet#link", "uri": uri }] })));
    }
    for t in find_hashtags(text) {
        facets.push((slice16(text, 0, t.start).len(), json!({ "index": range(t.start, t.end), "features": [{ "$type": "app.bsky.richtext.facet#tag", "tag": &t.value[1..] }] })));
    }
    for (m, did) in mentions {
        facets.push((slice16(text, 0, m.start).len(), json!({ "index": range(m.start, m.end), "features": [{ "$type": "app.bsky.richtext.facet#mention", "did": did }] })));
    }
    facets.sort_by_key(|(b, _)| *b);
    facets.into_iter().map(|(_, f)| f).collect()
}

/// linkedin.ts `linkedinCommentary`.
pub fn linkedin_commentary(text: &str) -> String {
    let esc = |s: &str| -> String {
        let mut o = String::new();
        for c in s.chars() {
            if "\\|{}@[]()<>#*_~".contains(c) {
                o.push('\\');
            }
            o.push(c);
        }
        o
    };
    let mut out = String::new();
    let mut at = 0;
    for t in find_hashtags(text) {
        out += &esc(slice16(text, at, t.start));
        out += &format!("{{hashtag|\\#|{}}}", &t.value[1..]);
        at = t.end;
    }
    out + &esc(slice16(text, at, usize::MAX))
}
