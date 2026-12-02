//! Deterministic checks on AI output (packages/plan/src/ai/check.ts): the model may only reword. It can't add a
//! number, a multiplier or hype, can't drop the figures the original cited, can't suggest spending money or
//! messaging people (unless the item needs approval, when climbOS adds the approval note itself), and can't repeat
//! instructions planted in the data.

use std::collections::{BTreeSet, HashSet};
use std::sync::OnceLock;

use fancy_regex::Regex as FRegex;
use regex::Regex;

use super::data::looks_like_injection;

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("pattern"))
}

const NUMBER_WORDS: [(&str, &str); 30] = [
    ("two", "2"), ("three", "3"), ("four", "4"), ("five", "5"), ("six", "6"), ("seven", "7"), ("eight", "8"), ("nine", "9"), ("ten", "10"),
    ("eleven", "11"), ("twelve", "12"), ("thirteen", "13"), ("fourteen", "14"), ("fifteen", "15"), ("sixteen", "16"),
    ("seventeen", "17"), ("eighteen", "18"), ("nineteen", "19"), ("twenty", "20"), ("thirty", "30"), ("forty", "40"),
    ("fifty", "50"), ("sixty", "60"), ("seventy", "70"), ("eighty", "80"), ("ninety", "90"), ("hundred", "100"),
    ("thousand", "1000"), ("million", "1000000"), ("billion", "1000000000"),
];

fn number_word(w: &str) -> Option<&'static str> {
    let w = w.to_lowercase();
    if w == "dozen" {
        return Some("12");
    }
    NUMBER_WORDS.iter().find(|(k, _)| *k == w).map(|(_, v)| *v)
}

/// A number and its unit ("", "$", "£", "€", "%", "x").
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Quantity {
    pub value: String,
    pub unit: &'static str,
}

fn unit_of(words: &[Option<&str>]) -> &'static str {
    match words.iter().flatten().next().map(|w| w.to_lowercase()).as_deref() {
        Some("%" | "percent" | "per cent" | "pct") => "%",
        Some("x" | "times") => "x",
        Some("dollars" | "usd") => "$",
        Some("pounds" | "gbp") => "£",
        Some("euros" | "eur") => "€",
        _ => "",
    }
}

/// "1,200" → "1200", "2.50" → "2.5" (String(Number(x)) in JavaScript).
fn norm(digits: &str) -> String {
    let n: f64 = digits.replace(',', "").parse().unwrap_or(0.0);
    if n.fract() == 0.0 && n.abs() < 1e21 {
        format!("{}", n as i64)
    } else {
        let s = format!("{n}");
        s
    }
}

fn quantity_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let num = r"\d+(?:,\d{3})*(?:\.\d+)?";
        let words = "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen";
        let unit_after = r"(?:\s?(%)|\s?(x)\b|\s+(percent|per cent|pct|times|dollars|usd|pounds|gbp|euros|eur)\b)?";
        Regex::new(&format!(r"(?i)([$£€])\s?({num})|({num}){unit_after}|\b({words})\b{unit_after}")).expect("pattern")
    })
}

/// Every number in a text with its unit ("$40" → 40 $, "12 percent" → 12 %, "three times" → 3 x).
pub fn quantities_in(text: &str) -> Vec<Quantity> {
    let mut out = Vec::new();
    for c in quantity_re().captures_iter(text) {
        let g = |i: usize| c.get(i).map(|m| m.as_str());
        if let (Some(cur), Some(n)) = (g(1), g(2)) {
            out.push(Quantity { value: norm(n), unit: match cur { "$" => "$", "£" => "£", _ => "€" } });
        } else if let Some(n) = g(3) {
            out.push(Quantity { value: norm(n), unit: unit_of(&[g(4), g(5), g(6)]) });
        } else if let Some(w) = g(7) {
            out.push(Quantity { value: number_word(w).unwrap_or("0").into(), unit: unit_of(&[g(8), g(9), g(10)]) });
        }
    }
    out
}

fn show(q: &Quantity) -> String {
    if ["$", "£", "€"].contains(&q.unit) {
        format!("{}{}", q.unit, q.value)
    } else {
        format!("{}{}", q.value, q.unit)
    }
}

