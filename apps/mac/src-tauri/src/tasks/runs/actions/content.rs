//! packages/runs/src/actions/content.ts (with content-types.ts's network tables): plan posts on a steady weekly
//! rhythm, draft them (AI with checks, or copy written by code) into the calendar as drafts, and ask for approval to
//! schedule them.
//!
//! Nothing is posted by a run. content_items are made as drafts; only an approval (request_content_publish, one per
//! post so each stays editable in Content) schedules a post, and the posting runner (tasks/social) checks that
//! approval's hash before it posts anything.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;
use crate::tasks::runs::schemas::{self as sc, clean_str, clean_text, count, day, flag, joined, len16, limits, line, num, obj, one_of, parse_object, phrases, plural, url};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, StepError, StepResult};

// ---------------------------------------------------------------- content-types.ts

pub const SOCIAL_NETWORKS: [&str; 6] = ["linkedin", "x", "facebook", "instagram", "threads", "bluesky"];

pub fn network_label(n: &str) -> &'static str {
    match n {
        "linkedin" => "LinkedIn",
        "x" => "X",
        "facebook" => "Facebook",
        "instagram" => "Instagram",
        "threads" => "Threads",
        "bluesky" => "Bluesky",
        _ => "",
    }
}

/// NETWORK_MAX: the longest text climbOS writes per network.
pub fn network_max(n: &str) -> f64 {
    match n {
        "x" => 260.0,
        "threads" => 480.0,
        "bluesky" => 280.0,
        _ => 1300.0,
    }
}

pub const CONTENT_POSTS: f64 = 12.0;
pub const CONTENT_BLOGS: f64 = 4.0;
pub const CONTENT_WEEKS: f64 = 4.0;
pub const CONTENT_STORIES: usize = 6;

// ---------------------------------------------------------------- JavaScript time

pub const DAY_MS: f64 = 86_400_000.0;

pub const WEEKDAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

pub fn weekday_label(d: &str) -> &'static str {
    match d {
        "mon" => "Monday",
        "tue" => "Tuesday",
        "wed" => "Wednesday",
        "thu" => "Thursday",
        "fri" => "Friday",
        "sat" => "Saturday",
        "sun" => "Sunday",
        _ => "",
    }
}

/// `Date.parse(s)` for the ISO forms the services give (a date alone is UTC midnight); None for NaN.
pub fn parse_ms(s: &str) -> Option<f64> {
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(s) {
        return Some(d.timestamp_millis() as f64);
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Some(d.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis() as f64);
    }
    None
}

pub fn iso(ms: f64) -> String {
    crate::tasks::js::iso(ms)
}

/// `Date.UTC(y, m - 1, d, h)` (days past a month's end roll over, as Date.UTC does).
fn date_utc(y: i64, m: i64, d: i64, h: i64) -> f64 {
    let first = chrono::NaiveDate::from_ymd_opt(y as i32, 1, 1).and_then(|f| f.checked_add_months(chrono::Months::new((m - 1).max(0) as u32)));
    let first = first.and_then(|f| f.and_hms_opt(0, 0, 0)).map(|f| f.and_utc().timestamp_millis() as f64).unwrap_or(0.0);
    first + (d - 1) as f64 * DAY_MS + h as f64 * 3_600_000.0
}

/// (year, month 1-12, day, UTC weekday 0 = Sunday) of an instant.
fn ymd(ms: f64) -> (i64, i64, i64, i64) {
    use chrono::Datelike;
    let d = chrono::DateTime::from_timestamp_millis(ms as i64).unwrap_or_default();
    (d.year() as i64, d.month() as i64, d.day() as i64, d.weekday().num_days_from_sunday() as i64)
}

/// zoneOffset(): minutes east of UTC for a zone at a moment. Unknown zones count as UTC.
pub fn zone_offset(at: f64, tz: Option<&str>) -> f64 {
    let Some(tz) = tz.filter(|t| !t.is_empty()) else { return 0.0 };
    match crate::tasks::outreach::time::offset_seconds(tz, at as i64) {
        Some(s) => sc::js_round(s as f64 / 60.0),
        None => 0.0,
    }
}

/// localToUtc(): the UTC instant of a local wall-clock time in `tz`.
pub fn local_to_utc(y: i64, m: i64, d: i64, hour: i64, tz: Option<&str>) -> f64 {
    let guess = date_utc(y, m, d, hour);
    let t = guess - zone_offset(guess, tz) * 60_000.0;
    guess - zone_offset(t, tz) * 60_000.0
}

