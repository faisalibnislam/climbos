// Who is asking, and what they may do. Every function that serves a person, an API key or an app goes through here.
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { fail, HOUR, MINUTE, normEmail, sha256 } from "./lib";
import { hasMacApp } from "./localMcp";
import { through } from "./doors";

type Ctx = QueryCtx | MutationCtx;
export type Role = Doc<"members">["role"];
export type Scope = Doc<"apiKeys">["scopes"][number];

async function session(ctx: Ctx, token: string) {
  const hash = await sha256(token);
  const s = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
  if (!s || s.expiresAt < Date.now()) fail("signed_out", "Sign in to continue.");
  const row = await ctx.db.get(s.user);
  if (!row) fail("signed_out", "Sign in to continue.");
  // The row learns who is on the staff list at sign-in. Someone taken off it since loses staff access now, not when their session ends.
  const user = { ...row, staff: row.staff && isStaff(row.email) };
  if (user.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");
  if (s.client === "mac" && !(await hasMacApp(ctx, user))) fail("signed_out", "The Mac app isn’t on for you.");
  return { session: s, user };
}

/** Someone part-way through signing in. Only the sign-in functions use this. */
export const anyStage = session;

/** Someone who is signed in, with every step their account asks for. */
export async function person(ctx: Ctx, token: string) {
  const found = await session(ctx, token);
  if (found.session.stage !== "full") fail("second_step", "Finish signing in first.");
  return found;
}

/** For changes that could lock someone out or cost money: they showed who they are in the last ten minutes, by signing in or once more. With two-factor on, that takes a code from the app. */
export async function proved(ctx: Ctx, token: string) {
  const found = await person(ctx, token);
  if ((found.session.provedAt ?? 0) < Date.now() - 10 * MINUTE) fail("prove", found.user.totp ? "Enter a code from your authenticator app." : "Confirm it’s you first.");
  return found;
}

// A team's roles, lowest first. A viewer reads and shares reports; a member also runs tests and spends credit;
// an admin manages people, roles below admin, branding and connections; the owner alone buys credit, hands over and deletes.
const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const atLeast = (role: Role, least: Role) => RANK[role] >= RANK[least];
export const VIEWER_NOTE = "Viewers can read reports but can’t start tests.";
const REFUSED: Record<Role, string> = {
  viewer: "That team doesn’t exist, or you aren’t in it.",
  member: `${VIEWER_NOTE} Ask an admin to make you a member.`,
  admin: "Only the owner or an admin can do this.",
  owner: "Only the team’s owner can do this.",
};

export async function membership(ctx: Ctx, user: Id<"users">, team: Id<"teams">) {
  return await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team).eq("user", user)).unique();
}

/**
 * A member of the team with at least this role. Someone outside it hears the same as for a team that doesn't exist.
 * The default turns viewers away, so anything that changes or spends must not lower it; reads pass "viewer".
 */
export async function member(ctx: Ctx, token: string, team: Id<"teams">, least: Role = "member") {
  const found = await person(ctx, token);
  return { ...found, ...(await roleIn(ctx, found.user, team, least)) };
}
export async function roleIn(ctx: Ctx, user: Doc<"users">, teamId: Id<"teams">, least: Role) {
  const [team, m] = [await ctx.db.get(teamId), await membership(ctx, user._id, teamId)];
  if (!team || team.deletedAt || !m) fail("not_found", "That team doesn’t exist, or you aren’t in it.");
  if (!atLeast(m.role, least)) fail("forbidden", REFUSED[least]);
  return { team, role: m.role };
}

