// Sign-in: email and password, then a code from an authenticator app. Only invited people get an account, unless sign-up is open (Admin).
import { teamFace } from "./pictures";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { anyStage, isPlatformOwner, isStaff, limit, limitDay, membership, note, person, proved } from "./access";
import { hasMacApp } from "./localMcp";
import { pictureOf } from "./pictures";
import { base32, bytes, checkPassword, DAY, fail, hashPassword, hmac, HOUR, isEmail, MINUTE, netOf, normEmail, plainRecovery, randomToken, recoveryCode, same, seal, sha256, sixDigits, text, totpStep, unseal } from "./lib";
import { button, code as codeBox, letter, p, small } from "./letters";
import { CODE_LIFE, send } from "./mail";
import { selling } from "./credits";
import { signUpOpen, runningLow } from "./models";
import { createTeam, drop, giveTeam } from "./teams";
import { mainDoors } from "./doors";
import { tally } from "./days";
import { siteKey } from "./bots";

const client = v.union(v.literal("web"), v.literal("mac"));
const LIFE = { web: 30 * DAY, mac: 180 * DAY };

/** Emails a day to addresses climbOS doesn't know, so that a flood of made-up ones can't spoil the mail domain. */
const NEW_A_DAY = 500;
/** What the website and the sign-in page offer: whether anyone may make an account, and whether credit is on sale. */
export const openings = internalQuery({ args: {}, handler: async (ctx) => ({ signUp: await signUpOpen(ctx), buying: selling() && !(await runningLow(ctx)), /** The public key of the check that a person asks. */ bot: siteKey(), /** Developers may use climbOS from their own programs. */ api: (await mainDoors(ctx)).api }) });

/** While sign-up is open every address is welcome. Otherwise it needs an account, an invitation that still holds, or a place among the staff. */
const newUser = async (ctx: MutationCtx, email: string) => { await tally(ctx, { people: 1 }); return await ctx.db.insert("users", { email, name: "", staff: isStaff(email), recovery: [], createdAt: Date.now() }); };
const welcome = async (ctx: MutationCtx, email: string) => (await known(ctx, email)) || (await signUpOpen(ctx));
async function known(ctx: MutationCtx, email: string) {
  if (isStaff(email) || (await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique())) return true;
  return (await invitesOf(ctx, email)).length > 0;
}
async function invitesOf(ctx: MutationCtx, email: string) {
  const found = [];
  for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).take(50)) {
    const team = await ctx.db.get(i.team);
    if (team && !team.deletedAt && i.expiresAt > Date.now()) found.push(i);
  }
  return found;
}
/** Opens a session that can only go on to the second step. */
async function open(ctx: MutationCtx, was: Doc<"users">, at: { client: "web" | "mac"; device: string }) {
  const staffNow = isStaff(was.email), user = { ...was, staff: staffNow };
  if (was.staff !== staffNow) await ctx.db.patch(user._id, { staff: staffNow });
  if (at.client === "mac" && !(await hasMacApp(ctx, user))) return { ok: false as const, message: "The Mac app isn’t open to this account. Sign in at climbos.app instead." };
  if (user.suspended) return { ok: false as const, message: "This account is suspended. Contact climbOS support." };
  const token = randomToken(), now = Date.now(), stage = user.totp ? ("second" as const) : ("setup" as const);
  await ctx.db.insert("sessions", { hash: await sha256(token), user: user._id, stage, client: at.client, device: at.device.slice(0, 80), createdAt: now, seenAt: now, expiresAt: now + 30 * MINUTE });
  return { ok: true as const, token, stage };
}
type Opened = { ok: true; token: string; stage: "setup" | "second" } | { ok: false; message: string };

// The password. Hashing takes a moment on purpose, so it happens in actions.

const LEAST = 10, MOST = 200;
function usable(password: string, email = "") {
  if (password.length < LEAST) fail("invalid", `Use at least ${LEAST} characters.`);
  if (password.length > MOST) fail("invalid", `Use at most ${MOST} characters.`);
  const name = email.split("@")[0]!;
  if (new Set(password).size < 5 || (name.length > 3 && password.length < 20 && password.toLowerCase().includes(name))) fail("invalid", "That password is too easy to guess. Try a few unrelated words.");
}