/// Days after the weekday for the 1st, 2nd, 3rd… post in a week.
const SPREAD: [f64; 7] = [0.0, 2.0, 4.0, 1.0, 3.0, 5.0, 6.0];

pub struct SlotOpts<'a> {
    pub count: usize,
    pub weeks: usize,
    pub weekday: &'a str,
    pub hour: i64,
    pub from: f64,
    pub now: f64,
    pub tz: Option<&'a str>,
    pub taken: &'a [String],
}

/// postSlots(): `count` posts over `weeks` weeks on the weekday (and days spread from it), at `hour` local time,
/// starting on or after `from`, never in the next 24 hours, moved an hour on when that hour already has a post.
pub fn post_slots(o: &SlotOpts) -> Vec<String> {
    if o.count == 0 {
        return vec![];
    }
    let per_week = ((o.count as f64) / (o.weeks.max(1) as f64)).ceil().max(1.0) as usize;
    let earliest = o.from.max(o.now + DAY_MS);
    let want = WEEKDAYS.iter().position(|w| *w == o.weekday).map(|i| i as i64).unwrap_or(-1);
    let (y, m, d, wd) = ymd(earliest);
    let dow = (wd + 6) % 7;
    let first = date_utc(y, m, d, 0) + ((want - dow + 7) % 7) as f64 * DAY_MS;
    let hour_key = |t: f64| -> String { iso(t).chars().take(13).collect() };
    let mut busy: Vec<String> = o.taken.iter().filter_map(|t| parse_ms(t)).map(hour_key).filter(|k| k.len() == 13).collect();
    let mut out: Vec<f64> = vec![];
    let mut week = 0;
    while out.len() < o.count && week < o.weeks + 8 {
        let mut i = 0;
        while i < per_week && out.len() < o.count {
            let day_start = first + (week as f64 * 7.0 + SPREAD[i % SPREAD.len()]) * DAY_MS;
            let (dy, dm, dd, _) = ymd(day_start);
            let mut t = local_to_utc(dy, dm, dd, o.hour, o.tz);
            i += 1;
            if t < earliest {
                continue;
            }
            let mut n = 0;
            while n < 6 && busy.contains(&hour_key(t)) {
                t += 3_600_000.0;
                n += 1;
            }
            busy.push(hour_key(t));
            out.push(t);
        }
        week += 1;
    }
    out.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    out.into_iter().map(iso).collect()
}

const WEEKDAY_SHORT: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"];

/// slotLabel(): "Tue 3 Dec, 10:00" in the zone (UTC when none), as Intl's en-GB writes it.
pub fn slot_label(iso_s: &str, tz: Option<&str>) -> String {
    let fallback = || iso_s.chars().take(16).collect::<String>().replacen('T', " ", 1);
    let Some(ms) = parse_ms(iso_s) else { return fallback() };
    let off = match tz {
        None => 0,
        Some(z) => match crate::tasks::outreach::time::offset_seconds(z, ms as i64) {
            Some(s) => s,
            None => return fallback(),
        },
    };
    let local = (ms / 1000.0).floor() * 1000.0 + off as f64 * 1000.0;
    let dt = chrono::DateTime::from_timestamp_millis(local as i64).unwrap_or_default();
    use chrono::{Datelike, Timelike};
    format!("{} {} {}, {:02}:{:02}", WEEKDAY_SHORT[dt.weekday().num_days_from_sunday() as usize], dt.day(), MONTH_SHORT[dt.month0() as usize], dt.hour(), dt.minute())
}

// ---------------------------------------------------------------- what to post about

/// questionsIn(): sentences ending in "?" (12 to 160 characters), in order, without repeats.
pub fn questions_in(texts: &[String], max: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut seen: Vec<String> = vec![];
    for t in texts {
        for s in split_sentences(t) {
            let q = clean_str(&s, 200);
            let l = len16(&q);
            if !q.ends_with('?') || !(12..=160).contains(&l) {
                continue;
            }
            let k: String = q.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == ' ').collect();
            if seen.contains(&k) {
                continue;
            }
            seen.push(k);
            out.push(q);
            if out.len() >= max {
                return out;
            }
        }
    }
    out
}

/// `t.split(/(?<=[?!.])\s+/)`.
fn split_sentences(t: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut prev: Option<char> = None;
    let mut chars = t.chars().peekable();
    while let Some(c) = chars.next() {
        if sc::is_js_space(c) && matches!(prev, Some('?' | '!' | '.')) {
            while chars.peek().is_some_and(|x| sc::is_js_space(*x)) {
                chars.next();
            }
            out.push(std::mem::take(&mut cur));
            prev = None;
            continue;
        }
        cur.push(c);
        prev = Some(c);
    }
    out.push(cur);
    out
}

