//! The outreach engine in Rust (apps/worker/src/outreach/*, docs/outreach.md): sending (`outreach_send`), reading mail
//! (`outreach_sync`), warm-up and the deliverability checks, with the pieces they need from @climbos/outreach,
//! @climbos/leads and @climbos/platform/mail.

pub mod calendar;
pub mod check;
pub mod content;
pub mod js;
pub mod mail;
pub mod mime;
pub mod ooo;
pub mod parse;
pub mod replies;
pub mod read;
pub mod ai;
pub mod inbound;
pub mod warmup;
pub mod deliver;
pub mod experiments;
pub mod health;
pub mod send;
pub mod time;
pub mod verify;

#[cfg(test)]
mod deliver_tests;
#[cfg(test)]
mod health_tests;
#[cfg(test)]
mod inbound_tests;
#[cfg(test)]
mod send_tests;

/// Wall-clock Unix milliseconds (`Date.now()`).
pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