/** A review or a draft goes on after its answer, and by then an app's hour can be over. So what finishes it still takes the token for this long. Nothing new gets that far: `keys.touch` turns an old token away at the door. */
export const FINISH = 6 * MINUTE;
/** A person, an API key or a connected app: whichever the token belongs to. A person needs `least`; by default viewers may read but not write. */
export async function caller(ctx: Ctx, token: string, teamId: Id<"teams"> | null, scope: Scope, least?: Role, /** How long past its end an app's token still counts. */ late = 0): Promise<{ team: Doc<"teams">; user?: Doc<"users">; program: boolean }> {
  if (token.startsWith("cos_") && !token.startsWith("cos_rq_")) {
    const hash = await sha256(token);
    const oauth = token.startsWith("cos_at_");
    const key = oauth ? null : await ctx.db.query("apiKeys").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    const grant = oauth ? await ctx.db.query("oauthGrants").withIndex("by_hash", (q) => q.eq("hash", hash)).unique() : null;
    const found = key ?? (grant && grant.kind === "access" && grant.expiresAt + late > Date.now() ? grant : null);
    if (!found) fail("signed_out", oauth ? "This connection has ended. Connect climbOS again." : "This API key isn’t valid.");
    const team = await ctx.db.get(found.team);
    if (!team || team.deletedAt || (teamId && teamId !== found.team)) fail("not_found", "That team doesn’t exist.");
    // An app let in for audit requests holds one connection and can do nothing else, whatever its row says. Without that connection it has nothing.
    const asks = grant !== null && (grant.intake !== undefined || grant.scopes.includes("requests:write")), intake = asks && grant.intake ? await ctx.db.get(grant.intake) : null;
    if (asks && (!intake?.app || intake.team !== grant.team)) fail("signed_out", "This connection has ended. Connect climbOS again.");
    await through(ctx, team, oauth && !asks ? "mcp" : "either");
    if (asks ? scope !== "requests:write" : !found.scopes.includes(scope)) fail("forbidden", `This needs the ${scope} permission.`);
    const owner = await ctx.db.get(grant ? grant.user : team.owner);
    if (!owner || owner.suspended) fail("suspended", "This account is suspended. Contact climbOS support.");
    const m = grant ? await membership(ctx, grant.user, found.team) : null;
    if (grant && !m) fail("forbidden", "You’re no longer in this team.");
    // Only an admin may let an app hand in audit requests, so it works while they are one.
    if (asks && m && !atLeast(m.role, "admin")) fail("forbidden", REFUSED.admin);
    // A connected app can do no more than its person: a viewer’s app only reads.
    if (m && !scope.endsWith(":read") && !atLeast(m.role, least ?? "member")) fail("forbidden", REFUSED[least ?? "member"]);
    return { team, user: grant ? owner : undefined, program: true };
  }
  // The pass of one audit request, which only the web server holds, for as long as it starts or reads that request's test.
  if (token.startsWith("cos_rq_")) {
    const hash = await sha256(token), ask = await ctx.db.query("asks").withIndex("by_pass", (q) => q.eq("pass", hash)).unique(), team = ask && (ask.passUntil ?? 0) > Date.now() ? await ctx.db.get(ask.team) : null;
    if (!team || team.deletedAt || !["runs:read", "runs:write", "branding:read"].includes(scope)) return fail("signed_out", "This request has ended.");
    return { team, program: true };
  }
  if (!teamId) fail("invalid", "Choose a team.");
  const m = await member(ctx, token, teamId, least ?? (scope.endsWith(":read") ? "viewer" : "member"));
  return { team: m.team, user: m.user, program: false };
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

const listed = (name: string) => (process.env[name] ?? "").split(",").map(normEmail).filter(Boolean);
/** Whether this address works for climbOS: STAFF_EMAILS, and nowhere else. */
export const isStaff = (email: string) => listed("STAFF_EMAILS").includes(normEmail(email));

/**
 * The platform owner: the product owner, above every other member of staff. Set by OWNER_EMAILS (comma separated);
 * without it, the first address in STAFF_EMAILS. Only they change the Anthropic key, the monthly limit, the models,
 * the live view, who pays, and give credit past STAFF_GRANT_MOST.
 */
export function isPlatformOwner(email: string) {
  return platformOwners().includes(normEmail(email));
}
export function platformOwners() {
  const listed = (name: string) => (process.env[name] ?? "").split(",").map(normEmail).filter(Boolean);
  return listed("OWNER_EMAILS").length ? listed("OWNER_EMAILS") : listed("STAFF_EMAILS").slice(0, 1);
}
export async function platformOwner(ctx: Ctx, token: string) {
  const found = await provedStaff(ctx, token);
  if (!isPlatformOwner(found.user.email)) fail("forbidden", "Only the platform owner can change this.");
  return found;
}
/** The platform owner, to look at what only they may see. Changes ask for a recent code too: `platformOwner`. */
export async function onlyOwner(ctx: Ctx, token: string) {
  const found = await staff(ctx, token);
  if (!isPlatformOwner(found.user.email)) fail("forbidden", "Only the platform owner can see this.");
  return found;
}
/** The most credits that staff other than the platform owner may give or take at once. */
export const STAFF_GRANT_MOST = 10_000;

/** Counts a try and refuses past the limit. */
export async function limit(ctx: MutationCtx, key: string, most: number, per: number, message = "Too many tries. Wait a few minutes, then try again.") {
  const now = Date.now();
  const row = await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  if (!row) await ctx.db.insert("limits", { key, count: 1, resetsAt: now + per });
  else if (row.resetsAt <= now) await ctx.db.patch(row._id, { count: 1, resetsAt: now + per });
  else if (row.count >= most) fail("slow_down", message);
  else await ctx.db.patch(row._id, { count: row.count + 1 });
}
/**
 * As `limit`, but over the 24 hours before now, whenever they began. Requests are counted by the hour, and this hour and all 24 before it
 * count, so no 24 hours can hold more than `most`. A request stops counting between 24 and 25 hours after it was made.
 */
export async function limitDay(ctx: MutationCtx, key: string, most: number, message: string) {
  const hour = Math.floor(Date.now() / HOUR), of = (h: number) => `${key}:${h}`;
  const rows = await ctx.db.query("limits").withIndex("by_key", (q) => q.gte("key", of(hour - 24)).lte("key", of(hour))).take(25), now = rows.find((r) => r.key === of(hour));
  if (rows.reduce((n, r) => n + r.count, 0) >= most) fail("slow_down", message);
  if (now) await ctx.db.patch(now._id, { count: now.count + 1 });
  else await ctx.db.insert("limits", { key: of(hour), count: 1, resetsAt: (hour + 25) * HOUR });
}

export async function note(ctx: MutationCtx, what: string, who: { team?: Id<"teams">; user?: Id<"users"> }) {
  await ctx.db.insert("audit", { what, at: Date.now(), ...who });
}