fn time_fields(o: &Map<String, Value>, m: &mut Map<String, Value>) {
    m.insert("weekday".into(), one_of(o.get("weekday"), &WEEKDAYS, "tue"));
    m.insert("hour".into(), count(o.get("hour"), 6.0, 21.0, 10.0));
    m.insert("startOn".into(), day(o.get("startOn")));
    m.insert("continueAfterPlanned".into(), flag(o.get("continueAfterPlanned"), false));
}

/// `String(hour).padStart(2, "0")`.
pub fn hh(h: f64) -> String {
    format!("{:02}", h as i64)
}

/// A pending-once future: lets the other workers of map_limit run, as an `await` does in JavaScript.
pub struct Tick(bool);

impl Future for Tick {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0 {
            Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}

pub fn tick() -> Tick {
    Tick(false)
}

/// define.ts mapLimit(): `f` over items, at most `n` at a time, results in order. Each worker yields after each of
/// its awaits (see [`tick`]), so the order of service calls follows JavaScript's.
pub async fn map_limit<T, R, F, Fut>(items: Vec<T>, n: usize, f: F) -> Result<Vec<R>, StepError>
where
    T: Clone,
    F: Fn(T, usize) -> Fut,
    Fut: Future<Output = Result<R, StepError>>,
{
    let len = items.len();
    let next = Arc::new(Mutex::new(0usize));
    let results: Arc<Mutex<Vec<Option<R>>>> = Arc::new(Mutex::new((0..len).map(|_| None).collect()));
    let workers = n.min(len).max(1);
    let f = &f;
    let items = &items;
    let run = (0..workers).map(|_| {
        let (next, results) = (next.clone(), results.clone());
        async move {
            loop {
                let i = {
                    let mut g = next.lock().unwrap();
                    if *g >= len {
                        break;
                    }
                    *g += 1;
                    *g - 1
                };
                let r = f(items[i].clone(), i).await?;
                results.lock().unwrap()[i] = Some(r);
            }
            Ok::<(), StepError>(())
        }
    });
    for r in futures_util::future::join_all(run).await {
        r?;
    }
    let out = std::mem::take(&mut *results.lock().unwrap());
    Ok(out.into_iter().map(|r| r.expect("every item ran")).collect())
}

/// slotsFor(): the run starter's zone and the post times.
pub async fn slots_for(ctx: &ActionCtx, p: &Value, n: usize, weeks: usize) -> Result<(Value, Vec<String>), StepError> {
    let tz = ctx.call("content.timeZone", vec![]).await?;
    let now = ctx.now_ms;
    let horizon = iso(now + (weeks as f64 + 6.0) * 7.0 * DAY_MS);
    let taken: Vec<String> = sc::strings(Some(&ctx.call("content.taken", vec![json!(iso(now)), json!(horizon)]).await?));
    let mut from = match sc::opt(p, "startOn") {
        Some(d) => parse_ms(&format!("{d}T00:00:00Z")).unwrap_or(f64::NAN),
        None => now,
    };
    if sc::b(p, "continueAfterPlanned") && !taken.is_empty() {
        let last = taken.iter().filter_map(|t| parse_ms(t)).fold(f64::NEG_INFINITY, f64::max);
        if last.is_finite() {
            from = from.max(last + DAY_MS);
        }
    }
    let slots = post_slots(&SlotOpts { count: n, weeks, weekday: sc::s(p, "weekday"), hour: sc::n(p, "hour") as i64, from, now, tz: tz.as_str(), taken: &taken });
    Ok((tz, slots))
}

// ---------------------------------------------------------------- content.plan

fn plan_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut m = obj(vec![
            ("themes", phrases(o.get("themes"), 8, 120)),
            ("posts", count(o.get("posts"), 0.0, CONTENT_POSTS, 4.0)),
            ("blogs", count(o.get("blogs"), 0.0, CONTENT_BLOGS, 0.0)),
            ("weeks", count(o.get("weeks"), 1.0, CONTENT_WEEKS, 4.0)),
            ("useQuestions", flag(o.get("useQuestions"), true)),
        ]);
        time_fields(o, &mut m);
        m
    })
}

