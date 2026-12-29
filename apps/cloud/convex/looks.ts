// A team's own look on what people outside climbOS see: its emails, shared pages and files. What may be set, and its limits, are in packages/engine/src/brand.ts.
// Owners and admins change it, everyone in the team sees it. The web server draws each picture again and checks each font before it gets here.
import { v } from "convex/values";
import { cleanLook, type Drawn, EMAILS, type EmailKind, fontName, LIMITS, type Look, LookError, type Picture, PICTURES, tidy, usualLook, type Wording } from "@climbos/engine/brand";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member } from "./access";
import { fail } from "./lib";
import { drawn } from "./schema";

type Branding = NonNullable<Doc<"teams">["branding"]>;
type FontPart = "heading" | "text";
const target = { token: v.string(), team: v.id("teams") };
const kind = v.union(v.literal("report"), v.literal("start"), v.literal("ready"), v.literal("hear"));
const MOST_PICTURE = 6_000_000, MOST_FONT = 1_000_000;

/** A team's branding, or what it starts from. */
export const brandingOf = (team: Doc<"teams">): Branding => team.branding ?? { on: false, company: team.name, color: "#4b7f0f", website: "", footer: "" };

// Only what differs from the usual look is kept. So a color nobody chose apart follows the team's color, and a team that sets everything back has no look again.
type Bag = Record<string, unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function changed(look: Look, usual: Look): string | undefined {
  const out: Bag = {};
  for (const [key, now] of Object.entries(look)) {
    const was = (usual as unknown as Bag)[key];
    if (typeof now !== "object") { if (now !== was) out[key] = now; continue; }
    const part = Object.entries(now as Bag).filter(([k, x]) => !same(x, (was as Bag)[k]));
    if (part.length) out[key] = Object.fromEntries(part);
  }
  return Object.keys(out).length ? JSON.stringify(out) : undefined;
}
/** The team's whole look, as it stands. */
const lookOf = (b: Branding): Look => { const usual = usualLook(b.color); return b.look ? cleanLook(JSON.parse(b.look), usual) : usual; };
const withLook = (b: Branding, look: Look): Branding => ({ ...b, look: changed(look, usualLook(b.color)) });

/** The address of each picture the team has. */
async function picturesOf(ctx: QueryCtx, b: Branding): Promise<Partial<Record<Picture, string>>> {
  const out: Partial<Record<Picture, string>> = {};
  for (const p of PICTURES) { const id = p === "wide" ? b.logo : b.pictures?.[p], url = id && (await ctx.storage.getUrl(id)); if (url) out[p] = url; }
  return out;
}
type Font = { url: string; name: string };
export type Dress = { look: Look | null; pictures: Partial<Record<Picture, string>>; /** Their sizes and colors, where they are known. */ drawn: Partial<Record<Picture, Drawn>>; fonts: Partial<Record<FontPart, Font>> };
/** Of a team without branding. */
export const UNDRESSED: Dress = { look: null, pictures: {}, drawn: {}, fonts: {} };
async function fontsOf(ctx: QueryCtx, b: Branding, parts: readonly FontPart[]): Promise<Partial<Record<FontPart, Font>>> {
  const out: Partial<Record<FontPart, Font>> = {};
  for (const part of parts) { const f = b.fonts?.[part], url = f && (await ctx.storage.getUrl(f.file)); if (url) out[part] = { url, name: f.name }; }
  return out;
}
/** What an email or a page needs beside the name and color. `look` is null for a team that never changed anything: it gets what everyone got before there was a look. Only fonts that are in use come along. */
export async function dressOf(ctx: QueryCtx, b: Branding): Promise<Dress> {
  const look = b.look ? lookOf(b) : null;
  return { look, pictures: await picturesOf(ctx, b), drawn: b.drawn ?? {}, fonts: await fontsOf(ctx, b, (["heading", "text"] as const).filter((part) => look?.[part] === "own")) };
}
/** Every stored file of a team's branding. */
export const filesOf = (b: Branding | undefined): Id<"_storage">[] => [b?.logo, ...Object.values(b?.pictures ?? {}), b?.fonts?.heading?.file, b?.fonts?.text?.file].filter((f) => f !== undefined);

const wordingOf = (ctx: QueryCtx, team: Id<"teams">, k: EmailKind) => ctx.db.query("wordings").withIndex("by_team_kind", (q) => q.eq("team", team).eq("kind", k)).unique();

/** Everything on the Branding page. The look is whole, also when the team set none. */
export const get = internalQuery({
  args: target,
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), b = brandingOf(team), wordings: Partial<Record<EmailKind, Wording>> = {};
    for (const k of EMAILS) { const w = await wordingOf(ctx, team._id, k); if (w) wordings[k] = { subject: w.subject, heading: w.heading, message: w.message, button: w.button }; }
    return { on: b.on, company: b.company, color: b.color, website: b.website, footer: b.footer, look: lookOf(b), pictures: await picturesOf(ctx, b), fonts: await fontsOf(ctx, b, ["heading", "text"]), wordings };
  },
});

