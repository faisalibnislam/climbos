//! Out-of-office replies pause the sequence until the person is back (docs/gaps-2026-12.md G22).
//!
//! `return_date` reads the date an away reply gives ("back on Monday 14 December", "until 14/12", "returning
//! December 14th", "out until 2026-12-14") relative to when it arrived. `resume_at` is the day after it, or 7 days
//! after the reply when no date can be read (or the date makes no sense: in the past, or more than 120 days away).

use std::sync::OnceLock;

use chrono::{DateTime, Datelike, Duration, NaiveDate, Utc, Weekday};
use regex::Regex;

const DAY_MS: i64 = 86_400_000;
/// When no return date can be read.
pub const FALLBACK_DAYS: i64 = 7;
/// A return date further away than this is taken as a misreading.
const MAX_DAYS: i64 = 120;

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

fn month_of(word: &str) -> Option<u32> {
    let w = word.to_lowercase();
    let w = if w.starts_with("sept") { "sep".to_string() } else { w };
    MONTHS.iter().position(|m| w.starts_with(m)).map(|i| i as u32 + 1)
}

fn weekday_of(word: &str) -> Option<Weekday> {
    let w = word.to_lowercase();
    [("mon", Weekday::Mon), ("tue", Weekday::Tue), ("wed", Weekday::Wed), ("thu", Weekday::Thu), ("fri", Weekday::Fri), ("sat", Weekday::Sat), ("sun", Weekday::Sun)]
        .iter()
        .find(|(p, _)| w.starts_with(p))
        .map(|(_, d)| *d)
}

/// The words that come right before a return date.
fn cue() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        Regex::new(r"(?i)\b(back(?:\s+in\s+(?:the\s+)?office)?(?:\s+on)?|return(?:ing)?(?:\s+to\s+(?:the\s+)?office)?(?:\s+on)?|until|till|through|thru|away\s+until|out\s+until|from)\b")
            .expect("valid")
    })
}

const MONTH_WORD: &str = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?";

fn day_month() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r"(?i)^\b(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?{MONTH_WORD}(?:,?\s+(\d{{4}}))?\b")).expect("valid"))
}

fn month_day() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r"(?i)^\b{MONTH_WORD}\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(\d{{4}}))?\b")).expect("valid"))
}

fn iso() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^\b(\d{4})-(\d{1,2})-(\d{1,2})\b").expect("valid"))
}

fn numeric() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"^\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b").expect("valid"))
}

fn weekday() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(r"(?i)^\b(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b").expect("valid"))
}

/// The dates the text right after a cue can mean (two for 12/10: day first, then month first); the year is the next
/// one that puts it on or after the reply's day.
fn dates_after(rest: &str, today: NaiveDate) -> Vec<NaiveDate> {
    let one = |d: Option<NaiveDate>| d.into_iter().collect::<Vec<_>>();
    let Some(c) = numeric().captures(strip(rest)) else { return one(date_after(rest, today)) };
    if weekday().is_match(strip(rest)) {
        return one(date_after(rest, today));
    }
    let (a, b): (u32, u32) = (c[1].parse().unwrap_or(0), c[2].parse().unwrap_or(0));
    let y: Option<i32> = c.get(3).and_then(|y| y.as_str().parse().ok());
    let mut out: Vec<NaiveDate> = one(year_for(y, b, a, today));
    if a <= 12 && b <= 12 && a != b {
        out.extend(year_for(y, a, b, today));
    } else if out.is_empty() {
        out.extend(year_for(y, a, b, today));
    }
    out
}

fn strip(rest: &str) -> &str {
    let skipped = Regex::new(r"(?i)^[\s,:]*(?:on\s+)?(?:the\s+)?").expect("valid");
    &rest[skipped.find(rest).map_or(0, |m| m.end())..]
}

fn year_for(y: Option<i32>, m: u32, d: u32, today: NaiveDate) -> Option<NaiveDate> {
    match y {
        Some(y) => NaiveDate::from_ymd_opt(if y < 100 { 2000 + y } else { y }, m, d),
        None => {
            let this = NaiveDate::from_ymd_opt(today.year(), m, d)?;
            if this + Duration::days(1) >= today { Some(this) } else { NaiveDate::from_ymd_opt(today.year() + 1, m, d) }
        }
    }
}

