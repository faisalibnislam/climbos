import type { LocalPg } from "../local-supabase/pg";
import { RestError, type RpcCaller } from "../local-supabase/rest";

// Who may manage data (docs/Plan.md 10.20): the team's Owner and Admins do
// everything in Admin › Data; only the Owner empties the trash early or does
// anything that removes the whole team's data (restoring the whole directory
// to a snapshot); Members search but don't manage.
//
// The one place these rules are mapped to roles: the team-wide role from
// public.team_role() (supabase/migrations/20261201060000_team_roles.sql).

export type DataRole = "owner" | "admin";

/** The caller's data role, or null when they may not manage data. */
export async function dataRole(pg: LocalPg, caller: RpcCaller): Promise<DataRole | null> {
  if (caller.role !== "authenticated" || !caller.claims.sub) return null;
  const r = await pg.as("authenticated", caller.claims, (tx) => tx.query<{ role: string | null }>("select public.team_role() as role"));
  const role = r.rows[0]?.role ?? null;
  if (role === "owner") return "owner";
  if (role === "admin") return "admin";
  return null;
}

/** Owners and Admins: everything in Admin › Data except the Owner-only actions. */
export async function canManageData(pg: LocalPg, caller: RpcCaller): Promise<boolean> {
  return (await dataRole(pg, caller)) !== null;
}

/** The Owner only: emptying the trash early, restoring (and so replacing) the whole directory. */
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
