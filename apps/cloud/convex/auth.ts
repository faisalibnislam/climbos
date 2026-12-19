// Sign-in: a code by email, then a code from an authenticator app. Sign-up is the same path with a name at the end.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { anyStage, limit, membership, note, person, proved } from "./access";
import { base32, bytes, DAY, fail, hmac, HOUR, isEmail, MINUTE, normEmail, plainRecovery, randomToken, recoveryCode, same, seal, sha256, sixDigits, text, totpStep, unseal } from "./lib";
import { CODE_LIFE, send } from "./mail";
import { createTeam } from "./teams";
import { forget } from "./signIns";

const client = v.union(v.literal("web"), v.literal("mac"));
const LIFE = { web: 30 * DAY, mac: 180 * DAY };

/** Sends a code. The answer is the same for every address, known or not. */
export const start = internalMutation({
  args: { email: v.string(), ip: v.string() },
  handler: async (ctx, args) => {
    const email = normEmail(args.email);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    await limit(ctx, `start:${email}`, 5, 15 * MINUTE, "Too many codes sent to this address. Try again in 15 minutes.");
    await limit(ctx, `start-ip:${args.ip}`, 30, HOUR);
    const code = sixDigits();
    for (const old of await ctx.db.query("emailCodes").withIndex("by_email", (q) => q.eq("email", email)).take(20)) await ctx.db.delete(old._id);
    await ctx.db.insert("emailCodes", { email, hash: await hmac(`${email}:${code}`), tries: 0, expiresAt: Date.now() + CODE_LIFE });
    await send(ctx, email, `${code} is your climbOS code`, `Your climbOS code is ${code}. It works for 10 minutes.\n\nclimbOS never asks for this code by phone, chat or email. If you didn’t try to sign in, ignore this message.`);
  },
});

/** Checks the emailed code and opens a session that can only go on to the second step. */
export const checkEmail = internalMutation({
  args: { email: v.string(), code: v.string(), ip: v.string(), client, device: v.string() },
  handler: async (ctx, args) => {
    const email = normEmail(args.email), code = args.code.replace(/\D/g, "");
    await limit(ctx, `code-ip:${args.ip}`, 60, HOUR);
    const row = await ctx.db.query("emailCodes").withIndex("by_email", (q) => q.eq("email", email)).first();
    // A refusal is returned, not thrown: a throw would undo the count of wrong tries.
    const wrong = { ok: false as const, message: "That code isn’t right, or it has expired. Check it, or send a new one." };
    if (!row || row.expiresAt < Date.now() || row.tries >= 5) return wrong;
    if (!same(row.hash, await hmac(`${email}:${code}`))) {
      await ctx.db.patch(row._id, { tries: row.tries + 1 });
      return wrong;
    }
    await ctx.db.delete(row._id);
    const isStaff = (process.env.STAFF_EMAILS ?? "").split(",").map(normEmail).includes(email);
    if (args.client === "mac" && !isStaff) return { ok: false as const, message: "The Mac app is only for climbOS admins. Sign in at climbos.app instead." };
    let user = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (!user) {
      const id = await ctx.db.insert("users", { email, name: "", staff: isStaff, recovery: [], createdAt: Date.now() });
      user = (await ctx.db.get(id))!;
    } else if (user.staff !== isStaff) await ctx.db.patch(user._id, { staff: isStaff });
    if (user.suspended) return { ok: false as const, message: "This account is suspended. Contact climbOS support." };
    const token = randomToken(), now = Date.now(), stage = user.totp ? ("second" as const) : ("setup" as const);
    await ctx.db.insert("sessions", {
      hash: await sha256(token), user: user._id, stage, client: args.client, device: args.device.slice(0, 80), createdAt: now, seenAt: now, expiresAt: now + 30 * MINUTE,
    });
    return { ok: true as const, token, stage };
  },
});