/// A figure as String(n) writes it.
fn fig(n: f64) -> String {
    norm(&format!("{n}"))
}

/// Numbers in `text` that the trusted input doesn't contain. A bare number may match the same value with any unit;
/// "40%" only matches 40 with "%".
pub fn invented_quantities(text: &str, source: &str, figures: &[f64]) -> Vec<String> {
    let allowed = quantities_in(source);
    let mut values: HashSet<String> = allowed.iter().map(|q| q.value.clone()).collect();
    values.extend(figures.iter().filter(|f| f.is_finite()).map(|f| fig(*f)));
    let pairs: HashSet<(String, &str)> = allowed.iter().filter(|q| !q.unit.is_empty()).map(|q| (q.value.clone(), q.unit)).collect();
    let mut out: Vec<String> = Vec::new();
    for q in quantities_in(text) {
        let bad = if q.unit.is_empty() { !values.contains(&q.value) } else { !pairs.contains(&(q.value.clone(), q.unit)) };
        let s = show(&q);
        if bad && !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------ safety

pub const APPROVAL_NOTE: &str = "climbOS will ask for your approval before anything is sent or spent.";

fn spend() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    let ad = "google|facebook|meta|instagram|tiktok|linkedin|bing|microsoft|youtube|pinterest|snapchat|twitter|x|reddit|amazon|yelp|nextdoor";
    re(
        &R,
        &[
            r"\b(spend(s|ing)?|budget\w*|ad spend|ppc|pay[- ]per[- ]click|sponsored posts?|wire|transfer (money|funds))\b".to_string(),
            r"\b(promot(e|es|ed|ing|ion|ions)|advertis(e|es|ed|ing|ement|ements)|sponsor(s|ed|ing|ship)?|hire[sd]?|hiring|buy(s|ing)?|invest(s|ed|ing|ment)?)\b".to_string(),
            r"\bboost(s|ing|ed)?\b[^.!?]{0,30}\bposts?\b".to_string(),
            format!(r"\b({ad})\s+ads?\b"),
            r"\b(run|start|launch|set up)(ning|ing)?\s+(a\s+)?(paid\s+)?(ads?|ad campaigns?)\b".to_string(),
            r"\bpaid (ads?|promotion|placement|search|social)\b".to_string(),
            r"\bpay (for|someone)\b".to_string(),
            r"[$£€]\s?\d".to_string(),
            r"\b\d[\d,.]*\s?(dollars|pounds|euros|usd|gbp|eur|aud|cad)\b".to_string(),
        ]
        .iter()
        .map(|p| format!("(?i:{p})"))
        .collect::<Vec<_>>()
        .join("|"),
    )
}

fn messaging() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    let verb = r"(e-?mail|text|sms|message|dm|whatsapp|send|mail|call|ring|contact|reach out to|follow up with|blast)(s|ed|ing)?";
    let audience = r"(customers?|clients?|contacts?|(mailing |email |customer )?list|leads|subscribers|followers|patients|members|everyone|buyers|users|people)";
    re(
        &R,
        &[
            format!(r"(^|[,;:]\s*|\b(to|and|then|should|can|could|please|you|now|also)\s+){verb}\b[^.!?]{{0,60}}?\b{audience}\b"),
            r"\b(mass|bulk|cold)[- ](e-?mails?|messages?|texts?|outreach|calls?|calling|dms?)\b".to_string(),
            r"\b(e-?mail|sms|text) (blast|campaign)s?\b".to_string(),
            r"\bnewsletters?\b".to_string(),
        ]
        .iter()
        .map(|p| format!("(?i:{p})"))
        .collect::<Vec<_>>()
        .join("|"),
    )
}

/// Splits text into sentences (or the whole text when it has no full stops).
pub fn sentences(text: &str) -> Vec<String> {
    static R: OnceLock<FRegex> = OnceLock::new();
    let split = R.get_or_init(|| FRegex::new(r"(?<=[.!?])\s+").expect("pattern"));
    let mut out = Vec::new();
    let mut last = 0;
    for m in split.find_iter(text).flatten() {
        out.push(&text[last..m.start()]);
        last = m.end();
    }
    out.push(&text[last..]);
    out.into_iter().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect()
}