/** Counts the try and hands over what the password is compared with. */
export const door = internalMutation({
  args: { email: v.string(), ip: v.string() },
  handler: async (ctx, { email, ip }) => {
    await limit(ctx, `password-ip:${netOf(ip)}`, 60, HOUR);
    await limit(ctx, `password:${email}`, 10, 15 * MINUTE, "Too many tries. Wait 15 minutes, or set a new password.");
    const user = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    return user?.password ? { user: user._id, password: user.password } : null;
  },
});
export const opened = internalMutation({
  args: { user: v.id("users"), client, device: v.string() },
  handler: async (ctx, args): Promise<Opened> => {
    const user = await ctx.db.get(args.user);
    return user ? await open(ctx, user, args) : { ok: false, message: "That account was deleted." };
  },
});
/** The first step: email and password. Takes as long and answers the same for an address without an account. */
export const enter = internalAction({
  args: { email: v.string(), password: v.string(), ip: v.string(), client, device: v.string() },
  handler: async (ctx, args): Promise<Opened> => {
    const found = await ctx.runMutation(internal.auth.door, { email: normEmail(args.email), ip: args.ip });
    const right = await checkPassword(args.password.slice(0, MOST), found?.password ?? null);
    if (!found || !right) return { ok: false, message: "That email and password don’t match. If you’re new or forgot it, set your password below." };
    return await ctx.runMutation(internal.auth.opened, { user: found.user, client: args.client, device: args.device });
  },
});

/**
 * Google in place of the password. The web server has already checked with Google that the address is theirs.
 * The rules stay the same: whoever may have an account gets in, and the authenticator code still follows.
 */
export const google = internalMutation({
  args: { email: v.string(), ip: v.string(), client, device: v.string() },
  handler: async (ctx, args): Promise<Opened | { ok: false; reason: "invite" | "suspended" | "mac" }> => {
    const email = normEmail(args.email);
    await limit(ctx, `google-ip:${netOf(args.ip)}`, 60, HOUR);
    if (!isEmail(email) || !(await welcome(ctx, email))) return { ok: false, reason: "invite" };
    const old = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (old?.suspended) return { ok: false, reason: "suspended" };
    if (args.client === "mac" && !(old ? await hasMacApp(ctx, { ...old, staff: isStaff(email) }) : isPlatformOwner(email))) return { ok: false, reason: "mac" };
    const id = old?._id ?? (await newUser(ctx, email));
    return await open(ctx, (await ctx.db.get(id))!, args);
  },
});

