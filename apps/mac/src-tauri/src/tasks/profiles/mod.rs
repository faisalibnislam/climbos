//! Company profiles from websites (apps/worker/src/profiles.ts with @climbos/leads/profile: the job
//! `company_profile`) and suggestions for the team's own business profile (business-profile-suggest.ts with
//! @climbos/leads/business-profile suggest.ts and types.ts: the job `profile_suggest`).
//!
//! Both read websites through the polite crawler (intel/leads_http.rs) and the one page-text step
//! (tasks/leads/text.rs); a profile page's title, description, links and address come from tasks/leads/page_facts.rs.

use crate::db::DbError;
use crate::tasks::db::Tx;

pub mod clean;
pub mod company;
pub mod evidence;
pub mod models;
pub mod pages;
pub mod profile;
pub mod rules;
pub mod suggest;
pub mod suggest_task;
pub mod types;
pub mod words;

#[cfg(test)]
mod parity;
#[cfg(test)]
mod tests;

pub use company::company_profile;
pub use suggest_task::profile_suggest;

/// profiles.ts `queueProfile(q, ws, companyId, { force })`: queues (or joins) a background `company_profile` request
/// unless the company has no website, its profile is fresh or one is already waiting; the request's id when queued.
pub async fn queue_profile(q: &Tx, ws: &str, company_id: &str, force: bool) -> Result<Option<String>, DbError> {
    company::queue(q, ws, company_id, force).await
}
