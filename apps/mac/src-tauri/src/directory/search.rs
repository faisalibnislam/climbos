//! Search over the merged Directory (search.ts): climbos_directory_search, _add_matching, _suggest, and rpc.ts's
//! directory_search, directory_company_matches and directory_add_to_leads; the directory_add_matching job.

use serde_json::Value;

use super::types::RpcError;
use super::LocalDirectory;
use crate::api::Router;

pub fn register(_r: &mut Router) {}

/// Everyone a Find search matches (suppressed people left out), by id: "all matching" for Enrich (search.ts
/// matchingIds). `filters` is the search body without paging.
pub fn matching_ids(_dir: &LocalDirectory, _ws: &str, _filters: &Value, _max: usize) -> Result<Vec<i64>, RpcError> {
    Err(RpcError::bad("Search isn't ported yet."))
}
