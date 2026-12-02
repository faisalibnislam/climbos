//! Time zones, sending windows and the gaps between sends: a port of packages/outreach/src/time.ts (adapted there from
//! Warmbly, Apache-2.0). Instants are Unix milliseconds. A zone's UTC offset comes from macOS's time zone files (jiff
//! reads /usr/share/zoneinfo, the data the window's Intl uses); everything else is arithmetic, as in TypeScript.

use crate::db::values::iso_from_unix_ms;

const DAY_MS: i64 = 86_400_000;

/// The zone's UTC offset in seconds at an instant, or None when the zone isn't known.
pub fn offset_seconds(tz: &str, ms: i64) -> Option<i64> {
    let zone = jiff::tz::TimeZone::get(tz).ok()?;
    let ts = jiff::Timestamp::from_millisecond(ms).ok()?;
    Some(zone.to_offset(ts).seconds() as i64)
}

/// `isTimeZone`: the IANA name is known.
pub fn is_zone(tz: &str) -> bool {
    !tz.is_empty() && jiff::tz::TimeZone::get(tz).is_ok()
}

/// ISO weekday (1 = Monday … 7 = Sunday), minute of the day, second and date of an instant in a zone.
#[derive(Debug, Clone, PartialEq)]
pub struct LocalParts {
    pub iso_day: i64,
    pub minute: i64,
    pub second: i64,
    pub ymd: String,
}

/// `localParts`: in the zone, or UTC when the zone is unknown.
pub fn local_parts(ms: i64, tz: Option<&str>) -> LocalParts {
    let off = tz.filter(|z| !z.is_empty()).and_then(|z| offset_seconds(z, ms)).unwrap_or(0);
    let local = ms + off * 1000;
    // Intl formats whole seconds: drop the milliseconds first.
    let secs = local.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // 1970-01-01 was a Thursday (ISO 4).
    let iso_day = (days + 3).rem_euclid(7) + 1;
    LocalParts { iso_day, minute: rem / 60, second: rem % 60, ymd: iso_from_unix_ms(days * DAY_MS)[..10].to_string() }
}

/// Days, hours and the zone they're in (minutes after midnight; the end is exclusive).
#[derive(Debug, Clone, PartialEq)]
pub struct SendWindow {
    pub days: Vec<i64>,
    pub start_minute: i64,
    pub end_minute: i64,
    pub time_zone: Option<String>,
}

/// `inWindow`.
pub fn in_window(ms: i64, w: &SendWindow) -> bool {
    let p = local_parts(ms, w.time_zone.as_deref());
    w.days.contains(&p.iso_day) && p.minute >= w.start_minute && p.minute < w.end_minute
}

/// `nextWindowOpen`: the first instant at or after `from` inside the window, or None when the window is empty.
pub fn next_window_open(from: i64, w: &SendWindow) -> Option<i64> {
    if w.days.is_empty() || w.end_minute <= w.start_minute {
        return None;
    }
    let mut t = from;
    for _ in 0..24 {
        let p = local_parts(t, w.time_zone.as_deref());
        if w.days.contains(&p.iso_day) && p.minute >= w.start_minute && p.minute < w.end_minute {
            return Some(t);
        }
        let add = if w.days.contains(&p.iso_day) && p.minute < w.start_minute { w.start_minute - p.minute } else { 1440 - p.minute + w.start_minute };
        t = t + add * 60_000 - p.second * 1000;
    }
    None
}

/// `nextOpenAll`: the first instant at or after `from` inside every window, or None when they never meet in two weeks.
pub fn next_open_all(from: i64, windows: &[SendWindow]) -> Option<i64> {
    let mut t = from;
    let limit = from + 14 * DAY_MS;
    let mut i = 0;
    while i < 64 && t <= limit {
        let mut moved = false;
        for w in windows {
            let n = next_window_open(t, w)?;
            if n > t {
                t = n;
                moved = true;
            }
        }
        if !moved {
            return Some(t);
        }
        i += 1;
    }
    None
}

/// `startOfLocalDay`: local midnight as an instant.
pub fn start_of_local_day(now: i64, tz: Option<&str>) -> i64 {
    let p = local_parts(now, tz);
    let t = now - (p.minute * 60 + p.second) * 1000 - now.rem_euclid(1000);
    let q = local_parts(t, tz);
    if q.minute == 0 {
        return t;
    }
    // A DST change earlier today: landed in yesterday's last hour, or an hour after midnight.
    if q.ymd != p.ymd {
        t + (1440 - q.minute) * 60_000
    } else {
        t - q.minute * 60_000
    }
}

