//! When background model work may start on this Mac (src/engine/models/background-gate.ts): downloading recommended
//! models, staging updates, and the smart-search value indexer (which loads e5). None of it may begin in the first
//! minutes after climbOS opens, while someone is using the Mac, or on battery: it costs memory and battery the person
//! is waiting on.

/// Nothing starts in the first 10 minutes after launch.
pub const BACKGROUND_AFTER_LAUNCH_MS: i64 = 10 * 60_000;
/// The Mac counts as idle after 5 minutes without keyboard, mouse or trackpad input.
pub const BACKGROUND_IDLE_MS: u64 = 5 * 60_000;

/// What the idle monitor (compute.rs) reads: input idle time and power, each None when it can't be read.
#[derive(Clone, Copy, Debug, Default)]
pub struct Reading {
    pub hid_idle_ms: Option<u64>,
    pub on_battery: Option<bool>,
}

/// Why background model work waits now, or None when it may start. Unknown idle time or power counts as "wait".
pub fn background_model_wait(started_at: i64, now: i64, reading: Option<Reading>) -> Option<String> {
    let since = now - started_at;
    if since < BACKGROUND_AFTER_LAUNCH_MS {
        let left = BACKGROUND_AFTER_LAUNCH_MS - since;
        return Some(format!("Waits {} min after climbOS opens", (left + 59_999) / 60_000));
    }
    let Some(r) = reading else { return Some("Waits until it can tell the Mac is plugged in".into()) };
    match r.on_battery {
        None => return Some("Waits until it can tell the Mac is plugged in".into()),
        Some(true) => return Some("Waits for power (background downloads and indexing pause on battery)".into()),
        Some(false) => {}
    }
    match r.hid_idle_ms {
        None => Some("Waits until it can tell the Mac is idle".into()),
        Some(ms) if ms < BACKGROUND_IDLE_MS => Some("Waits until the Mac has been idle for 5 minutes".into()),
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // src/engine/models/background-gate.test.ts
    #[test]
    fn waits_after_launch_while_in_use_and_on_battery() {
        let idle = Some(Reading { hid_idle_ms: Some(6 * 60_000), on_battery: Some(false) });
        assert_eq!(background_model_wait(0, 60_000, idle).as_deref(), Some("Waits 9 min after climbOS opens"));
        assert_eq!(background_model_wait(0, 11 * 60_000, idle), None);
        assert_eq!(background_model_wait(0, 11 * 60_000, Some(Reading { hid_idle_ms: Some(60_000), on_battery: Some(false) })).as_deref(), Some("Waits until the Mac has been idle for 5 minutes"));
        assert_eq!(background_model_wait(0, 11 * 60_000, Some(Reading { hid_idle_ms: Some(6 * 60_000), on_battery: Some(true) })).as_deref(), Some("Waits for power (background downloads and indexing pause on battery)"));
        assert_eq!(background_model_wait(0, 11 * 60_000, None).as_deref(), Some("Waits until it can tell the Mac is plugged in"));
        assert_eq!(background_model_wait(0, 11 * 60_000, Some(Reading { hid_idle_ms: None, on_battery: Some(false) })).as_deref(), Some("Waits until it can tell the Mac is idle"));
    }
}
