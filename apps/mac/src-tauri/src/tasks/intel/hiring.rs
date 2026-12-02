//! Reading a company's job board (packages/leads/src/hiring.ts findHiringJobs, fetchJobs, feedUrl, the 15
//! providers' parsers, robotsAllowed).
//! (intel2-E: not ported yet.)

use super::watch::{AtsBoard, HiringSummary, Job};
use crate::tasks::http::Http;

/// hiring.ts findHiringJobs: the first board that answers, its summary and roles; None when none did.
pub async fn find_hiring_jobs(_http: &dyn Http, _boards: &[AtsBoard]) -> Result<Option<(HiringSummary, Vec<Job>)>, String> {
    Err("Reading job boards isn't ported yet.".into())
}
