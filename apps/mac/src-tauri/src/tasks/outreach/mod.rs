//! The outreach engine's sending side in Rust (apps/worker/src/outreach/*, docs/outreach.md): `outreach_send`, with
//! the pieces it needs from @climbos/outreach, @climbos/leads and @climbos/platform/mail. Reading mail (outreach_sync,
//! warm-up, seeds, placement tests, DMARC reports) waits for a MIME parser.

pub mod check;
pub mod content;
pub mod js;
pub mod mail;
pub mod mime;
pub mod parse;
pub mod send;
pub mod time;
pub mod verify;

#[cfg(test)]
mod send_tests;

/// Wall-clock Unix milliseconds (`Date.now()`).
pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
