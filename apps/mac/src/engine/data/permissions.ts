import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller } from "../local-supabase/rest";

// Who may manage data (docs/Plan.md 10.20): Owners and Admins do everything
// in Admin › Data except emptying the trash early and wiping the whole
// directory, which only Owners do; Members search but don't manage.
//
// THE ONE PLACE these rules are mapped to today's roles. Today: a platform
// owner (platform_admins.role = 'owner') is an Owner and platform support
// staff are Admins. When team-wide Owner/Admin/Member roles land (branch
// mac/team-roles), change dataRole() only; every data RPC and job goes
// through it.

export type DataRole = "owner" | "admin";

/** The caller's data role, or null when they may not manage data. */
export async function dataRole(pg: LocalPg, caller: RpcCaller): Promise<DataRole | null> {
  if (caller.role !== "authenticated" || !caller.claims.sub) return null;
  const r = await pg.as("authenticated", caller.claims, (tx) => tx.query<{ role: string | null }>("select public.platform_admin_role() as role"));
  const role = r.rows[0]?.role ?? null;
  if (role === "owner") return "owner";
  if (role === "support" || role === "admin") return "admin";
  return null;
}

/** Owners and Admins: everything in Admin › Data except the Owner-only actions. */
export async function canManageData(pg: LocalPg, caller: RpcCaller): Promise<boolean> {
  return (await dataRole(pg, caller)) !== null;
}

/** Owners only: emptying the trash early, wiping the whole directory. */
export async function isDataOwner(pg: LocalPg, caller: RpcCaller): Promise<boolean> {
  return (await dataRole(pg, caller)) === "owner";
}

/** Throws a 403 unless the caller may manage data (an Owner when `owner`); returns their user id and role. */
export async function requireDataManager(pg: LocalPg, caller: RpcCaller, opts: { owner?: boolean } = {}): Promise<{ userId: string; role: DataRole }> {
  const role = await dataRole(pg, caller);
  if (!role) throw new RestError(403, "42501", "Only Owners and Admins can manage data.");
  if (opts.owner && role !== "owner") throw new RestError(403, "42501", "Only Owners can do this.");
  return { userId: caller.claims.sub!, role };
}
