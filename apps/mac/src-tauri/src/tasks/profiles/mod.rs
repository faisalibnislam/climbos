//! Company profiles from websites and job posts (apps/worker/src/profiles.ts with @climbos/leads/profile: the job
//! `company_profile`) and suggestions for the business profile (business-profile-suggest.ts: `profile_suggest`).
//!
//! CONTRACT (native-enrich, 2026-12-03): `queue_profile`'s signature is fixed (enrichment calls it after a company is
//! enriched); branch native-enrich-profiles fills it and adds the rest.

use crate::db::DbError;
use crate::tasks::db::Tx;

/// profiles.ts `queueProfile(q, ws, companyId, { force })`: queues (or joins) a background `company_profile` request
/// unless the company has no website, its profile is fresh or one is already waiting; the request's id when queued.
pub async fn queue_profile(q: &Tx, ws: &str, company_id: &str, force: bool) -> Result<Option<String>, DbError> {
    let _ = (q, ws, company_id, force);
    Ok(None)
}
