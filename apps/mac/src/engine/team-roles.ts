import type { PGlite } from "@electric-sql/pglite";

// One team, three roles (supabase/migrations/20261201060000_team_roles.sql):
// Owner, Admin, Member, team-wide across every workspace and the Admin area.

export type TeamRole = "owner" | "admin" | "member";

/**
 * Puts the person who signed in on this Mac on the team and returns their
 * role: the first person on a brand-new database becomes Owner; later people
 * get the role an Owner or Admin added their email with, else Member, until
 * an Owner or Admin changes it in Settings › Team. Someone already on the
 * team keeps their role.
 */
export async function admitToTeam(db: Pick<PGlite, "query">, userId: string): Promise<TeamRole> {
  const r = await db.query<{ role: TeamRole }>("select public.team_admit($1::uuid) as role", [userId]);
  return r.rows[0]!.role;
}

/** True when the signed-in person (in a transaction run as them) is the Owner or an Admin. */
export const IS_TEAM_ADMIN_SQL = "select public.is_team_admin() as ok";
