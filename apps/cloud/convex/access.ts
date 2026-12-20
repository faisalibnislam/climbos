// Who is asking, and what they may do. Every function that serves a person, an API key or an app goes through here.
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { fail, MINUTE, sha256 } from "./lib";

type Ctx = QueryCtx | MutationCtx;
export type Role = Doc<"members">["role"];
export type Scope = Doc<"apiKeys">["scopes"][number];

async function session(ctx: Ctx, token: string) {
  const hash = await sha256(token);
  const s = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
  if (!s || s.expiresAt < Date.now()) fail("signed_out", "Sign in to continue.");
  const user = await ctx.db.get(s.user);
  if (!user) fail("signed_out", "Sign in to continue.");
  if (user.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");
  if (s.client === "mac" && !user.staff) fail("signed_out", "The Mac app is only for climbOS admins.");
  return { session: s, user };
}

/** Someone part-way through signing in. Only the sign-in functions use this. */
export const anyStage = session;

/** Someone who has passed both steps. */
export async function person(ctx: Ctx, token: string) {
  const found = await session(ctx, token);
  if (found.session.stage !== "full") fail("second_step", "Finish signing in first.");
  return found;
}

/** For changes that could lock someone out or cost money: a code from the last ten minutes. */
export async function proved(ctx: Ctx, token: string) {
  const found = await person(ctx, token);
  if ((found.session.provedAt ?? 0) < Date.now() - 10 * MINUTE) fail("prove", "Enter a code from your authenticator app.");
  return found;
}

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

export async function membership(ctx: Ctx, user: Id<"users">, team: Id<"teams">) {
  return await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team).eq("user", user)).unique();
}

/** A member of the team with at least this role. Someone outside it hears the same as for a team that doesn't exist. */
export async function member(ctx: Ctx, token: string, team: Id<"teams">, least: Role = "member") {
  const found = await person(ctx, token);
  return { ...found, ...(await roleIn(ctx, found.user, team, least)) };
}
export async function roleIn(ctx: Ctx, user: Doc<"users">, teamId: Id<"teams">, least: Role) {
  const [team, m] = [await ctx.db.get(teamId), await membership(ctx, user._id, teamId)];
  if (!team || team.deletedAt || !m) fail("not_found", "That team doesn’t exist, or you aren’t in it.");
  if (RANK[m.role] < RANK[least]) fail("forbidden", least === "owner" ? "Only the team’s owner can do this." : "Only the owner or an admin can do this.");
  return { team, role: m.role };
}

/** A person, an API key or a connected app: whichever the token belongs to. */
export async function caller(ctx: Ctx, token: string, teamId: Id<"teams"> | null, /** Null for what any key may do. */ scope: Scope | null): Promise<{ team: Doc<"teams">; user?: Doc<"users">; program: boolean }> {
  if (token.startsWith("cos_")) {
    const hash = await sha256(token);
    const oauth = token.startsWith("cos_at_");
    const key = oauth ? null : await ctx.db.query("apiKeys").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    const grant = oauth ? await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique() : null;
    const found = key ?? (grant && grant.kind === "access" && grant.expiresAt > Date.now() ? grant : null);
    if (!found) fail("signed_out", oauth ? "This connection has ended. Connect climbOS again." : "This API key isn’t valid.");
    const team = await ctx.db.get(found.team);
    if (!team || team.deletedAt || (teamId && teamId !== found.team)) fail("not_found", "That team doesn’t exist.");
    if (scope && !found.scopes.includes(scope)) fail("forbidden", `This needs the ${scope} permission.`);
    const owner = await ctx.db.get(grant ? grant.user : team.owner);
    if (!owner || owner.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");
    if (grant && !(await membership(ctx, grant.user, found.team))) fail("forbidden", "You’re no longer in this team.");
    return { team, user: grant ? owner : undefined, program: true };
  }
  if (!teamId) fail("invalid", "Choose a team.");
  const m = await member(ctx, token, teamId);
  return { team: m.team, user: m.user, program: false };
}

/** Like `member`, also for an app its person allowed to control the workspace. Only for what a chat app may do: never keys, money, sign-in or deleting a team. */
export async function acting(ctx: Ctx, token: string, teamId: Id<"teams">, least: Role = "member", scope: Scope = "workspace:write") {
  if (!token.startsWith("cos_")) return await member(ctx, token, teamId, least);
  const found = await caller(ctx, token, teamId, scope);
  if (!found.user) fail("forbidden", "An API key can’t do this. Connect climbOS to the app instead.");
  return { user: found.user, ...(await roleIn(ctx, found.user, teamId, least)) };
}

export async function staff(ctx: Ctx, token: string) {
  const found = await person(ctx, token);
  if (!found.user.staff) fail("not_found", "Nothing here.");
  return found;
}
export async function provedStaff(ctx: Ctx, token: string) {
  await proved(ctx, token);
  return await staff(ctx, token);
}

/** Counts a try and refuses past the limit. */
export async function limit(ctx: MutationCtx, key: string, most: number, per: number, message = "Too many tries. Wait a few minutes, then try again.") {
  const now = Date.now();
  const row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if (!row) await ctx.db.insert("limits", { key, count: 1, resetsAt: now + per });
  else if (row.resetsAt <= now) await ctx.db.patch(row._id, { count: 1, resetsAt: now + per });
  else if (row.count >= most) fail("slow_down", message);
  else await ctx.db.patch(row._id, { count: row.count + 1 });
}

export async function note(ctx: MutationCtx, what: string, who: { team?: Id<"teams">; user?: Id<"users"> }) {
  await ctx.db.insert("audit", { what, at: Date.now(), ...who });
}