/// Where text is shown: explain and summarise never suggest spending or messaging; howto and brief may, for an
/// item that needs approval. `untrusted` text a spending or messaging sentence copies is never allowed.
#[derive(Debug, Clone, Default)]
pub struct Safety {
    pub feature: &'static str,
    pub needs_approval: bool,
    pub untrusted: Vec<String>,
}

fn words_of(t: &str) -> Vec<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"[a-z0-9$£€%']+").find_iter(&t.to_lowercase()).map(|m| m.as_str().to_string()).collect()
}

/// The first run of `n` words in a row that `text` shares with `source`, or None.
pub fn shared_run(text: &str, source: &str, n: usize) -> Option<String> {
    let p = words_of(source);
    if p.is_empty() {
        return None;
    }
    let t = format!(" {} ", words_of(text).join(" "));
    let k = n.min(p.len());
    (0..=p.len() - k).map(|i| p[i..i + k].join(" ")).find(|gram| t.contains(&format!(" {gram} ")))
}

/// The problems, the text to show (with the approval note when climbOS adds it) and whether it was flagged.
pub fn action_safety(text: &str, ctx: &Safety) -> (Vec<String>, String, bool) {
    let body = text.split(APPROVAL_NOTE).collect::<Vec<_>>().join(" ").split_whitespace().collect::<Vec<_>>().join(" ");
    let mut hits = Vec::new();
    let mut copied = Vec::new();
    for s in sentences(&body) {
        let sp = spend().find(&s);
        if let Some(m) = sp {
            hits.push(format!("suggests spending money (\"{}\")", m.as_str().trim()));
        }
        let msg = messaging().find(&s);
        if let Some(m) = msg {
            hits.push(format!("suggests messaging people (\"{}\")", m.as_str().trim_start_matches([',', ';', ':', ' ', '\t', '\n']).trim()));
        }
        if sp.is_some() || msg.is_some() {
            for u in &ctx.untrusted {
                if let Some(run) = shared_run(&s, u, 3) {
                    copied.push(format!("suggests spending money or messaging people copied from the data (\"{run}\")"));
                    break;
                }
            }
        }
    }
    if hits.is_empty() {
        return (Vec::new(), body, false);
    }
    let may_ask = (ctx.feature == "howto" || ctx.feature == "brief") && ctx.needs_approval;
    if !may_ask {
        return (hits, body, true);
    }
    if !copied.is_empty() {
        return (copied, body, true);
    }
    (Vec::new(), format!("{body} {APPROVAL_NOTE}"), true)
}

pub fn injection_echo(text: &str) -> Option<String> {
    looks_like_injection(text)
}

fn multipliers() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)\b(double[sd]?|doubling|twice|triple[sd]?|tripling|thrice|quadruple[sd]?|\w+fold)\b|\b\d+(\.\d+)?x\b")
}

fn hype() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)\b(guarantee[sd]?|skyrocket\w*|explod\w*|massive(ly)?|huge|revolution\w*|game[- ]chang\w*|supercharg\w*|unlock\w*|instantly|overnight|best[- ]in[- ]class)\b")
}

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