/** Sends a code for choosing a password, the first one or a new one. The answer is the same for every address, invited or not. */
export const start = internalMutation({
  args: { email: v.string(), ip: v.string() },
  handler: async (ctx, args) => {
    const email = normEmail(args.email);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    await limit(ctx, `start:${email}`, 5, 15 * MINUTE, "Too many codes sent to this address. Try again in 15 minutes.");
    await limit(ctx, `start-ip:${netOf(args.ip)}`, 30, HOUR);
    if (!(await known(ctx, email))) {
      if (!(await signUpOpen(ctx))) return;
      await limit(ctx, `start-new-ip:${netOf(args.ip)}`, 20, DAY, "Too many new accounts from this connection today. Try again tomorrow.");
      await limitDay(ctx, "start-new", NEW_A_DAY, "climbOS can’t take more new accounts today. Try again tomorrow.");
    }
    const code = sixDigits();
    for (const old of await ctx.db.query("emailCodes").withIndex("by_email", (q) => q.eq("email", email)).take(20)) await ctx.db.delete(old._id);
    await ctx.db.insert("emailCodes", { email, hash: await hmac(`${email}:${code}`), tries: 0, expiresAt: Date.now() + CODE_LIFE });
    await send(ctx, email, `${code} is your climbOS code`, `Your climbOS code is ${code}. Use it to set your password. It works for 10 minutes.\n\nclimbOS never asks for this code by phone, chat or email. If you didn’t ask for it, ignore this message.`, { html: letter({ title: "Your code", art: "key", peek: "Use it to set your password. It works for 10 minutes.", body: p("Type this code to set your password. It works for 10 minutes.") + codeBox(code) + small("climbOS never asks for this code by phone, chat or email. If you didn’t ask for it, ignore this message.") }) });
  },
});
/** Checks the emailed code and keeps the password. A new one signs out everywhere else. */
export const redeem = internalMutation({
  args: { email: v.string(), code: v.string(), password: v.string(), ip: v.string(), client, device: v.string() },
  handler: async (ctx, args): Promise<Opened> => {
    const { email } = args, code = args.code.replace(/\D/g, "");
    await limit(ctx, `code-ip:${netOf(args.ip)}`, 60, HOUR);
    const row = await ctx.db.query("emailCodes").withIndex("by_email", (q) => q.eq("email", email)).first();
    // A refusal is returned, not thrown: a throw would undo the count of wrong tries.
    const wrong = { ok: false as const, message: "That code isn’t right, or it has expired. Check it, or send a new one." };
    if (!row || row.expiresAt < Date.now() || row.tries >= 5) return wrong;
    if (!same(row.hash, await hmac(`${email}:${code}`))) {
      await ctx.db.patch(row._id, { tries: row.tries + 1 });
      return wrong;
    }
    await ctx.db.delete(row._id);
    if (!(await welcome(ctx, email))) return { ok: false, message: "climbOS is invite only, and this invitation has ended. Ask for a new one." };
    const old = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    const id = old?._id ?? (await newUser(ctx, email));
    await setPassword(ctx, id, args.password);
    return await open(ctx, (await ctx.db.get(id))!, args);
  },
});
async function setPassword(ctx: MutationCtx, id: Id<"users">, password: string, keep?: Id<"sessions">) {
  const user = (await ctx.db.get(id))!;
  await ctx.db.patch(id, { password });
  if (!user.password) return;
  for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", id)).take(200)) if (s._id !== keep) await ctx.db.delete(s._id);
  await note(ctx, "Changed the password", { user: id });
  await send(ctx, user.email, "Your climbOS password was changed", "A new password was set for your climbOS account, and your other devices were signed out.\n\nIf this wasn’t you, set a new password at climbos.app right away and reply to this email.", { html: letter({ title: "Your password was changed", art: "key", peek: "Your other devices were signed out.", body: p("A new password was set for your climbOS account, and your other devices were signed out.") + p("If this wasn’t you, set a new password right away and reply to this email.") + button("Set a new password", `${process.env.SITE_URL ?? "https://climbos.app"}/sign-in`) }) });
}
export const choose = internalAction({
  args: { email: v.string(), code: v.string(), password: v.string(), ip: v.string(), client, device: v.string() },
  handler: async (ctx, args): Promise<Opened> => {
    const email = normEmail(args.email);
    usable(args.password, email);
    return await ctx.runMutation(internal.auth.redeem, { ...args, email, password: await hashPassword(args.password) });
  },
});
export const replacePassword = internalMutation({
  args: { token: v.string(), password: v.string() },
  handler: async (ctx, args) => { const { session, user } = await proved(ctx, args.token); await setPassword(ctx, user._id, args.password, session._id); },
});
/** Changes the password of someone signed in, who has just typed a code from the authenticator app. */
export const changePassword = internalAction({
  args: { token: v.string(), password: v.string() },
  handler: async (ctx, args): Promise<null> => {
    usable(args.password);
    await ctx.runMutation(internal.auth.replacePassword, { token: args.token, password: await hashPassword(args.password) });
    return null;
  },
});

/** The new authenticator secret, to show as a QR code. The same one until it is confirmed. */
/** A sign-in begun before the account had an authenticator can't replace the one it has now: only the password was checked. */
function notSetUp(user: Doc<"users">) { if (user.totp) fail("signed_out", "This account has an authenticator app now. Sign in again."); }
export const beginTotp = internalMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const { session, user } = await anyStage(ctx, token);
    if (session.stage === "second") fail("second_step", "Enter the code from your authenticator app.");
    if (session.stage === "full") await proved(ctx, token);
    else notSetUp(user);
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

