// Pins exactly which functions in public signed-in people (authenticated) and
// visitors (anon) may execute, with Supabase's default privileges emulated
// (tests/db.ts). A new function shows up here as a failure: grant it on
// purpose (and add it below) or keep it for the service role.
import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, freshDatabase } from "./db";

let db: PGlite;

const AUTHENTICATED = [
  "accept_invite", "account_deletion_blockers", "ad_campaign_hash_at", "ad_currency_ok", "assistant_clear_history", "assistant_record_action",
  "ad_special_categories_valid", "add_companies", "admin_add_platform_suppression",
  "admin_add_secret", "admin_add_sending_domain", "admin_adjust_credits", "admin_allow_signup", "admin_audit_log",
  "admin_create_api_key", "admin_create_webhook_endpoint", "admin_delete_webhook_endpoint",
  "admin_directory_create_dataset", "admin_directory_delete_dataset", "admin_directory_erase", "admin_directory_overview",
  "admin_directory_save_settings", "admin_directory_start_enrich", "admin_directory_start_import", "admin_directory_stop_job",
  "admin_get_settings", "admin_handle_demo_request", "admin_list_allowed_signups", "admin_list_demo_requests", "admin_list_secrets", "admin_list_users",
  "admin_list_workspaces", "admin_outreach_check_now", "admin_outreach_overview", "admin_overview",
  "admin_record_sending_domain", "admin_remove_ai_key", "admin_remove_allowed_signup",
  "admin_remove_platform_suppression", "admin_remove_sending_domain", "admin_revoke_api_key",
  "admin_rotate_secret", "admin_save_ai_key", "admin_save_pool_mailbox", "admin_secret_ciphertext",
  "admin_send_test_webhook", "admin_set_ai_daily_cap", "admin_set_outreach_limits",
  "admin_set_outreach_service", "admin_set_plan", "admin_set_secret_active", "admin_set_setting",
  "admin_set_user_suspended", "admin_set_webhook_endpoint_enabled", "admin_set_workspace_suspended",
  "admin_webhook_endpoint_secret", "admin_workspace_detail", "admin_workspace_setup", "ai_daily_cap",
  "ai_failed_run_cap", "ai_feature_cost", "ai_rejected_charge", "ai_used_today", "alert_feeds_valid", "apply_fit_scores",
  "begin_commerce_link", "can_claim_first_admin", "can_edit_workspace", "cancel_job_request", "cancel_outreach_batch", "cancel_profile_request",
  "charge_credits", "claim_first_admin", "clear_ad_launch_hold", "commerce_link_status", "company_name_key",
  "connection_provider_role", "connection_secret", "contacts_by_email", "contacts_not_suppressed",
  "content_goes_out", "content_media_info", "content_media_locked", "content_media_workspace",
  "content_publish_hash_with_alt", "content_text_for", "create_invite", "create_outreach_batch",
  "create_workspace", "credit_balance", "decide_approval", "delete_workspace", "directory_add_to_leads", "directory_company_matches", "directory_enabled",
  "directory_file_allowed", "directory_search", "directory_status", "disconnect_outreach_mailbox",
  "dismiss_duplicates", "duplicate_companies", "duplicate_contacts",
  "enqueue_job", "enrichment_paid_this_month", "erase_contact", "fact_totals", "fail_site_audit",
  "finish_site_audit", "follow_link", "get_published_page", "get_published_page_footer", "import_feedback",
  "import_lead_batch", "intent_hot_this_week", "import_leads", "import_people_rows", "is_free_mail", "is_platform_admin", "is_suppressed",
  "is_workspace_member", "is_workspace_owner", "journey_enrollment_counts", "landing_page_hash_v2",
  "landing_pages_overview", "mark_company_signals_seen", "mark_notifications_read", "merge_companies", "merge_contacts", "my_access_allowed", "my_editable_workspace_ids", "my_workspace_ids",
  "my_workspace_summaries", "normalize_domain", "outreach_batch_counts", "outreach_sending", "outreach_step_stats", "partner_balance", "pause_journey",
  "platform_admin_role", "platform_defaults", "record_company_signals", "record_connection_error", "record_page_view",
  "remember_workspace", "remove_suppression", "request_ad_budget_change", "request_ad_campaign_launch", "request_ad_pause",
  "request_ad_resume", "request_content_publish", "request_demo", "request_experiment_start", "request_journey_activation",
  "request_outreach_approval", "request_outreach_test_send", "request_page_publish", "resolve_outreach_send", "safe_destination", "save_advisor_answer", "save_alert_feeds",
  "save_connection", "save_intent_settings", "save_outreach_mailbox", "save_push_subscription", "search_workspace",
  "set_ad_spend_cap", "set_advisor_status", "set_my_notification_pref", "set_connection_settings", "set_contact_consent", "set_feedback_analysis", "set_market_mention_status", "set_tender_status", "tender_search",
  "set_plan_item_status", "shell_context", "start_site_audit", "stop_experiment", "stop_outreach_item", "suppression_is_durable",
  "touch_last_seen", "unpublish_page", "upsert_facts", "valid_api_scopes", "valid_experiment_variations",
  "valid_webhook_events", "web_search_usage_month", "workspace_is_active", "workspace_member_profiles", "workspace_rate_hit",
  "workspace_role_of",
  // Make it happen (20261130180000).
  "answer_playbook_run", "cancel_playbook_run", "create_playbook_run", "remove_outreach_item", "schedule_playbook_run",
  "set_outreach_item_message", "set_playbook_schedule", "start_playbook_run", "tick_playbook_step", "undo_playbook_run",
  "update_playbook_run",
  // Make it happen: Journeys (20261130230000).
  "enroll_journey_audience", "journey_audience_count",
  // Make it happen: landing page playbooks (20261130232000).
  "save_playbook_page_draft",
  // Make it happen on growth plan items: the item's recommendation row (20261224100000).
  "plan_item_recommendation",
  // Grow pages: totals in the database (20261201010000).
  "ad_campaign_days", "ad_campaign_totals", "partner_totals",
  // Leads pages: keyset pages, select all matching, list counts, the pipeline,
  // the atomic company delete and the cheap duplicates check (20261201020000).
  "add_companies_to_list", "company_ids_matching", "company_search", "contact_filter_counts", "contact_search", "delete_company", "has_duplicates",
  "lead_list_counts", "pipeline_board", "pipeline_totals",
  // Remove from Companies or a list, Restore and Undo; add_companies' restore of a removed business (20261226501000).
  "remove_companies", "restore_companies", "remove_from_list", "undo_company_removal", "companies_restore_listed",
  // Trash and Undo for deletes; exports that follow the page's filters (20261226510000, 20261226510100).
  "trash_put", "trash_companies", "trash_people", "contact_ids_matching", "trash_list", "trash_restore", "trash_delete_forever",
  "companies_export", "people_export",
  // People's "Select all N matching" for lists (20261226700000); an owner for imports (20261226700100).
  "add_matching_people_to_list", "remove_matching_people_from_list", "import_leads_with_owner",
  // Understand pages: experiment totals in SQL (20261201011000).
  "experiment_totals", "experiment_unit_totals",
  // Outreach engine (20261130260000 onwards).
  "add_outreach_people", "create_outreach_campaign", "outreach_mailbox_daily_max", "outreach_settings_problem",
  "remove_outreach_mailbox", "set_outreach_campaign_paused", "update_outreach_mailbox",
  "delete_outreach_label", "save_outreach_draft", "save_outreach_label", "send_outreach_reply", "set_outreach_thread_label",
  "update_outreach_thread", "outreach_unibox_counts",
  "outreach_warmup_stats", "set_outreach_warmup",
  "outreach_campaign_analytics", "outreach_overview", "run_outreach_domain_check", "start_outreach_placement_test", "start_manual_run",
  // Managed sending (20261206100000): what Mailboxes offers, lending pool mailboxes (Owners), staff's checklist.
  "outreach_managed_options", "use_managed_mailboxes", "admin_managed_sending",
  // One team, three roles (20261201060000).
  "is_team_admin", "is_team_owner", "remind_approvers", "team_add", "team_cancel_invite", "team_list", "team_remove",
  "team_role", "team_set_role", "team_transfer_ownership",
  // Staff only (each checks require_platform_admin).
  "admin_outreach_engine_overview", "admin_remove_seed_mailbox", "admin_save_seed_mailbox", "admin_set_outreach_blocklists",
  "admin_set_outreach_warmup", "admin_set_seed_mailbox",
  // Intelligence step 1 (20261202100000_intelligence.sql).
  "archive_intent_topic", "create_opportunity_task", "intel_overview", "intent_default_strength", "intent_search", "normalise_url", "opportunity_search", "save_intelligence_settings", "save_intent_topic", "set_opportunity_task_done", "set_signal_status", "signal_category", "signal_search", "signal_verification", "update_opportunity", "verification_confidence",
  // Intelligence step 3, website intent (20261203100000_site_intent.sql).
  "remove_workspace_site", "save_site_bands", "save_workspace_site", "site_click_id", "site_page_kinds", "site_signal_names", "site_summary", "site_visits",
  // Intelligence steps 4 and 5, monitoring, alerts and data sources (20261202500000-20261202502000).
  "admin_data_sources", "admin_set_mention_cap", "intent_signal_freshness", "save_monitoring_rules", "set_my_alert_prefs",
  // Intelligence leftovers: Data sources Run now, per-person alert types (20261204100000-20261204101000).
  "admin_run_source", "admin_source_runs", "set_my_alert_type",
  // Topic groups and look-alikes (20261205100000_topic_clusters.sql): editors switch look-alikes and pick example customers.
  "lookalike_seeds", "save_lookalike_settings", "set_lookalike_seed",
  // Business profile v2 (20261218100000).
  "save_business_profile",
  // 1.1.02: the daily limit on people added from a website's forms (20261207101000_site_form_cap.sql).
  "set_site_form_cap",
  // Technology filters (20261208100000_tech_filters.sql): the autocomplete's known technologies.
  "tech_names",
  // Undo for merges (20261220120000_merge_undo.sql).
  "undo_merge",
  // Unibox basics (20261226501000): attachments, search, bulk actions, new emails, forwards, a person's emails.
  "add_outreach_attachment", "bulk_label_outreach_threads", "bulk_update_outreach_threads", "contact_email_history", "discard_outreach_new_draft",
  "forward_outreach_message", "outreach_attachment_file", "outreach_thread_search", "remove_outreach_attachment", "save_outreach_new_draft", "send_outreach_email",
  // Campaign basics (20261226501100): duplicate, delete a draft, archive.
  "delete_outreach_campaign_draft", "duplicate_outreach_campaign", "set_outreach_campaign_archived",
  // People basics: edit a person, Never contact, Add person's duplicate check (20261226200000_person_basics.sql).
  "find_people", "person_contact_state", "set_person_never_contact", "update_person",
  // People lists and the tables' column choice (20261226400000_lists_and_tables.sql).
  "add_people_to_list", "lead_list_people_counts", "remove_people_from_list", "set_my_table_columns", "undo_people_list_removal",
  // Tasks, and logged calls and meetings (20261226500300_tasks_and_logged_calls.sql).
  "create_task", "update_task", "set_task_done", "delete_task", "log_interaction", "update_interaction", "delete_interaction",
  // Owners, tags and lead status (20261226600000_owners_tags_status.sql); the helpers are read by the lists' filters.
  "create_tag", "update_tag", "set_lead_status", "set_record_owner", "tag_records", "lead_marks_match", "lead_status_label", "member_name", "uuid_list",
  // Outreach and pipeline gaps (docs/gaps-2026-12.md): changes to a running campaign (20261227200000).
  "save_outreach_revision", "request_outreach_revision", "discard_outreach_revision",
  "save_pipeline_stages", "delete_pipeline_stage", "pipeline_report", "pipeline_stage_outcome",
];