/// `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `nextSendAfter`: the minimum gap plus a random extra, never on a round :00 second.
pub fn next_send_after(at: i64, min_gap_minutes: f64, random_gap_minutes: f64, rand: &mut dyn FnMut() -> f64) -> i64 {
    let base = min_gap_minutes.max(1.0) * 60.0;
    let extra = random_gap_minutes.max(0.0) * 60.0 * rand();
    let mut s = js_round(base + extra) as i64;
    if (at + s * 1000).div_euclid(1000).rem_euclid(60) == 0 {
        s += 1 + (rand() * 58.0).floor() as i64;
    }
    at + s * 1000
}

/// `jitterOpen`: 1 second to 20 minutes after a window opens.
pub fn jitter_open(open: i64, rand: &mut dyn FnMut() -> f64) -> i64 {
    open + (rand() * 20.0 * 60.0 + 1.0).floor() as i64 * 1000
}

/// Math.random's stand-in: a uniform number in [0, 1).
pub fn random() -> f64 {
    let b = uuid::Uuid::new_v4().into_bytes();
    let n = u64::from_le_bytes(b[..8].try_into().expect("8 bytes")) >> 11;
    n as f64 / (1u64 << 53) as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn window(v: &Value) -> SendWindow {
        SendWindow {
            days: v["days"].as_array().unwrap().iter().map(|d| d.as_i64().unwrap()).collect(),
            start_minute: v["startMinute"].as_i64().unwrap(),
            end_minute: v["endMinute"].as_i64().unwrap(),
            time_zone: v["timeZone"].as_str().map(String::from),
        }
    }

    fn iso(ms: Option<i64>) -> Value {
        ms.map(|m| json!(iso_from_unix_ms(m))).unwrap_or(Value::Null)
    }

    fn ms(v: &Value) -> i64 {
        v.as_str().unwrap().parse::<jiff::Timestamp>().unwrap().as_millisecond()
    }

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("../fixtures/outreach-send.json")).unwrap();
        for c in f["localParts"].as_array().unwrap() {
            let p = local_parts(ms(&c["in"][0]), c["in"][1].as_str());
            assert_eq!(json!({ "isoDay": p.iso_day, "minute": p.minute, "second": p.second, "ymd": p.ymd }), c["out"], "localParts {}", c["in"]);
        }
        for c in f["inWindow"].as_array().unwrap() {
            assert_eq!(json!(in_window(ms(&c["in"]["at"]), &window(&c["in"]["window"]))), c["out"], "inWindow {}", c["in"]);
        }
        for c in f["nextWindowOpen"].as_array().unwrap() {
            assert_eq!(iso(next_window_open(ms(&c["in"]["at"]), &window(&c["in"]["window"]))), c["out"], "nextWindowOpen {}", c["in"]);
        }
        for c in f["nextOpenAll"].as_array().unwrap() {
            let ws: Vec<SendWindow> = c["in"]["windows"].as_array().unwrap().iter().map(window).collect();
            assert_eq!(iso(next_open_all(ms(&c["in"]["at"]), &ws)), c["out"], "nextOpenAll {}", c["in"]);
        }
        for c in f["startOfLocalDay"].as_array().unwrap() {
            assert_eq!(iso(Some(start_of_local_day(ms(&c["in"][0]), c["in"][1].as_str()))), c["out"], "startOfLocalDay {}", c["in"]);
        }
        for c in f["nextSendAfter"].as_array().unwrap() {
            let i = &c["in"];
            let rands: Vec<f64> = i["rand"].as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
            let mut k = 0;
            let mut r = || {
                let x = rands[k % rands.len()];
                k += 1;
                x
            };
            let got = next_send_after(ms(&i["at"]), i["min"].as_f64().unwrap(), i["random"].as_f64().unwrap(), &mut r);
            assert_eq!(iso(Some(got)), c["out"], "nextSendAfter {}", c["in"]);
        }
        for c in f["isTimeZone"].as_array().unwrap() {
            assert_eq!(json!(is_zone(c["in"].as_str().unwrap_or(""))), c["out"], "isTimeZone {}", c["in"]);
        }
    }

    #[test]
    fn random_is_in_range() {
        for _ in 0..100 {
            let x = random();
            assert!((0.0..1.0).contains(&x));
        }
        let mut r = || 0.5;
        assert_eq!(jitter_open(0, &mut r), 601_000);
    }
}