/// A date in the text right after a cue (day first for 12/10).
fn date_after(rest: &str, today: NaiveDate) -> Option<NaiveDate> {
    // Skip a weekday name and filler before the date itself ("Monday, 14 December", "on the 14th of").
    let skipped = Regex::new(r"(?i)^[\s,:]*(?:on\s+)?(?:the\s+)?").expect("valid");
    let mut s = &rest[skipped.find(rest).map_or(0, |m| m.end())..];
    let wd = weekday().captures(s).and_then(|c| weekday_of(&c[1]));
    if let Some(m) = weekday().find(s) {
        let after = &s[m.end()..];
        let filler = Regex::new(r"(?i)^[\s,]*(?:the\s+)?").expect("valid");
        let next = &after[filler.find(after).map_or(0, |f| f.end())..];
        if day_month().is_match(next) || month_day().is_match(next) || numeric().is_match(next) || iso().is_match(next) {
            s = next;
        } else if let Some(d) = wd {
            // Only a weekday: the next one after the reply's day.
            let mut day = today + Duration::days(1);
            while day.weekday() != d {
                day += Duration::days(1);
            }
            return Some(day);
        }
    }
    let with_year = |y: Option<i32>, m: u32, d: u32| -> Option<NaiveDate> {
        match y {
            Some(y) => NaiveDate::from_ymd_opt(if y < 100 { 2000 + y } else { y }, m, d),
            None => {
                let this = NaiveDate::from_ymd_opt(today.year(), m, d)?;
                if this + Duration::days(1) >= today { Some(this) } else { NaiveDate::from_ymd_opt(today.year() + 1, m, d) }
            }
        }
    };
    if let Some(c) = iso().captures(s) {
        return NaiveDate::from_ymd_opt(c[1].parse().ok()?, c[2].parse().ok()?, c[3].parse().ok()?);
    }
    if let Some(c) = day_month().captures(s) {
        return with_year(c.get(3).and_then(|y| y.as_str().parse().ok()), month_of(&c[2])?, c[1].parse().ok()?);
    }
    if let Some(c) = month_day().captures(s) {
        return with_year(c.get(3).and_then(|y| y.as_str().parse().ok()), month_of(&c[1])?, c[2].parse().ok()?);
    }
    if let Some(c) = numeric().captures(s) {
        let (a, b): (u32, u32) = (c[1].parse().ok()?, c[2].parse().ok()?);
        // Day first unless that can't be a date (most of climbOS's mail is UK and European).
        let (d, m) = if b > 12 && a <= 12 { (b, a) } else { (a, b) };
        return with_year(c.get(3).and_then(|y| y.as_str().parse().ok()), m, d);
    }
    None
}

/// The day the person says they're back, read from an away reply that arrived at `received_ms`.
pub fn return_date(text: &str, received_ms: i64) -> Option<NaiveDate> {
    let today = DateTime::<Utc>::from_timestamp_millis(received_ms)?.date_naive();
    let text: String = text.chars().take(4000).collect();
    for m in cue().find_iter(&text) {
        let rest: String = text[m.end()..].chars().take(60).collect();
        // "From 1 December until 14 December": a start, not a return.
        if m.as_str().eq_ignore_ascii_case("from") {
            continue;
        }
        if let Some(d) = dates_after(&rest, today).into_iter().find(|d| (0..=MAX_DAYS).contains(&(*d - today).num_days())) {
            return Some(d);
        }
    }
    None
}

/// When the next email may go after an away reply: the start of the day after the return date, or 7 days on.
pub fn resume_at(text: &str, received_ms: i64) -> (i64, Option<NaiveDate>) {
    match return_date(text, received_ms) {
        Some(d) => {
            let day_after = d + Duration::days(1);
            let ms = day_after.and_hms_opt(0, 0, 0).map(|t| t.and_utc().timestamp_millis()).unwrap_or(received_ms + FALLBACK_DAYS * DAY_MS);
            (ms.max(received_ms), Some(d))
        }
        None => (received_ms + FALLBACK_DAYS * DAY_MS, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tuesday 1 December 2026, 15:00 UTC.
    const NOW: i64 = 1_796_137_200_000;

    fn d(y: i32, m: u32, day: u32) -> Option<NaiveDate> {
        NaiveDate::from_ymd_opt(y, m, day)
    }

    #[test]
    fn reads_the_return_date_in_the_usual_forms() {
        assert_eq!(return_date("I'm out of the office and back on Monday 14 December.", NOW), d(2026, 12, 14));
        assert_eq!(return_date("Away until December 9th with limited access to email.", NOW), d(2026, 12, 9));
        assert_eq!(return_date("I am on leave until 14/12. For urgent matters call Sam.", NOW), d(2026, 12, 14));
        assert_eq!(return_date("Returning on 2026-12-18", NOW), d(2026, 12, 18));
        assert_eq!(return_date("Back in the office on the 3rd of January", NOW), d(2027, 1, 3));
        assert_eq!(return_date("I'm away until Friday.", NOW), d(2026, 12, 4));
        assert_eq!(return_date("Out from 1 December until 2027-04-12", NOW), None, "April is too far; 1 December is a start, not a return");
        assert_eq!(return_date("Out of office until 12/10.", NOW), d(2026, 12, 10), "12 October is past, so month first");
        assert_eq!(return_date("Out of office until 4/12.", NOW), d(2026, 12, 4), "day first");
        assert_eq!(return_date("On leave until 12/24/26", NOW), d(2026, 12, 24), "month first when the day can't be a month");
    }

    #[test]
    fn ignores_dates_that_make_no_sense() {
        assert_eq!(return_date("I'm out of the office.", NOW), None);
        assert_eq!(return_date("Back on 1 November 2026", NOW), None, "in the past");
        assert_eq!(return_date("On sabbatical until 1 September 2027", NOW), None, "too far away");
    }

    #[test]
    fn resumes_the_day_after_or_in_a_week() {
        let (ms, day) = resume_at("back on Monday 14 December", NOW);
        assert_eq!(day, d(2026, 12, 14));
        assert_eq!(ms, d(2026, 12, 15).unwrap().and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis());
        assert_eq!(resume_at("I'm out of the office.", NOW), (NOW + 7 * DAY_MS, None));
    }
}
