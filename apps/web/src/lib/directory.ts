import "server-only";
import { createClient } from "@/lib/supabase/server";

// climbOS Directory (supabase/migrations/20261130140000_directory.sql). Every
// read goes through SECURITY DEFINER functions with the signed-in person's own
// session: customers see masked people outside the blocked regions, staff see
// the admin overview.

export type DirectoryHit = {
  person_id: number;
  full_name: string | null;
  job_title: string | null;
  company_name: string | null;
  company_domain: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  email_masked: string | null;
  has_email: boolean;
  has_phone: boolean;
  has_linkedin: boolean;
  email_status: "unverified" | "valid" | "risky" | "catch_all" | "invalid";
  /** Set when the workspace already has this person as a contact. */
  contact_id: string | null;
};

export type DirectoryFilters = {
  q?: string;
  company?: string;
  title?: string;
  city?: string;
  state?: string;
  country?: string;
  domain?: string;
};

export type DirectoryStatus = { enabled: boolean; monthly_cap: number | null; used_this_month: number };

export const DIRECTORY_PAGE = 25;

/** True unless staff turned the directory off. */
export async function directoryEnabled(): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("directory_enabled");
  return !error && data !== false;
}

export async function directoryStatus(ws: string): Promise<DirectoryStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("directory_status", { ws });
  return error ? null : (data as DirectoryStatus);
}

/** One page of results, and whether there are more after it. */
export async function searchDirectory(ws: string, f: DirectoryFilters, after: number | null): Promise<{ hits: DirectoryHit[]; more: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("directory_search", {
    ws,
    q: f.q || null,
    company_q: f.company || null,
    title_q: f.title || null,
    city_q: f.city || null,
    state_q: f.state || null,
    country_q: f.country || null,
    domain_q: f.domain || null,
    after_id: after,
    lim: DIRECTORY_PAGE + 1,
  });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as DirectoryHit[];
  return { hits: rows.slice(0, DIRECTORY_PAGE), more: rows.length > DIRECTORY_PAGE };
}

export type CompanyMatches = { domain: string | null; total: number; people: Omit<DirectoryHit, "company_domain" | "contact_id">[] };

export async function companyMatches(ws: string, company: string): Promise<CompanyMatches | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("directory_company_matches", { ws, company, lim: 10 });
  return error ? null : (data as CompanyMatches);
}

/** "Austin, TX, US". */
export function placeOf(p: { city: string | null; state: string | null; country: string | null }): string {
  return [p.city, p.state, p.country].filter(Boolean).join(", ");
}

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

export type AdminDataset = {
  id: string;
  name: string;
  source: string | null;
  licence: string | null;
  filename: string | null;
  file_bytes: number | null;
  has_file: boolean;
  status: "uploading" | "importing" | "ready" | "failed";
  keep_blocked: boolean;
  rows_read: number;
  rows_imported: number;
  rows_merged: number;
  rows_blocked: number;
  rows_invalid: number;
  rows_suppressed: number;
  error: string | null;
  created_at: string;
  imported_at: string | null;
  /** When the dataset's data was collected ("YYYY-MM-DD"; the Mac app), null when not set. */
  data_as_of?: string | null;
  created_by_email: string | null;
  /** The Mac app: false when an import of a very large file didn't keep its source rows (fix/import-disk-space). */
  source_rows_kept?: boolean | null;
  sourceRowsKept?: boolean | null;
};

export type AdminDirectoryJob = {
  id: string;
  /** directory_delete and directory_rebuild: the Mac app only (deleting a dataset and rebuilding merged records run as jobs there). */
  kind:
    | "directory_import"
    | "directory_enrich"
    | "directory_delete"
    | "directory_rebuild"
    | "directory_company_import"
    | "directory_bulk_decide"
    | "directory_ai_clean"
    | "directory_unmerge"
    | "directory_promote_extras"
    | "directory_match_recheck"
    | "directory_dup_ai"
    // Admin › Data's jobs share the Directory's queue and table (the Mac app).
    | `data_${string}`;
  dataset_id: string | null;
  dataset_name: string | null;
  payload: { max_people?: number; linkedin_budget?: number; recheck?: boolean; dataset_name?: string };
  status: "queued" | "running" | "done" | "failed";
  progress: Record<string, number | boolean | string | null>;
  error: string | null;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  requested_by_email: string | null;
};

export type DirectoryOverview = {
  datasets: AdminDataset[];
  jobs: AdminDirectoryJob[];
  totals: { people: number; available: number; blocked: number; invalid_email: number; enriched: number; with_phone: number; with_linkedin: number };
  reveals: { this_month: number; workspaces_this_month: number; all_time: number };
  settings: { enabled: boolean; monthly_cap: number | null };
  size_bytes: { people_table: number; people_indexes: number; total: number; database: number };
  /** The Mac app's merged companies (Plan 10.17); not in the web app. */
  companies?: number | null;
};

export async function directoryOverview(): Promise<DirectoryOverview> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_directory_overview");
  if (error) throw new Error(error.message);
  return data as DirectoryOverview;
}