/** Turns the authenticator on with its first code. New people also give their name, and join the teams that invited them. With none, someone who signed up gets a team of their own. */
export const confirmTotp = internalMutation({
  args: { token: v.string(), code: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { session, user } = await anyStage(ctx, args.token);
    if (!session.pendingTotp) fail("invalid", "Start again.");
    if (session.stage !== "full") notSetUp(user);
    await limit(ctx, `totp:${user._id}`, 10, 15 * MINUTE);
    await limitDay(ctx, `totp:${user._id}`, 50, "Too many codes today. Try again tomorrow, or reply to any climbOS email for help.");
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
      await send(ctx, user.email, "Your climbOS authenticator was changed", "A new authenticator app was set up for your climbOS account, and your other devices were signed out.\n\nIf this wasn’t you, reply to this email right away.", { html: letter({ title: "Your authenticator was changed", art: "key", peek: "Your other devices were signed out.", body: p("A new authenticator app was set up for your climbOS account, and your other devices were signed out.") + p("If this wasn’t you, reply to this email right away.") }) });
    }
    await note(ctx, replacing ? "Changed the authenticator app" : "Set up the authenticator app", { user: user._id });
    if (!(await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).first())) {
      let team: Id<"teams"> | undefined;
      for (const i of await invitesOf(ctx, user.email)) {
        team = i.team;
        await ctx.db.delete(i._id);
        await ctx.db.insert("members", { team, user: user._id, role: i.role, joinedAt: Date.now() });
        await note(ctx, "Joined the team", { team, user: user._id });
        if (i.role === "owner") await giveTeam(ctx, team, user._id);
      }
      if (!team && (isStaff(user.email) || (await signUpOpen(ctx)))) team = await createTeam(ctx, user._id, `${name.split(" ")[0]}’s team`);
      if (team) await ctx.db.patch(user._id, { lastTeam: team });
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
    await limitDay(ctx, `totp:${user._id}`, 50, "Too many codes today. Try again tomorrow, or reply to any climbOS email for help.");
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
      await send(ctx, user.email, "A climbOS recovery code was used", `Someone signed in to your climbOS account with a recovery code. You have ${recoveryLeft} left.\n\nIf this wasn’t you, reply to this email right away.`, { html: letter({ title: "A recovery code was used", art: "key", peek: `You have ${recoveryLeft} left.`, body: p(`Someone signed in to your climbOS account with a recovery code. You have ${recoveryLeft} left.`) + p("If this wasn’t you, reply to this email right away.") }) });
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
      if (t && !t.deletedAt) teams.push({ id: t._id, name: t.name, role: m.role, logo: await teamFace(ctx, t), /** Other websites hand in audit requests to it. */ requests: Boolean(await ctx.db.query("intakes").withIndex("by_team", (q) => q.eq("team", t._id)).first()) });
    }
    const invites = [];
    for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", user.email)).take(50)) {
      const t = await ctx.db.get(i.team);
      if (t && !t.deletedAt && i.expiresAt > Date.now()) invites.push({ id: i._id, team: t.name, role: i.role });
    }
    const team = teams.find((t) => t.id === user.lastTeam) ?? teams[0] ?? null;
    return { stage: "full" as const, /** Anyone may sign up, so anyone may make a team. */ openSignUp: await signUpOpen(ctx), id: user._id, email: user.email, name: user.name, picture: pictureOf(user), staff: user.staff, /** The product owner, above other staff. */ platformOwner: user.staff && isPlatformOwner(user.email), recoveryLeft: user.recovery.length, team: team?.id ?? null, teams, invites };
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
    for (const m of await ctx.db.query("members").withIndex("by_user", (q) => q.eq("user", user._id)).take(100)) await drop(ctx, m.team, user._id);
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", user._id)).take(200)) await ctx.db.delete(s._id);
    for (const g of await ctx.db.query("oauthGrants").withIndex("by_user", (q) => q.eq("user", user._id)).take(200)) await ctx.db.delete(g._id);
    if (user.picture) await ctx.storage.delete(user.picture);
    await ctx.db.delete(user._id);
  },
});
