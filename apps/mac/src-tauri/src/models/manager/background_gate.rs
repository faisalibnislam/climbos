//! When background model work may start on this Mac (src/engine/models/background-gate.ts): downloading recommended
//! models, staging updates, quality checks, and the smart-search value indexer (which loads e5). None of it may begin in
//! the first minutes after climbOS opens; after that this Mac's Background work setting decides (bgwork.rs).

/// Nothing starts in the first 10 minutes after launch.
pub const BACKGROUND_AFTER_LAUNCH_MS: i64 = 10 * 60_000;

use crate::bgwork::{Decision, Speed};

/// Why background model work waits now, or None when it may start: never in the first minutes after launch, then
/// whenever this Mac's Background work setting (bgwork.rs) is slower than `need`. Quality checks and the value indexer
/// need only `Slow` (they pace themselves); a model download, which can't be slowed, needs `Moderate`, so it waits
/// while the Mac is in use under "Keep my Mac fast".
pub fn background_wait(started_at: i64, now: i64, decision: Option<&Decision>, need: Speed) -> Option<String> {
    let since = now - started_at;
    if since < BACKGROUND_AFTER_LAUNCH_MS {
        let left = BACKGROUND_AFTER_LAUNCH_MS - since;
        return Some(format!("Waits {} min after climbOS opens", (left + 59_999) / 60_000));
    }
    let Some(d) = decision else { return Some("Waits until it can tell how busy the Mac is".into()) };
    if d.speed >= need {
        return None;
    }
    Some(match d.speed {
        Speed::Stopped => d.why.clone(),
        _ => format!("Waits while background work is slowed: {}", d.why.split_once(": ").map_or(d.why.as_str(), |x| x.1)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dec(speed: Speed, why: &str) -> Decision {
        Decision { speed, code: "x", why: why.into() }
    }

    #[test]
    fn waits_after_launch_then_follows_the_background_work_setting() {
        let full = dec(Speed::Full, "Full speed: idle and plugged in");
        assert_eq!(background_wait(0, 60_000, Some(&full), Speed::Slow).as_deref(), Some("Waits 9 min after climbOS opens"));
        assert_eq!(background_wait(0, 11 * 60_000, Some(&full), Speed::Moderate), None);
        // Slowed while the Mac is in use: indexing and quality checks go on slowly; a download waits.
        let slow = dec(Speed::Slow, "Slowed: you're using the Mac");
        assert_eq!(background_wait(0, 11 * 60_000, Some(&slow), Speed::Slow), None);
        assert_eq!(background_wait(0, 11 * 60_000, Some(&slow), Speed::Moderate).as_deref(), Some("Waits while background work is slowed: you're using the Mac"));
        assert_eq!(background_wait(0, 11 * 60_000, Some(&dec(Speed::Moderate, "Half speed")), Speed::Moderate), None);
        assert_eq!(background_wait(0, 11 * 60_000, Some(&dec(Speed::Stopped, "Paused by you")), Speed::Slow).as_deref(), Some("Paused by you"));
        assert_eq!(background_wait(0, 11 * 60_000, None, Speed::Slow).as_deref(), Some("Waits until it can tell how busy the Mac is"));
    }
}