const save = (ctx: MutationCtx, team: Id<"teams">, branding: Branding) => ctx.db.patch(team, { branding, updatedAt: Date.now() });

/** Changes a part of the look, such as `{ color: { button: "#112233" } }`, and returns all of it. The rest stays, so two people don't undo each other. */
export const set = internalMutation({
  args: { ...target, part: v.any() },
  handler: async (ctx, args): Promise<Look> => {
    const { team } = await member(ctx, args.token, args.team, "admin"), b = brandingOf(team), before = lookOf(b);
    let look: Look;
    try { look = cleanLook(args.part, before); } catch (e) { if (e instanceof LookError) fail("invalid", e.message); throw e; }
    for (const part of ["heading", "text"] as const) if (look[part] === "own" && !b.fonts?.[part]) fail("invalid", "Add a font file first.");
    await save(ctx, team._id, withLook(b, look));
    return look;
  },
});

/** Refuses a file that isn't what the web server makes. `type` is the start of its type. */
async function check(ctx: MutationCtx, id: Id<"_storage">, type: string, most: number, message: string) {
  const file = await ctx.db.system.get(id);
  if (!file || (file.contentType !== undefined && !file.contentType.startsWith(type)) || file.size > most) fail("invalid", message);
}
/** What is known of the pictures once this one has changed. */
export function withDrawn(b: Branding, picture: Picture, now: Drawn | undefined): Branding["drawn"] {
  if (now && !(now.width > 0 && now.height > 0 && (now.shade === undefined || /^#[0-9a-f]{6}$/.test(now.shade)))) fail("invalid", "That picture can’t be kept.");
  const { [picture]: _, ...rest } = b.drawn ?? {}, all = { ...rest, ...(now ? { [picture]: now } : {}) };
  return Object.keys(all).length ? all : undefined;
}
const drop = async (ctx: MutationCtx, old: Id<"_storage"> | undefined, next: Id<"_storage"> | undefined) => { if (old && old !== next) await ctx.storage.delete(old); };

/** Sets or removes a picture. The old file is deleted. `wide` is the logo that `teams.setLogo` sets too. */
export const setPicture = internalMutation({
  args: { ...target, picture: v.union(v.literal("wide"), v.literal("wideDark"), v.literal("square"), v.literal("squareDark"), v.literal("banner"), v.literal("icon"), v.literal("preview")), file: v.union(v.id("_storage"), v.null()), drawn: v.optional(v.object(drawn)) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), b = brandingOf(team), { picture } = args, file = args.file ?? undefined;
    if (file) await check(ctx, file, "image/png", MOST_PICTURE, "That picture can’t be kept.");
    await drop(ctx, picture === "wide" ? b.logo : b.pictures?.[picture], file);
    const next = { ...b, drawn: withDrawn(b, picture, file && args.drawn) };
    await save(ctx, team._id, picture === "wide" ? { ...next, logo: file } : { ...next, pictures: { ...b.pictures, [picture]: file } });
    return null;
  },
});

/** Adds or removes the team's own font for headings or for text. The old file is deleted. One that is added is used at once, and without it the usual one is back. */
export const setFont = internalMutation({
  args: { ...target, part: v.union(v.literal("heading"), v.literal("text")), font: v.union(v.object({ file: v.id("_storage"), name: v.string() }), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), b = brandingOf(team), { part, font } = args, look = lookOf(b);
    if (font) await check(ctx, font.file, "font/", MOST_FONT, "That font can’t be kept.");
    await drop(ctx, b.fonts?.[part]?.file, font?.file);
    const fonts = { ...b.fonts, [part]: font ? { file: font.file, name: fontName(font.name) || "Your font" } : undefined };
    await save(ctx, team._id, withLook({ ...b, fonts }, { ...look, [part]: font ? "own" : look[part] === "own" ? usualLook(b.color)[part] : look[part] }));
    return null;
  },
});

/** Changes the team's own words in one email, only the fields that are given. An empty one means climbOS's usual words. */
export const setWording = internalMutation({
  args: { ...target, kind, subject: v.optional(v.string()), heading: v.optional(v.string()), message: v.optional(v.string()), button: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), old = await wordingOf(ctx, team._id, args.kind);
    const words = (key: keyof Wording) => (args[key] === undefined ? (old?.[key] ?? "") : tidy(args[key], LIMITS[key], key === "message"));
    const next: Wording = { subject: words("subject"), heading: words("heading"), message: words("message"), button: words("button") };
    if (!Object.values(next).some(Boolean)) { if (old) await ctx.db.delete(old._id); return null; }
    if (old) await ctx.db.patch(old._id, { ...next, updatedAt: Date.now() });
    else await ctx.db.insert("wordings", { team: team._id, kind: args.kind, ...next, updatedAt: Date.now() });
    return null;
  },
});
/** Back to climbOS's usual words. */
export const resetWording = internalMutation({
  args: { ...target, kind },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), old = await wordingOf(ctx, team._id, args.kind);
    if (old) await ctx.db.delete(old._id);
    return null;
  },
});
