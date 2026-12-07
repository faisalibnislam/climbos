import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { role } from "./schema";

// Internal functions behind the HTTP routes (http.ts). Nothing here is public:
// the Mac app reaches it only through those routes.

const TEN_MINUTES = 10 * 60 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;

async function personByEmail(ctx: QueryCtx, email: string) {
  return ctx.db
    .query("people")
    .withIndex("by_email", (q) => q.eq("email", email))
    .unique();
}

const ownerEmail = () => (process.env.OWNER_EMAIL ?? "").trim().toLowerCase();

/** People in the order Settings › Team lists them: the Owner, then Admins, then Members, each by email. */
const ORDER = { owner: 0, admin: 1, member: 2 } as const;

export const createLogin = internalMutation({
  args: { nonce: v.string(), macState: v.string(), port: v.number(), challenge: v.string() },
  handler: async (ctx, a) => {
    await ctx.db.insert("logins", { ...a, createdAt: Date.now() });
  },
});

/** The login a Google callback belongs to; used once. */
export const takeLogin = internalMutation({
  args: { nonce: v.string() },
  handler: async (ctx, { nonce }) => {
    const row = await ctx.db
      .query("logins")
      .withIndex("by_nonce", (q) => q.eq("nonce", nonce))
      .unique();
    if (!row) return null;
    await ctx.db.delete(row._id);
    if (Date.now() - row.createdAt > TEN_MINUTES) return null;
    return { macState: row.macState, port: row.port, challenge: row.challenge };
  },
});

export const createTicket = internalMutation({
  args: { ticketHash: v.string(), challenge: v.string(), email: v.string(), sub: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await ctx.db.insert("tickets", { ...a, createdAt: Date.now(), used: false });
  },
});

/**
 * The Mac collects its ticket with the PKCE verifier's hash. Then: the Owner
 * (OWNER_EMAIL) is added the first time they sign in, only while nobody holds the Owner role (after a hand-over the
 * stored roles decide); anyone else must be
 * invited and not removed. Invited people become active. Returns a session.
 */
export const redeem = internalMutation({
  args: { ticketHash: v.string(), challenge: v.string(), tokenHash: v.string(), deviceId: v.string(), deviceName: v.string() },
  handler: async (ctx, a) => {
    const t = await ctx.db
      .query("tickets")
      .withIndex("by_hash", (q) => q.eq("ticketHash", a.ticketHash))
      .unique();
    if (!t || t.used || t.challenge !== a.challenge || Date.now() - t.createdAt > FIVE_MINUTES) return { status: "expired" as const };
    await ctx.db.patch(t._id, { used: true });

    let person = await personByEmail(ctx, t.email);
    if (!person && t.email === ownerEmail() && !(await ctx.db.query("people").collect()).some((x) => x.role === "owner" && x.status !== "removed")) {
      const id = await ctx.db.insert("people", { email: t.email, role: "owner", status: "invited", invitedAt: Date.now() });
      person = await ctx.db.get(id);
    }
    if (!person || person.status === "removed") return { status: "not_invited" as const, email: t.email };

    const now = Date.now();
    await ctx.db.patch(person._id, {
      status: "active",
      googleSub: t.sub,
      ...(t.name ? { name: t.name } : {}),
      ...(person.joinedAt ? {} : { joinedAt: now }),
    });
    await ctx.db.insert("sessions", { tokenHash: a.tokenHash, email: t.email, deviceId: a.deviceId, deviceName: a.deviceName, createdAt: now, lastSeenAt: now });
    const team = await ctx.db.query("team").first();
    return { status: "ok" as const, email: t.email, name: t.name ?? person.name ?? null, role: person.role, sealedTeam: team?.bundle ?? null };
  },
});

/** The person behind a session token, if the session and the person are still good. */
export const whoIs = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const s = await ctx.db
      .query("sessions")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (!s || s.revokedAt) return null;
    const p = await personByEmail(ctx, s.email);
    if (!p || p.status !== "active") return null;
    return { sessionId: s._id, email: p.email, role: p.role, name: p.name ?? null };
  },
});

export const touch = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const s = await ctx.db
      .query("sessions")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (s && Date.now() - s.lastSeenAt > 60_000) await ctx.db.patch(s._id, { lastSeenAt: Date.now() });
  },
});

export const signOut = internalMutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, { tokenHash }) => {
    const s = await ctx.db
      .query("sessions")
      .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (s && !s.revokedAt) await ctx.db.patch(s._id, { revokedAt: Date.now() });
  },
});

export const list = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("people").collect();
    return rows
      .filter((p) => p.status !== "removed")
      .sort((a, b) => ORDER[a.role] - ORDER[b.role] || a.email.localeCompare(b.email))
      .map((p) => ({ email: p.email, role: p.role, status: p.status, name: p.name ?? null, invitedAt: p.invitedAt, joinedAt: p.joinedAt ?? null }));
  },
});

async function revokeAll(ctx: MutationCtx, email: string) {
  const sessions = await ctx.db
    .query("sessions")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  for (const s of sessions) if (!s.revokedAt) await ctx.db.patch(s._id, { revokedAt: Date.now() });
}

type Actor = { email: string; role: "owner" | "admin" | "member" };
const canManage = (actor: Actor) => actor.role === "owner" || actor.role === "admin";