const ANON = ["follow_link", "get_published_page", "get_published_page_footer", "record_page_view", "request_demo"];

const executable = async (role: string) =>
  (
    await db.query<{ name: string }>(
      `select distinct p.proname as name from pg_proc p
       where p.pronamespace = 'public'::regnamespace and has_function_privilege($1, p.oid, 'execute') order by 1`,
      [role],
    )
  ).rows.map((r) => r.name);

beforeAll(async () => {
  db = await freshDatabase();
});

describe("function grants", () => {
  it("lets signed-in people execute only the functions the app calls as them", async () => {
    expect(await executable("authenticated")).toEqual([...AUTHENTICATED].sort());
  });

  it("lets visitors execute only the public page and link functions", async () => {
    expect(await executable("anon")).toEqual([...ANON].sort());
  });

  it("grants nothing through PUBLIC and gives trigger functions no grants", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select p.proname as name from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and (exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0)
              or (p.prorettype = 'pg_catalog.trigger'::regtype and has_function_privilege('authenticated', p.oid, 'execute')))`,
    );
    expect(rows).toEqual([]);
  });

  it("lets the service role execute every function", async () => {
    const { rows } = await db.query<{ name: string }>(
      "select p.proname as name from pg_proc p where p.pronamespace = 'public'::regnamespace and not has_function_privilege('service_role', p.oid, 'execute')",
    );
    expect(rows).toEqual([]);
  });

  it("grants visitors no table or sequence", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select c.relname as name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'S')
         and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
              or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))`,
    );
    expect(rows).toEqual([]);
  });

  it("grants nothing by default to functions, tables and sequences created later", async () => {
    await db.exec(`
      create function public.zz_new_helper() returns int language sql as 'select 1';
      create table public.zz_new_table (id int);
    `);
    try {
      await expect(as(db, { role: "anon" }, (tx) => tx.query("select public.zz_new_helper()"))).rejects.toThrow(/permission denied/);
      await expect(as(db, { role: "authenticated" }, (tx) => tx.query("select public.zz_new_helper()"))).rejects.toThrow(/permission denied/);
      await expect(as(db, { role: "authenticated" }, (tx) => tx.query("select * from public.zz_new_table"))).rejects.toThrow(/permission denied/);
      await as(db, { role: "service_role" }, (tx) => tx.query("select public.zz_new_helper(), (select count(*) from public.zz_new_table)"));
    } finally {
      await db.exec("drop function public.zz_new_helper(); drop table public.zz_new_table;");
    }
  });
});
