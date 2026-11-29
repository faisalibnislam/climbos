import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { open } from "@/lib/secrets";
import type { Provider } from "@/app/admin/constants";

// Staff admin console data. Everything goes through SECURITY DEFINER functions
// in supabase/migrations/20261129050000_admin.sql, called with the signed-in
// person's own session; the database checks they are platform staff.

export type AdminRole = "owner" | "support";

/** The signed-in person's platform role, or null. Cached for the request. */
export const adminRole = cache(async (): Promise<AdminRole | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_admin_role");
  if (error || !data) return null;
  return data === "owner" || data === "support" ? data : null;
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
  admin_role: AdminRole | null;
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

export type PlatformAdmin = { user_id: string; email: string | null; full_name: string | null; role: AdminRole; added_by_email: string | null; created_at: string };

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

export const getWorkspace = (id: string) => call<WorkspaceDetail>("admin_workspace_detail", { ws: id });

export const listSecrets = () => call<AdminSecret[]>("admin_list_secrets");

export const getSettings = () => call<PlatformSetting[]>("admin_get_settings");

export const listAdmins = () => call<PlatformAdmin[]>("admin_list_admins");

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
