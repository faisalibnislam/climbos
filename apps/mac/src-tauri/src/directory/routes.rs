//! The Directory's place in the app's API (crate::api): its job kinds on the Rust job runner and its RPC overrides.
//! Only what's ported and tested is registered; anything else still goes to the engine.

/// Called once from crate::api::register_all.
pub fn register(r: &mut crate::api::Router) {
    let _ = &r;
    // --- jobs (import, delete, promote, company import; lanes)
    super::jobs::register(r);
    // --- RPCs (search, the Directory's climbos_directory_* and admin_directory_* overrides, enrich, bulk, unmerge)
    super::rpc::register(r);
    // --- the AI clean-up (job, RPCs, schema, search overlay)
    super::ai_clean::register(r);
    // --- local AI for duplicate matching (switch, quality gate, the directory_dup_ai job)
    super::dup_ai::register(r);
    // --- company names from the company's website (climbos_directory_company_name, the cache table)
    super::company_names::register(r);
    super::saved_alerts::register(r);
}
