import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { open } from "@/lib/secrets";
import type { Provider } from "@/app/admin/constants";

// Staff admin console data. Everything goes through SECURITY DEFINER functions
// in supabase/migrations/20261129050000_admin.sql, called with the signed-in
// person's own session; the database checks they are platform staff.

/** The Admin area is for the team's Owner and Admins (one team role, migration 20261201060000). */
export type AdminRole = "owner" | "admin";

/** The signed-in person's role when they may use the Admin area, or null (Members, people off the team). Cached for the request. */
export const adminRole = cache(async (): Promise<AdminRole | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_admin_role");
  if (error || !data) return null;
  return data === "owner" || data === "admin" ? data : null;
});

/** True when claim_first_admin() would succeed for the signed-in person. */
export const canClaimAdmin = cache(async (): Promise<boolean> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("can_claim_first_admin");
  return !error && data === true;
});

export type Overview = {
  users: number;
  users_new_7d: number;
  users_active_7d: number;
  users_suspended: number;
  workspaces: number;
  workspaces_new_7d: number;
  workspaces_suspended: number;
  plans: Record<string, number>;
  credits_granted: number;
  credits_granted_by_staff: number;
  credits_used: number;
  audits_run: number;
  leads_stored: number;
};

export type AdminUser = {
  id: string;
  email: string;
  full_name: string | null;
  created_at: string;
  last_seen_at: string | null;
  suspended_at: string | null;
  /** Their team role: "owner", "admin" or "member", or null when they aren't on the team. */
  admin_role: "owner" | "admin" | "member" | null;
  workspaces: { id: string; name: string; slug: string; role: string }[];
  total: number;
};

export type AdminWorkspace = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  plan_free_until: string | null;
  plan_note: string | null;
  created_at: string;
  suspended_at: string | null;
  member_count: number;
  credit_balance: number;
  owner_email: string | null;
  total: number;
};

export type WorkspaceDetail = Omit<AdminWorkspace, "member_count" | "owner_email" | "total"> & {
  members: { user_id: string; email: string | null; full_name: string | null; role: string; suspended_at: string | null; joined_at: string }[];
  ledger: { id: number; delta: number; reason: string; reference: string | null; created_at: string }[];
};

export type AdminSecret = {
  id: string;
  provider: string;
  label: string;
  last4: string;
  added_by_email: string | null;
  created_at: string;
  rotated_at: string | null;
  active: boolean;
};

export type PlatformSetting = { key: string; value: unknown; updated_by_email: string | null; updated_at: string };

export type AuditRow = {
  id: number;
  created_at: string;
  action: string;
  workspace_id: string | null;
  workspace_slug: string | null;
  actor_id: string | null;
  actor_email: string | null;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown>;
  platform: boolean;
};


async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const getOverview = () => call<Overview>("admin_overview");

export const listUsers = (q: string, limit: number, offset: number) =>
  call<AdminUser[]>("admin_list_users", { q: q || null, lim: limit, off: offset });

export const listWorkspaces = (q: string, limit: number, offset: number) =>
  call<AdminWorkspace[]>("admin_list_workspaces", { q: q || null, lim: limit, off: offset });

/** Cached for the request: the workspace layout and its tabs both read it. */
export const getWorkspace = cache((id: string) => call<WorkspaceDetail>("admin_workspace_detail", { ws: id }));

export const listSecrets = () => call<AdminSecret[]>("admin_list_secrets");

export const getSettings = () => call<PlatformSetting[]>("admin_get_settings");

/** Admin › Data sources: run records, this month's searches and spend, each workspace's mention cap. */
export const getDataSources = () => call<import("@/lib/data-sources").DataSourcesData>("admin_data_sources");
/** The latest run of each source task this week (Data sources' Run now). */
/** The team's paid finder limit, this month's spend and the latest paid calls (G1; Owner or Admin; Rust rpc). */
export const getPaidFinders = () => call<import("@/app/admin/sources/paid-finders").PaidFindersData>("climbos_paid_finders").catch(() => null);
export const getSourceRuns = () => call<import("@/lib/data-sources").SourceRun[]>("admin_source_runs");

export const auditLog = (f: { action?: string; workspace?: string; user?: string; before?: number | null; limit: number }) =>
  call<AuditRow[]>("admin_audit_log", {
    action_prefix: f.action || null,
    workspace_q: f.workspace || null,
    user_q: f.user || null,
    before_id: f.before ?? null,
    lim: f.limit,
  });

/**
 * The decrypted platform API key for a provider, for server code running in a
 * staff session. Never send the result to the browser. Each read is audited.
 */
export async function platformSecret(provider: Provider): Promise<string | null> {
  const sealed = await call<string | null>("admin_secret_ciphertext", { provider_in: provider });
  return sealed ? open(sealed) : null;
}

// ---------------------------------------------------------------------------
// Per-workspace setup (supabase/migrations/20261129290000_admin_scope.sql)
// ---------------------------------------------------------------------------

export type SetupApiKey = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_by_email: string | null;
};
export type SetupEndpoint = { id: string; url: string; description: string | null; events: string[]; enabled: boolean; created_at: string };
export type SetupDelivery = {
  id: string;
  endpoint_id: string;
  event_type: string;
  status: string;
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
};
export type SetupDnsRecord = { record?: string; name: string; type: string; value: string; priority?: number; status?: string };
export type SetupDomain = {
  id: string;
  domain: string;
  from_local: string;
  status: string;
  provider_id: string | null;
  records: SetupDnsRecord[];
  last_checked_at: string | null;
  verified_at: string | null;
  created_at: string;
};
export type SetupConnection = {
  id: string;
  provider: string;
  account_label: string | null;
  status: string;
  last_synced_at: string | null;
  last_error: string | null;
  updated_at: string;
  connected_by_email: string | null;
};
export type WorkspaceSetup = {
  api_keys: SetupApiKey[];
  webhook_endpoints: SetupEndpoint[];
  webhook_deliveries: SetupDelivery[];
  ai: {
    daily_credit_cap: number | null;
    cap: number;
    used_today: number;
    own_key: { provider: string; last4: string | null; status: string; updated_at: string } | null;
  };
  sending_domains: SetupDomain[];
  connections: SetupConnection[];
};

/** API keys, webhooks, AI, sending domains and connections for one workspace. Never includes secrets. */
export const getWorkspaceSetup = cache((id: string) => call<WorkspaceSetup>("admin_workspace_setup", { ws: id }));

export type PlatformDefaults = { journey_daily_cap: number; outreach_daily_max: number; quiet_hours_default: { start: number; end: number } };

// ---------------------------------------------------------------------------
// Invite-only access: demo requests and allowed emails (migration 20261129360000)
// ---------------------------------------------------------------------------

export type DemoStatus = "new" | "approved" | "declined";

export type DemoRequest = {
  id: string;
  name: string;
  email: string;
  company: string | null;
  website: string | null;
  message: string | null;
  status: DemoStatus;
  created_at: string;
  updated_at: string;
  handled_at: string | null;
  handled_by_email: string | null;
  has_account: boolean;
  total: number;
};

export const listDemoRequests = (status: DemoStatus | null, limit: number, offset: number) =>
  call<DemoRequest[]>("admin_list_demo_requests", { status_in: status, lim: limit, off: offset });

export type AllowedSignup = { email: string; note: string | null; added_by_email: string | null; created_at: string; has_account: boolean };

export const listAllowedSignups = () => call<AllowedSignup[]>("admin_list_allowed_signups");