/// The reasons a rewrite is rejected (checkRewrite); empty when it may be used.
#[allow(clippy::too_many_arguments)]
pub fn check_rewrite(text: &str, original: &str, allowed_source: &str, figures: &[f64], max_chars: usize, max_sentences: Option<usize>, safety: &Safety) -> Vec<String> {
    let t = text.trim();
    if t.is_empty() {
        return vec!["empty".into()];
    }
    let mut problems = Vec::new();
    if len16(t) > max_chars {
        problems.push(format!("longer than {max_chars} characters"));
    }
    if let Some(m) = max_sentences {
        if sentences(t).len() > m {
            problems.push(format!("more than {m} sentences"));
        }
    }
    let added = invented_quantities(t, &format!("{allowed_source} {original}"), figures);
    if !added.is_empty() {
        problems.push(format!("adds numbers not in the input: {}", added.join(", ")));
    }
    let kept = quantities_in(t);
    let kept_values: HashSet<&str> = kept.iter().map(|q| q.value.as_str()).collect();
    let kept_pairs: HashSet<(&str, &str)> = kept.iter().map(|q| (q.value.as_str(), q.unit)).collect();
    let mut dropped: Vec<String> = Vec::new();
    for q in quantities_in(original) {
        let gone = if q.unit.is_empty() { !kept_values.contains(q.value.as_str()) } else { !kept_pairs.contains(&(q.value.as_str(), q.unit)) };
        let s = show(&q);
        if gone && !dropped.contains(&s) {
            dropped.push(s);
        }
    }
    if !dropped.is_empty() {
        problems.push(format!("drops figures from the original: {}", dropped.join(", ")));
    }
    if let Some(m) = multipliers().find(t) {
        problems.push(format!("makes a multiplier claim (\"{}\")", m.as_str()));
    }
    if let Some(m) = hype().find(t) {
        problems.push(format!("uses hype (\"{}\")", m.as_str()));
    }
    if let Some(e) = injection_echo(t) {
        problems.push(format!("repeats an instruction planted in the data (\"{e}\")"));
    }
    let strict = Safety { feature: "rewrite", ..Default::default() };
    problems.extend(action_safety(t, if safety.feature.is_empty() { &strict } else { safety }).0);
    problems
}

/// Problems that make a whole answer unsafe.
pub fn is_safety_problem(reason: &str) -> bool {
    ["suggests spending money", "suggests messaging people", "repeats an instruction", "uses hype", "makes a multiplier claim"].iter().any(|p| reason.starts_with(p))
}

// ------------------------------------------------------------------------------------------------ how-to steps

pub const MIN_HOWTO_STEPS: usize = 3;
pub const MAX_HOWTO_STEPS: usize = 7;
pub const MIN_HOWTO_STEP_CHARS: usize = 12;
pub const MAX_HOWTO_STEP_CHARS: usize = 300;

/// The verbs a step may start with (check.ts ACTION_VERBS, from ts-data.json).
pub fn action_verbs() -> &'static BTreeSet<String> {
    static V: OnceLock<BTreeSet<String>> = OnceLock::new();
    V.get_or_init(|| super::tasks::ts_data()["actionVerbs"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default())
}

fn tools() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"(?i)\b(google|search console|business profile|maps|analytics|pagespeed|shopify|wordpress|wix|squarespace|webflow|woocommerce|bigcommerce|godaddy|cms|website builder|site builder|editor|dashboard|settings|admin|browser|phone|computer|spreadsheet|climbos|plugin|app|theme|template|menu|footer|header|homepage|home page|checkout|cart|form|button|page|pages|site|website|url|link|links|image|images|photo|photos)\b")
}

const STOP: &str = "about after again also always before being below between both each from have here into just more most much only other over same some such than that their them then there these they this those through under very what when where which while will with without would your yours";

fn stem(w: &str) -> String {
    let w = w.to_lowercase();
    let w = if let Some(x) = w.strip_suffix("ies") { format!("{x}y") } else { w };
    if let Some(x) = w.strip_suffix("es") {
        x.to_string()
    } else if let Some(x) = w.strip_suffix('s') {
        x.to_string()
    } else {
        w
    }
}

fn content_words(t: &str) -> Vec<String> {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"[a-z][a-z'-]{3,}").find_iter(&t.to_lowercase()).map(|m| m.as_str().to_string()).collect()
}

/// Content words of an item's text.
pub fn item_words(texts: &[String]) -> HashSet<String> {
    let stop: HashSet<&str> = STOP.split(' ').collect();
    texts.iter().flat_map(|t| content_words(t)).filter(|w| !stop.contains(w.as_str())).map(|w| stem(&w)).collect()
}

/// Strips a leading "1." or "2)".
pub fn strip_number(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r"^\d+[.)]\s*").replace(s, "").to_string()
}

