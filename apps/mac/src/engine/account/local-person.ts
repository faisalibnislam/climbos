import type { PGlite } from "@electric-sql/pglite";
import type { LocalAuth, LocalUser } from "../local-supabase/auth";
import { admitToTeam, type TeamRole } from "../team-roles";

// The signed-in Google person becomes this Mac's local person (the auth.users
// row the web app signs in as), with the team role the sign-in service gives
// them (Convex is the source of truth for roles). All of it runs as the
// engine's own connection (no auth.uid()), which the team_members guard
// trusts, because the engine owns this database.

type Db = Pick<PGlite, "query" | "transaction">;

/** climbos_local.settings key: the Google email this Mac's local person was linked to. */
const LINKED_KEY = "local_user_google";

async function setting(db: Db, key: string): Promise<string | null> {
  return (await db.query<{ value: string }>("select value from climbos_local.settings where key = $1", [key])).rows[0]?.value ?? null;
}

async function setSetting(db: Db, key: string, value: string): Promise<void> {
  await db.query("insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]);
}

/**
 * Finds or makes the local person for a Google account and puts them on the
 * team with `role`.
 *
 * A Mac set up before Google sign-in already has a local person (the one who
 * typed a name and email on first launch). The first Google sign-in on it
 * takes that person over: same row, same work, now with the Google email and
 * name, so the Owner's existing Mac keeps one Owner, not two. After that the
 * row stays linked to that Google account; someone else signing in on the
 * same Mac gets their own row.
 */
export async function linkLocalPerson(db: Db, auth: Pick<LocalAuth, "ensureUser">, current: LocalUser | null, google: { email: string; name: string | null; role: TeamRole }): Promise<LocalUser> {
  const email = google.email.trim().toLowerCase();
  const linkedTo = await setting(db, LINKED_KEY);
  const existing = (await db.query<{ id: string; full_name: string | null }>("select u.id, p.full_name from auth.users u left join public.profiles p on p.id = u.id where lower(u.email) = $1", [email])).rows[0];

  let user: LocalUser;
  if (existing) {
    user = { id: existing.id, email, name: existing.full_name || google.name || email };
  } else if (current && linkedTo === null) {
    // Take over the pre-Google local person: their row gets the Google email and name.
    const name = google.name || current.name || email;
    await db.transaction(async (tx) => {
      await tx.query("update auth.users set email = $2, raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', $3::text, 'name', $3::text) where id = $1", [current.id, email, name]);
      await tx.query("update public.profiles set email = $2, full_name = $3 where id = $1", [current.id, email, name]);
    });
    user = { id: current.id, email, name };
  } else {
    user = await auth.ensureUser(email, google.name || email);
  }
  await setSetting(db, LINKED_KEY, email);
  await setSetting(db, "local_user", JSON.stringify(user));
  await admitToTeam(db, user.id);
  await applyTeamRole(db, user.id, google.role);
  return user;
}

/**
 * Sets someone's local team role to what the sign-in service says. Making
 * someone Owner moves the old local Owner to Admin in the same transaction
 * (there's exactly one Owner). The one Owner can't be made Admin or Member
 * here; that would leave the team without one, so the role stays and false
 * is returned.
 */
export async function applyTeamRole(db: Db, userId: string, role: TeamRole): Promise<boolean> {
  const now = (await db.query<{ role: TeamRole }>("select role from public.team_members where user_id = $1", [userId])).rows[0]?.role;
  if (now === role) return true;
  try {
    await db.transaction(async (tx) => {
      if (role === "owner") await tx.query("update public.team_members set role = 'admin' where role = 'owner' and user_id <> $1", [userId]);
      await tx.query("insert into public.team_members (user_id, role, added_by) values ($1, $2, $1) on conflict (user_id) do update set role = excluded.role", [userId, role]);
    });
    return true;
  } catch (e) {
    process.stderr.write(`[account] kept the local team role ${now ?? "none"} (wanted ${role}): ${e instanceof Error ? e.message : String(e)}\n`);
    return false;
  }
}

/**
 * Brings local team roles in line with the sign-in service's team list:
 * Admins and Members whose role differs locally. The Owner is only ever set
 * by their own sign-in. People missing from the list are left alone here
 * (they may predate Google sign-in); removing someone in Settings › Team
 * takes them off the local team too, and they can't sign in again.
 */
export async function reconcileTeamRoles(db: Db, people: { email: string; role: TeamRole }[]): Promise<void> {
  const local = await db.query<{ user_id: string; email: string; role: TeamRole }>(
    "select t.user_id, lower(u.email) as email, t.role from public.team_members t join auth.users u on u.id = t.user_id",
  );
  const listed = new Map(people.map((p) => [p.email.toLowerCase(), p.role]));
  for (const row of local.rows) {
    const want = listed.get(row.email);
    if (row.role === "owner" || want === "owner") continue;
    if (want && want !== row.role) await applyTeamRole(db, row.user_id, want);
  }
}

/** Takes someone off the local team (never the Owner). Their work stays. */
export async function removeFromLocalTeam(db: Db, email: string): Promise<void> {
  await db.query("delete from public.team_members t using auth.users u where u.id = t.user_id and lower(u.email) = lower($1) and t.role <> 'owner'", [email]);
}

/** Changes one person's local role by email, when they're on this Mac's copy of the team. */
export async function setLocalRoleByEmail(db: Db, email: string, role: TeamRole): Promise<void> {
  const r = await db.query<{ id: string }>("select id from auth.users where lower(email) = lower($1)", [email]);
  const id = r.rows[0]?.id;
  if (id && (await db.query("select 1 from public.team_members where user_id = $1", [id])).rows.length) await applyTeamRole(db, id, role);
}