fn plan_estimate(p: &Value) -> Estimate {
    let (posts, blogs, weeks) = (sc::n(p, "posts"), sc::n(p, "blogs"), sc::n(p, "weeks"));
    let n = posts + blogs;
    let what = [if posts > 0.0 { plural(posts, "post", "posts") } else { String::new() }, if blogs > 0.0 { plural(blogs, "blog draft", "blog drafts") } else { String::new() }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" and ");
    let themes = sc::strings(p.get("themes"));
    let text = if n > 0.0 {
        let about = if themes.is_empty() { "what your customers ask".to_string() } else { joined(&themes.iter().take(3).map(|t| format!("“{t}”")).collect::<Vec<_>>()) };
        format!("Plan {what} over the next {}, from {} at {}:00, about {about}", plural(weeks, "week", "weeks"), weekday_label(sc::s(p, "weekday")), hh(sc::n(p, "hour")))
    } else {
        "Nothing to plan".into()
    };
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, text).counts(json!({ "posts": num(posts), "blogs": num(blogs) }))
}

fn plan_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let (posts, blogs, weeks) = (sc::n(&p, "posts") as usize, sc::n(&p, "blogs") as usize, sc::n(&p, "weeks") as usize);
        let n = posts + blogs;
        if n == 0 {
            return Ok(ActionResult::new(json!({ "items": [], "timeZone": null }), "Nothing to plan."));
        }
        let questions = if sc::b(&p, "useQuestions") {
            let rows = ctx.call("insights.feedback", vec![json!({ "kind": "all", "limit": 300, "days": 365 })]).await?;
            let texts: Vec<String> = rows.as_array().map(|a| a.iter().map(|f| sc::s(f, "text").to_string()).collect()).unwrap_or_default();
            questions_in(&texts, 6)
        } else {
            vec![]
        };
        let mut topics = questions.clone();
        topics.extend(sc::strings(p.get("themes")));
        if topics.is_empty() {
            return Err("Add at least one theme to write about.".into());
        }
        let (tz, slots) = slots_for(&ctx, &p, n, weeks).await?;
        let blog_every = n.checked_div(blogs).map(|x| x.max(1)).unwrap_or(0);
        let mut made_blogs = 0;
        let mut items: Vec<Value> = slots
            .iter()
            .enumerate()
            .map(|(i, at)| {
                let is_blog = blog_every > 0 && made_blogs < blogs && i % blog_every == blog_every - 1;
                if is_blog {
                    made_blogs += 1;
                }
                json!({ "at": at, "kind": if is_blog { "blog" } else { "social" }, "topic": topics[i % topics.len()] })
            })
            .collect();
        let mut i = items.len();
        while i > 0 && made_blogs < blogs {
            i -= 1;
            if items[i]["kind"] == "social" {
                items[i]["kind"] = json!("blog");
                made_blogs += 1;
            }
        }
        let asked = items.iter().filter(|it| questions.iter().any(|q| q == sc::s(it, "topic"))).count();
        let tzs = tz.as_str();
        let first = items.first().map(|x| sc::s(x, "at").to_string()).unwrap_or_default();
        let last = items.last().map(|x| sc::s(x, "at").to_string()).unwrap_or_default();
        let summary = format!(
            "Planned {} from {} to {}{}{}.",
            plural(items.len() as f64, "piece", "pieces"),
            slot_label(&first, tzs),
            slot_label(&last, tzs),
            if tzs.is_some() { "" } else { " (UTC: set your time zone in Settings)" },
            if asked > 0 { format!("; {}", if asked == 1 { "1 answers a question a customer asked".to_string() } else { format!("{asked} answer questions customers asked") }) } else { String::new() }
        );
        Ok(ActionResult::new(json!({ "items": items, "timeZone": tz }), summary))
    })
}

// ---------------------------------------------------------------- drafting

/// fitText(): cuts text at a sentence (or word) boundary to fit `max`, keeping a link at the end when given.
pub fn fit_text(text: &str, max: f64, link: Option<&str>) -> String {
    let tail = link.map(|l| format!("\n\n{l}")).unwrap_or_default();
    let room = max as i64 - len16(&tail) as i64;
    let body = sc::trim(&fold_newline_space(text)).to_string();
    let units: Vec<u16> = body.encode_utf16().collect();
    if units.len() as i64 <= room {
        return format!("{body}{tail}");
    }
    let js_end = |len: usize, end: i64| -> usize {
        if end < 0 {
            (len as i64 + end).max(0) as usize
        } else {
            (end as usize).min(len)
        }
    };
    let cut: Vec<u16> = units[..js_end(units.len(), room)].to_vec();
    let last = |pat: &str| -> i64 {
        let p: Vec<u16> = pat.encode_utf16().collect();
        if cut.len() < p.len() {
            return -1;
        }
        (0..=cut.len() - p.len()).rev().find(|&i| cut[i..i + p.len()] == p[..]).map(|i| i as i64).unwrap_or(-1)
    };
    let sentence = [last(". "), last("? "), last(".\n"), last("?\n")].into_iter().max().unwrap_or(-1);
    let word = last(" ");
    let at_sentence = (sentence as f64) > room as f64 * 0.4;
    let end = if at_sentence {
        sentence + 1
    } else if word > 0 {
        word
    } else {
        room
    };
    let head = String::from_utf16_lossy(&cut[..js_end(cut.len(), end)]);
    format!("{}{}{tail}", sc::trim(&head), if at_sentence { "" } else { "…" })
}