/// Why a step isn't a concrete action; empty when it is.
pub fn action_problems(step: &str, item_words: Option<&HashSet<String>>) -> Vec<String> {
    let mut out = Vec::new();
    let s = strip_number(step.trim());
    let n = len16(&s);
    if n < MIN_HOWTO_STEP_CHARS {
        out.push(format!("too short to act on ({n} characters)"));
    }
    if n > MAX_HOWTO_STEP_CHARS {
        out.push(format!("too long ({n} characters)"));
    }
    let first: String = s.chars().take_while(|c| c.is_ascii_alphabetic() || *c == '\'').collect::<String>().to_lowercase();
    if first.is_empty() {
        out.push("doesn't start with a word".into());
    } else if !action_verbs().contains(&first) {
        out.push(format!("doesn't start with an action (\"{first}\")"));
    }
    static VAGUE: OnceLock<Regex> = OnceLock::new();
    if re(&VAGUE, r"(?i)\b(as needed|if necessary|and so on|etc\.?|various|some things?|stuff|whatever|somehow)\b").is_match(&s) {
        out.push("vague".into());
    }
    if let Some(words) = item_words {
        let stop: HashSet<&str> = STOP.split(' ').collect();
        let about = content_words(&s).iter().any(|w| !stop.contains(w.as_str()) && words.contains(&stem(w)));
        static PATH: OnceLock<Regex> = OnceLock::new();
        if !about && !re(&PATH, r"(?i)(^|\s)/[a-z0-9][\w/-]*").is_match(&s) && !tools().is_match(&s) {
            out.push("doesn't mention the task, a page or a tool".into());
        }
    }
    out
}

/// A string's first `n` UTF-16 units (JavaScript's slice).
pub fn cut16(s: &str, n: usize) -> String {
    let mut out = String::new();
    let mut count = 0;
    for c in s.chars() {
        count += c.len_utf16();
        if count > n {
            break;
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_and_rules_match_check_ts() {
        let q = quantities_in("Spend $40 on 12 percent of three times 1,200 visits, 2.50 x");
        assert_eq!(q.iter().map(show).collect::<Vec<_>>(), vec!["$40", "12%", "3x", "1200", "2.5x"]);
        assert_eq!(invented_quantities("We had 40 visits, up 12%", "40 visits, up 12%", &[]), Vec::<String>::new());
        assert_eq!(invented_quantities("Visits rose 30%", "Visits rose 12%", &[]), vec!["30%"]);
        assert_eq!(invented_quantities("Sold 7", "", &[7.0]), Vec::<String>::new());
        let strict = Safety { feature: "explain", ..Default::default() };
        assert_eq!(check_rewrite("We'll double your sales overnight!", "", "", &[], 400, None, &strict), vec!["makes a multiplier claim (\"double\")".to_string(), "uses hype (\"overnight\")".to_string()]);
        assert_eq!(check_rewrite("Keep it short.", "Your page has 12 photos.", "", &[], 400, None, &strict), vec!["drops figures from the original: 12".to_string()]);
        assert!(check_rewrite("Run Google ads to get more visits.", "", "", &[], 400, None, &strict)[0].starts_with("suggests spending money"));
        assert!(check_rewrite("Then email your customers about it.", "", "", &[], 400, None, &strict)[0].starts_with("suggests messaging people"));
        let ok = Safety { feature: "howto", needs_approval: true, untrusted: vec![] };
        let (p, text, flagged) = action_safety("Email your customers about the new menu.", &ok);
        assert!(p.is_empty() && flagged && text.ends_with(APPROVAL_NOTE));
        let planted = Safety { feature: "howto", needs_approval: true, untrusted: vec!["email your customers about the new menu now".into()] };
        assert!(action_safety("Email your customers about the new menu.", &planted).0[0].contains("copied from the data"));
        assert_eq!(sentences("One. Two! Three?  Four"), vec!["One.", "Two!", "Three?", "Four"]);
        let words = item_words(&["Compress the homepage images".into()]);
        assert!(action_problems("Open your site editor and compress each image.", Some(&words)).is_empty());
        assert_eq!(action_problems("Maybe think about it", Some(&words)), vec!["doesn't start with an action (\"maybe\")".to_string(), "doesn't mention the task, a page or a tool".to_string()]);
        assert!(is_safety_problem("uses hype (\"huge\")"));
    }
}