/** Owner and Admins invite as Admin or Member. Re-inviting someone removed brings them back as invited. */
export const invite = internalMutation({
  args: { actorEmail: v.string(), actorRole: role, email: v.string(), role: v.union(v.literal("admin"), v.literal("member")) },
  handler: async (ctx, a) => {
    if (!canManage({ email: a.actorEmail, role: a.actorRole })) return { error: "Only an Owner or Admin can invite people." };
    const existing = await personByEmail(ctx, a.email);
    if (existing?.role === "owner") return { error: "That's the Owner." };
    if (existing && existing.status !== "removed") return { error: `${a.email} is already on the team.` };
    if (existing) {
      await ctx.db.patch(existing._id, { role: a.role, status: "invited", invitedBy: a.actorEmail, invitedAt: Date.now(), removedAt: undefined });
    } else {
      await ctx.db.insert("people", { email: a.email, role: a.role, status: "invited", invitedBy: a.actorEmail, invitedAt: Date.now() });
    }
    return { ok: true };
  },
});

export const setRole = internalMutation({
  args: { actorEmail: v.string(), actorRole: role, email: v.string(), role: v.union(v.literal("admin"), v.literal("member")) },
  handler: async (ctx, a) => {
    if (!canManage({ email: a.actorEmail, role: a.actorRole })) return { error: "Only an Owner or Admin can change roles." };
    const p = await personByEmail(ctx, a.email);
    if (!p || p.status === "removed") return { error: `${a.email} isn't on the team.` };
    if (p.role === "owner") return { error: "The Owner's role can't be changed here." };
    await ctx.db.patch(p._id, { role: a.role });
    return { ok: true };
  },
});

/** Removes someone (never the Owner) and signs out all their Macs. */
export const remove = internalMutation({
  args: { actorEmail: v.string(), actorRole: role, email: v.string() },
  handler: async (ctx, a) => {
    if (!canManage({ email: a.actorEmail, role: a.actorRole })) return { error: "Only an Owner or Admin can remove people." };
    const p = await personByEmail(ctx, a.email);
    if (!p || p.status === "removed") return { error: `${a.email} isn't on the team.` };
    if (p.role === "owner") return { error: "The Owner can't be removed." };
    await ctx.db.patch(p._id, { status: "removed", removedAt: Date.now() });
    await revokeAll(ctx, a.email);
    return { ok: true };
  },
});

/**
 * The Owner hands the team over to someone already on it (an active Admin or Member). The new Owner gets everything;
 * the old Owner becomes an Admin. Checked against the stored roles, not the caller's word, so two hand-overs at once
 * can't leave two Owners (Convex runs mutations one at a time per document set).
 */
export const transferOwner = internalMutation({
  args: { actorEmail: v.string(), email: v.string() },
  handler: async (ctx, a) => {
    const me = await personByEmail(ctx, a.actorEmail);
    if (!me || me.status !== "active" || me.role !== "owner") return { error: "Only the Owner can hand over ownership." };
    if (a.email === a.actorEmail) return { error: "You're already the Owner." };
    const p = await personByEmail(ctx, a.email);
    if (!p || p.status === "removed") return { error: `${a.email} isn't on the team.` };
    if (p.status !== "active") return { error: `${a.email} hasn't signed in yet. They can become Owner once they have.` };
    await ctx.db.patch(p._id, { role: "owner" });
    await ctx.db.patch(me._id, { role: "admin" });
    return { ok: true };
  },
});

/**
 * The Owner's Mac stores the team's join bundle (sealed by the HTTP action). An Admin may replace it with a newer key
 * of the same team (climbOS 1.5.11: the key changes when an Owner or Admin removes someone), never set a team up.
 */
export const putTeam = internalMutation({
  args: { actorEmail: v.string(), actorRole: role, teamId: v.string(), bundle: v.string(), keyEpoch: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const existing = await ctx.db.query("team").first();
    const adminRekey = a.actorRole === "admin" && existing?.teamId === a.teamId && (a.keyEpoch ?? 0) > (existing?.keyEpoch ?? 0);
    if (a.actorRole !== "owner" && !adminRekey) return { error: "Only the Owner sets up the team." };
    if (existing && existing.teamId !== a.teamId) return { error: "A different team is already set up." };
    // Never back to an older key.
    if (existing && (a.keyEpoch ?? 0) < (existing.keyEpoch ?? 0)) return { error: "The team already has a newer key." };
    if (existing) await ctx.db.patch(existing._id, { bundle: a.bundle, keyEpoch: a.keyEpoch ?? 0, updatedAt: Date.now(), updatedBy: a.actorEmail });
    else await ctx.db.insert("team", { teamId: a.teamId, bundle: a.bundle, keyEpoch: a.keyEpoch ?? 0, updatedAt: Date.now(), updatedBy: a.actorEmail });
    return { ok: true };
  },
});

/** Drops sign-ins that never finished and spent tickets. */
export const cleanup = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const l of await ctx.db.query("logins").collect()) if (l.createdAt < cutoff) await ctx.db.delete(l._id);
    for (const t of await ctx.db.query("tickets").collect()) if (t.createdAt < cutoff) await ctx.db.delete(t._id);
  },
});