/// `s.replace(/\s+\n/g, "\n")`.
fn fold_newline_space(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if sc::is_js_space(chars[i]) {
            let start = i;
            while i < chars.len() && sc::is_js_space(chars[i]) {
                i += 1;
            }
            let run = &chars[start..i];
            match run.iter().rposition(|c| *c == '\n').filter(|j| *j >= 1) {
                Some(j) => {
                    out.push('\n');
                    out.extend(&run[j + 1..]);
                }
                None => out.extend(run),
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

/// upperFirst(): the first UTF-16 unit upper-cased.
pub fn upper_first(s: &str) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.is_empty() {
        return String::new();
    }
    let first = String::from_utf16_lossy(&units[..1]).to_uppercase();
    format!("{first}{}", String::from_utf16_lossy(&units[1..]))
}

fn copy(title: impl Into<String>, body: impl Into<String>) -> Value {
    json!({ "ai": false, "title": title.into(), "body": body.into() })
}

/// templateCopy(): copy written by code, used without AI or when the AI draft failed its checks.
pub fn template_copy(input: &Value) -> Value {
    let sender = &input["sender"];
    let me = sc::s(sender, "business");
    let who = sc::opt(sender, "customers").filter(|c| !c.is_empty()).unwrap_or("our customers");
    let topic_raw = sc::s(input, "topic");
    let topic = topic_raw.strip_suffix('?').unwrap_or(topic_raw);
    let asked = topic_raw.ends_with('?');
    match sc::s(input, "kind") {
        "blog" => copy(
            sc::slice(&upper_first(if asked { topic_raw } else { topic }), 80),
            format!(
                "{} At {me} we work with {who} every week, so here is a plain answer.\n\n[Write your answer here: what you'd tell a customer who asked you in person.]\n\nIf you'd like to talk it through, get in touch.",
                if asked { format!("People often ask us: “{topic_raw}”") } else { format!("A few thoughts on {topic}.") }
            ),
        ),
        "story" => copy("What a customer said", "We love hearing from the people we work with. Here's what one of them told us:"),
        "review_reply" => {
            let quote = &input["quote"];
            let r = quote.get("rating").and_then(Value::as_f64);
            let unhappy = match r {
                Some(r) => r <= 3.0,
                None => {
                    let re = crate::tasks::outreach::js::regex(r"\b(not|never|bad|poor|rude|late|slow|worst|disappoint)", "i");
                    crate::tasks::outreach::js::test(&re, quote.get("text").and_then(Value::as_str).unwrap_or_default())
                }
            };
            let name = quote.get("author").and_then(Value::as_str).map(|a| a.split(sc::is_js_space).next().unwrap_or_default().to_string()).filter(|n| !n.is_empty());
            if unhappy {
                copy(
                    "Reply",
                    format!(
                        "{} you for telling us about this, and we're sorry it wasn't what you expected. We'd like to put it right: please get in touch with us directly so we can talk it through.",
                        match &name {
                            Some(n) => format!("{n}, thank"),
                            None => "Thank".into(),
                        }
                    ),
                )
            } else {
                copy(
                    "Reply",
                    format!(
                        "{}. We're really glad you took the time to share this, and we look forward to seeing you again.",
                        match &name {
                            Some(n) => format!("Thank you, {n}"),
                            None => "Thank you".into(),
                        }
                    ),
                )
            }
        }
        "offer_headline" => copy(sc::slice(&upper_first(topic), 80), format!("{}. Get in touch and we'll take it from there.", upper_first(topic))),
        _ => copy(
            sc::slice(&upper_first(topic), 80),
            if asked {
                format!("A question we hear a lot: “{topic_raw}” Ask us and we'll give you a straight answer, with no obligation.")
            } else {
                format!("{}: it's something we help {who} with every week at {me}. If it's on your mind, get in touch and we'll talk it through.", upper_first(topic))
            },
        ),
    }
}

/// What writeOne keeps between pieces: the reservation ran out, and how many were AI.
#[derive(Default)]
pub struct WriteState {
    pub no_credits: bool,
    pub ai: usize,
}

/// writeOne(): AI when available and it passes its checks, else the template.
pub async fn write_one(ctx: &ActionCtx, input: Value, state: &Mutex<WriteState>) -> Result<Value, StepError> {
    let no_credits = state.lock().unwrap().no_credits;
    let out = if no_credits {
        None
    } else {
        let r = ctx.call("copy.write", vec![input.clone()]).await?;
        tick().await;
        Some(r)
    };
    if let Some(o) = &out {
        if o["ok"] == true {
            state.lock().unwrap().ai += 1;
            return Ok(o["copy"].clone());
        }
        if o["credits"] == true {
            state.lock().unwrap().no_credits = true;
        }
    }
    Ok(template_copy(&input))
}

/// storyBody(): the framing, then the customer's exact words and how they asked to be named.
pub fn story_body(intro: &str, quote: &Value) -> String {
    format!("{}\n\n“{}”\n— {}", sc::trim(intro), sc::trim(sc::s(quote, "text")), sc::s(quote, "name"))
}

/// content.draft's channel list: distinct networks, in order.
fn channel_list(v: Option<&Value>) -> Value {
    let mut out: Vec<String> = vec![];
    for c in v.and_then(Value::as_array).into_iter().flatten() {
        if let Some(s) = c.as_str().filter(|s| SOCIAL_NETWORKS.contains(s)) {
            if !out.iter().any(|x| x == s) {
                out.push(s.into());
            }
        }
    }
    json!(out)
}

fn draft_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        obj(vec![
            ("from", line(o.get("from"), 40, "plan")),
            ("channels", channel_list(o.get("channels"))),
            ("link", url(o.get("link"))),
            ("max", count(o.get("max"), 0.0, CONTENT_POSTS + CONTENT_BLOGS, 4.0)),
        ])
    })
}