/** The new authenticator secret, to show as a QR code. The same one until it is confirmed. */
export const beginTotp = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { session, user } = await anyStage(ctx, token);
    if (session.stage === "second") fail("second_step", "Enter the code from your authenticator app.");
    if (session.stage === "full") await proved(ctx, token);
    let secret = session.pendingTotp ? await unseal(session.pendingTotp, session._id) : null;
    if (!secret) {
      secret = base32(bytes(20));
      await ctx.db.patch(session._id, { pendingTotp: await seal(secret, session._id) });
    }
    const label = encodeURIComponent(`climbOS:${user.email}`);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=climbOS` };
  },
});

async function signIn(ctx: MutationCtx, session: Doc<"sessions">) {
  const now = Date.now();
  await ctx.db.patch(session._id, { stage: "full", pendingTotp: undefined, provedAt: now, seenAt: now, expiresAt: now + LIFE[session.client] });
}
async function newRecovery(ctx: MutationCtx, user: Id<"users">) {
  const codes = Array.from({ length: 10 }, recoveryCode);
  await ctx.db.patch(user, { recovery: await Promise.all(codes.map((c) => sha256(`${user}:${plainRecovery(c)}`))) });
  return codes;
}

/** Turns the authenticator on with its first code. New people also give their name, and get a team. */
export const confirmTotp = internalMutation({
  args: { token: v.string(), code: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { session, user } = await anyStage(ctx, args.token);
    if (!session.pendingTotp) fail("invalid", "Start again.");
    await limit(ctx, `totp:${user._id}`, 10, 15 * MINUTE);
    const secret = await unseal(session.pendingTotp, session._id);
    const step = await totpStep(secret, args.code.replace(/\D/g, ""), Date.now());
    if (step === null) return { ok: false as const, message: "That code isn’t right. Check that your device’s clock is correct." };
    const name = user.name || text(args.name ?? "", "Your name", 80);
    const replacing = Boolean(user.totp);
    await ctx.db.patch(user._id, { totp: await seal(secret, user._id), totpStep: step, name });
    const recovery = await newRecovery(ctx, user._id);
    await signIn(ctx, session);
    if (replacing) {
      // A new authenticator signs out everywhere else.
      for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", user._id)).take(200)) if (s._id !== session._id) await ctx.db.delete(s._id);
      await send(ctx, user.email, "Your climbOS authenticator was changed", "A new authenticator app was set up for your climbOS account, and your other devices were signed out.\n\nIf this wasn’t you, reply to this email right away.");
    }
    await note(ctx, replacing ? "Changed the authenticator app" : "Set up the authenticator app", { user: user._id });
    if (!(await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).first())) {
      const team = await createTeam(ctx, user._id, `${name.split(" ")[0]}’s team`);
      await ctx.db.patch(user._id, { lastTeam: team });
    }
    return { ok: true as const, recovery };
  },
});

/** The second step: a code from the app, or one of the recovery codes. Also proves it's you before a sensitive change. */
export const checkSecond = internalMutation({
  args: { token: v.string(), code: v.string() },
  handler: async (ctx, args) => {
    const { session, user } = await anyStage(ctx, args.token);
    if (session.stage === "setup" || !user.totp) fail("setup", "Set up an authenticator app first.");
    await limit(ctx, `totp:${user._id}`, 10, 15 * MINUTE);
    const digits = args.code.replace(/\s/g, "");
    const now = Date.now();
    let recoveryLeft: number | undefined;
    if (/^\d{6}$/.test(digits)) {
      const step = await totpStep(await unseal(user.totp, user._id), digits, now, user.totpStep);
      if (step === null) return { ok: false as const, message: "That code isn’t right, or it was used already. Wait for the next one." };
      await ctx.db.patch(user._id, { totpStep: step });
    } else {
      const hash = await sha256(`${user._id}:${plainRecovery(args.code)}`);
      if (!user.recovery.some((r) => same(r, hash))) return { ok: false as const, message: "That recovery code isn’t right, or it was used already." };
      const recovery = user.recovery.filter((r) => !same(r, hash));
      recoveryLeft = recovery.length;
      await ctx.db.patch(user._id, { recovery });
      await note(ctx, "Used a recovery code", { user: user._id });
      await send(ctx, user.email, "A climbOS recovery code was used", `Someone signed in to your climbOS account with a recovery code. You have ${recoveryLeft} left.\n\nIf this wasn’t you, reply to this email right away.`);
    }
    if (session.stage === "full") await ctx.db.patch(session._id, { provedAt: now });
    else await signIn(ctx, session);
    return { ok: true as const, recoveryLeft };
  },
});

export const renewRecovery = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { user } = await proved(ctx, token);
    await note(ctx, "Made new recovery codes", { user: user._id });
    return await newRecovery(ctx, user._id);
  },
});

/** What the app needs to know about the signed-in person. */
export const me = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { session, user } = await anyStage(ctx, token);
    if (session.stage !== "full") return { stage: session.stage, email: user.email, needsName: !user.name };
    const rows = await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).take(100);
    const teams = [];
    for (const m of rows) {
      const t = await ctx.db.get(m.team);
      if (t && !t.deletedAt) teams.push({ id: t._id, name: t.name, role: m.role });
    }
    const invites = [];
    for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", user.email)).take(50)) {
      const t = await ctx.db.get(i.team);
      if (t && !t.deletedAt && i.expiresAt > Date.now()) invites.push({ id: i._id, team: t.name, role: i.role });
    }
    const team = teams.find((t) => t.id === user.lastTeam) ?? teams[0] ?? null;
    return { stage: "full" as const, email: user.email, name: user.name, staff: user.staff, recoveryLeft: user.recovery.length, team: team?.id ?? null, teams, invites };
  },
});

/** Keeps a session alive. Called at most once an hour by each client. */
export const seen = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { session } = await person(ctx, token);
    const now = Date.now();
    if (now - session.seenAt > HOUR) await ctx.db.patch(session._id, { seenAt: now, expiresAt: now + LIFE[session.client] });
  },
});

export const signOut = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const hash = await sha256(token);
    const s = await ctx.db.query("sessions").withIndex("by_hash", (q) => q.eq("hash", hash)).unique();
    if (s) await ctx.db.delete(s._id);
  },
});

export const sessions = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { session, user } = await person(ctx, token);
    const all = await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", user._id)).take(100);
    return all.filter((s) => s.stage === "full" && s.expiresAt > Date.now()).sort((a, b) => b.seenAt - a.seenAt)
      .map((s) => ({ id: s._id, device: s.device, client: s.client, seenAt: s.seenAt, current: s._id === session._id }));
  },
});
export const endSession = internalMutation({
  args: { token: v.string(), id: v.id("sessions") },
  handler: async (ctx, { token, id }) => {
    const { user } = await person(ctx, token);
    const s = await ctx.db.get(id);
    if (s?.user === user._id) await ctx.db.delete(id);
  },
});

export const rename = internalMutation({
  args: { token: v.string(), name: v.string() },
  handler: async (ctx, { token, name }) => {
    const { user } = await person(ctx, token);
    await ctx.db.patch(user._id, { name: text(name, "Your name", 80) });
  },
});

export const chooseTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, { token, team }) => {
    const { user } = await person(ctx, token);
    if (await membership(ctx, user._id, team)) await ctx.db.patch(user._id, { lastTeam: team });
  },
});

/** Deletes the account. Teams the person owns must be handed over or deleted first. */
export const deleteAccount = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { user } = await proved(ctx, token);
    const owned = (await ctx.db.query("teams").withIndex("by_owner", (q) => q.eq("owner", user._id)).take(50)).filter((t) => !t.deletedAt);
    if (owned.length) fail("owns_team", `You own ${owned.map((t) => t.name).join(", ")}. Hand each team over or delete it first.`);
    for (const m of await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).take(100)) { await forget(ctx, m.team, user._id); await ctx.db.delete(m._id); }
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", user._id)).take(200)) await ctx.db.delete(s._id);
    for (const g of await ctx.db.query("oauthGrants").withIndex("by_user", (q) => q.eq("user", user._id)).take(200)) await ctx.db.delete(g._id);
    await ctx.db.delete(user._id);
  },
});