fn draft_estimate(p: &Value) -> Estimate {
    let max = sc::n(p, "max");
    let channels = sc::strings(p.get("channels"));
    let text = if max > 0.0 {
        format!(
            "Write {}{} and put them in the calendar",
            plural(max, "draft", "drafts"),
            if channels.is_empty() { String::new() } else { format!(" for {}", joined(&channels.iter().map(|c| network_label(c).to_string()).collect::<Vec<_>>())) }
        )
    } else {
        "Nothing to write".into()
    };
    let seconds = (max / limits::SECONDS_DRAFT_PARALLEL).ceil() * limits::SECONDS_DRAFT_EACH + limits::SECONDS_WRITE;
    Estimate::new(max * limits::DRAFT_CREDITS, max * limits::DRAFT_CREDITS, seconds, text).counts(json!({ "drafts": num(max) }))
}

fn draft_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let plan = ctx.output_of(sc::s(&p, "from"))?;
        let max = sc::n(&p, "max") as usize;
        let list: Vec<Value> = sc::arr(&plan, "items").iter().take(max).cloned().collect();
        let time_zone = plan.get("timeZone").cloned().unwrap_or(Value::Null);
        if list.is_empty() {
            return Ok(ActionResult::new(json!({ "contentIds": [], "social": [], "blogs": [], "ai": 0, "templates": 0 }), "Nothing to write."));
        }
        let connected: Vec<String> = ctx
            .call("content.channels", vec![])
            .await?
            .as_array()
            .map(|a| a.iter().filter(|c| c["status"] == "connected").map(|c| sc::s(c, "network").to_string()).collect())
            .unwrap_or_default();
        let wanted = sc::strings(p.get("channels"));
        let channels: Vec<String> = wanted.iter().filter(|c| connected.contains(c)).cloned().collect();
        let dropped: Vec<String> = wanted.iter().filter(|c| !connected.contains(c)).cloned().collect();
        if list.iter().any(|i| i["kind"] == "social") && channels.is_empty() {
            return Err("Connect a social account in Content first (LinkedIn, Facebook, X, Threads or Bluesky), then try again.".into());
        }
        let sender = ctx.call("sender", vec![]).await?;
        let link = sc::opt(&p, "link").map(String::from);
        let state = Mutex::new(WriteState::default());
        let done = Mutex::new(0usize);
        let skipped = Mutex::new(0usize);
        let total = list.len();
        let made = map_limit(list, limits::SECONDS_DRAFT_PARALLEL as usize, |item, _| {
            let (ctx, sender, channels, link, state, done, skipped) = (&ctx, &sender, &channels, &link, &state, &done, &skipped);
            async move {
                let item_kind = sc::s(&item, "kind").to_string();
                let quote = item.get("quote").filter(|q| q.is_object()).cloned();
                let kind = if item_kind == "blog" {
                    "blog"
                } else if quote.is_some() {
                    "story"
                } else {
                    "post"
                };
                let mut lens: Vec<f64> = if item_kind == "blog" { vec![4000.0] } else { channels.iter().map(|c| network_max(c)).collect() };
                lens.push(if kind == "blog" { 4000.0 } else { 1300.0 });
                let longest = lens.into_iter().fold(f64::INFINITY, f64::min);
                let input = json!({
                    "kind": kind,
                    "sender": sender,
                    "topic": sc::s(&item, "topic"),
                    "quote": quote.as_ref().map(|q| json!({ "text": q["text"], "author": null, "rating": q["rating"] })).unwrap_or(Value::Null),
                    "link": link,
                    "maxLength": num(if kind == "story" { 300.0 } else { longest.max(200.0) }),
                });
                let c = write_one(ctx, input, state).await?;
                let body = match &quote {
                    Some(q) => story_body(sc::s(&c, "body"), q),
                    None => sc::s(&c, "body").to_string(),
                };
                let mut channel_text = Map::new();
                let mut main = body.clone();
                let mut post_channels: Vec<String> = channels.clone();
                if item_kind == "social" && quote.is_some() {
                    post_channels = channels.iter().filter(|c| len16(&body) as f64 <= network_max(c)).cloned().collect();
                    if post_channels.is_empty() {
                        *skipped.lock().unwrap() += 1;
                    }
                    let with_link = match link {
                        Some(l) => format!("{body}\n\n{l}"),
                        None => body.clone(),
                    };
                    main = if post_channels.iter().all(|c| len16(&with_link) as f64 <= network_max(c)) { with_link.clone() } else { body.clone() };
                    for c in &post_channels {
                        if with_link != main && len16(&with_link) as f64 <= network_max(c) {
                            channel_text.insert(c.clone(), json!(with_link));
                        }
                    }
                } else if item_kind == "social" {
                    let widest = channels.iter().map(|c| network_max(c)).fold(f64::NEG_INFINITY, f64::max);
                    main = fit_text(&body, widest, link.as_deref());
                    for c in channels {
                        let t = fit_text(&body, network_max(c), link.as_deref());
                        if t != main {
                            channel_text.insert(c.clone(), json!(t));
                        }
                    }
                } else if let Some(l) = link {
                    main = format!("{body}\n\n{l}");
                }
                let title = [clean_text(c.get("title"), 120), clean_str(sc::s(&item, "topic"), 120)].into_iter().find(|t| !t.is_empty()).unwrap_or_else(|| "Post".into());
                let draft = json!({
                    "title": title,
                    "body": sc::slice(&main, 20000),
                    "kind": item_kind,
                    "channels": if item_kind == "social" { json!(post_channels) } else { json!([]) },
                    "channelText": channel_text,
                    "scheduledAt": item["at"],
                });
                let id = sc::s(&ctx.call("content.create", vec![draft]).await?, "id").to_string();
                tick().await;
                ctx.record(NewItem::new("content_item", id.clone(), sc::slice(&format!("{}: {title}", if item_kind == "blog" { "Blog draft" } else { "Post" }), 200)).link(format!("calendar/{id}"))).await?;
                tick().await;
                let d = {
                    let mut g = done.lock().unwrap();
                    *g += 1;
                    *g
                };
                ctx.progress(&format!("{d} of {total} written"), Some(d as f64 / total as f64 * 95.0));
                let live = item_kind == "social" && !post_channels.is_empty();
                Ok((id, item_kind, live))
            }
        })
        .await?;
        let (ai, no_credits) = {
            let s = state.lock().unwrap();
            (s.ai, s.no_credits)
        };
        let templates = made.len() - ai;
        let social: Vec<String> = made.iter().filter(|m| m.2).map(|m| m.0.clone()).collect();
        let blogs: Vec<String> = made.iter().filter(|m| m.1 == "blog").map(|m| m.0.clone()).collect();
        let skipped = *skipped.lock().unwrap();
        let parts = [
            format!("Put {} in your calendar{}.", plural(made.len() as f64, "draft", "drafts"), if time_zone.is_null() { " (times in UTC)" } else { "" }),
            if blogs.is_empty() {
                String::new()
            } else {
                format!("{} for your own website: climbOS can't publish blogs, so post {} there.", plural(blogs.len() as f64, "blog draft is", "blog drafts are"), if blogs.len() == 1 { "it" } else { "them" })
            },
            if templates > 0 {
                format!("{templates} {} written from a template{}; check {} before approving.", if templates == 1 { "was" } else { "were" }, if no_credits { " (the reserved credits ran out)" } else { "" }, if templates == 1 { "it" } else { "them" })
            } else {
                String::new()
            },
            if skipped > 0 {
                format!("{} too long for your networks, so {}: pick a channel in Content.", plural(skipped as f64, "story is", "stories are"), if skipped == 1 { "it stays a draft" } else { "they stay drafts" })
            } else {
                String::new()
            },
            if dropped.is_empty() {
                String::new()
            } else {
                format!(
                    "{} {} connected, so {} left out.",
                    joined(&dropped.iter().map(|c| network_label(c).to_string()).collect::<Vec<_>>()),
                    if dropped.len() == 1 { "isn't" } else { "aren't" },
                    if dropped.len() == 1 { "it was" } else { "they were" }
                )
            },
        ];
        let summary = parts.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
        let ids: Vec<String> = made.iter().map(|m| m.0.clone()).collect();
        Ok(ActionResult::new(json!({ "contentIds": ids, "social": social, "blogs": blogs, "ai": ai, "templates": templates }), summary))
    })
}

// ---------------------------------------------------------------- content.request_publish

fn publish_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| obj(vec![("from", line(o.get("from"), 40, "draft")), ("expected", count(o.get("expected"), 0.0, CONTENT_POSTS, 0.0))]))
}

fn publish_estimate(p: &Value) -> Estimate {
    let e = sc::n(p, "expected");
    let text = if e > 0.0 { format!("Send the {} to Approvals: nothing is posted until you approve", plural(e, "post", "posts")) } else { "Nothing to send for approval".into() };
    Estimate::new(0.0, 0.0, limits::SECONDS_WRITE, text).approval(e > 0.0)
}

fn publish_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let out = ctx.output_of(sc::s(&p, "from"))?;
        let ids: Vec<String> = sc::arr(&out, "social").iter().filter(|x| sc::is_uuid(x)).filter_map(|x| x.as_str().map(String::from)).collect();
        if ids.is_empty() {
            return Ok(ActionResult::new(json!({ "approvals": 0, "failed": 0 }), "No posts to send for approval."));
        }
        let mut approvals = 0;
        let mut problems: Vec<String> = vec![];
        for id in &ids {
            match ctx.call("content.requestPublish", vec![json!(id)]).await {
                Ok(_) => approvals += 1,
                Err(StepError::Failed(m)) => problems.push(m),
                Err(e) => return Err(e),
            }
        }
        if approvals == 0 && !problems.is_empty() {
            return Err(StepError::Failed(problems[0].clone()));
        }
        let summary = format!(
            "{} in Approvals. Edit any of them in Content first; nothing is posted until you approve.{}",
            plural(approvals as f64, "post waits", "posts wait"),
            if problems.is_empty() { String::new() } else { format!(" {} couldn't be sent: {}", problems.len(), problems[0]) }
        );
        Ok(ActionResult::new(json!({ "approvals": approvals, "failed": problems.len() }), summary))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "content.plan", parse: plan_parse, estimate: plan_estimate, run: plan_run },
    ActionDef { key: "content.draft", parse: draft_parse, estimate: draft_estimate, run: draft_run },
    ActionDef { key: "content.request_publish", parse: publish_parse, estimate: publish_estimate, run: publish_run },
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_and_labels() {
        let now = parse_ms("2026-11-30T12:00:00Z").unwrap();
        let s = post_slots(&SlotOpts { count: 3, weeks: 2, weekday: "tue", hour: 10, from: now, now, tz: Some("America/Chicago"), taken: &[] });
        assert_eq!(s, vec!["2026-12-01T16:00:00.000Z", "2026-12-03T16:00:00.000Z", "2026-12-08T16:00:00.000Z"]);
        assert_eq!(slot_label("2026-12-01T16:00:00.000Z", Some("America/Chicago")), "Tue 1 Dec, 10:00");
        assert_eq!(slot_label("2026-09-03T09:05:00Z", None), "Thu 3 Sept, 09:05");
        assert_eq!(questions_in(&["Hi there. How much does whitening cost? Thanks!".into()], 6), vec!["How much does whitening cost?"]);
        assert_eq!(fit_text("One two. Three four five six", 12.0, None), "One two.");
    }
}
