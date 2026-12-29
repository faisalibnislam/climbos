// Files for audit requests from another website. Its key opens nothing else, and nobody has looked at the files, so each gets an address of its own: for one file of one connection, once, within an hour.
// The backend takes the bytes itself. It looks at how many there are and what they are, whatever was said of them, before any are stored. Then the file is like any other upload of the team.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { httpAction, internalMutation, type MutationCtx } from "./_generated/server";
import { limit, limitDay } from "./access";
import { cut } from "./cut";
import { byKey, dropInput, inputOf } from "./intake";
import { DAY, fail, HOUR, netOf, randomToken, sha256 } from "./lib";
import { ASK_FILES, ASK_SIZE, DOCX, mimeOf, PPTX } from "./uploads";
import { eraseAsset, forgetFiles } from "./workFiles";

type Row = Doc<"askFiles">;
const TAKEN = [...new Set(Object.values(ASK_FILES).flatMap((t) => t.mimes))], TRIES = 5, MB = `${ASK_SIZE / 1024 / 1024} MB`;
const MANY = "That’s a lot of files in a short time. Wait a while, then go on.", GONE = "That file isn’t here. Ask for a new address and send it again.", OTHER = "That file isn’t the kind it says it is.";
/** How many bytes may wait for a request, for one team with all its connections. A file waits a day at most, and an address an hour. */
const WAITING = 1_000_000_000;

/** An address for one file. What it may hold is settled now, so whoever gets the address can send nothing else. */
export const open = internalMutation({
  args: { token: v.string(), name: v.string(), mime: v.string(), size: v.number(), ip: v.optional(v.string()) },
  returns: v.object({ id: v.string(), secret: v.string(), until: v.number() }),
  handler: async (ctx, args) => {
    const { team, intake } = await byKey(ctx, args.token), name = cut(args.name.replace(/[\p{Cc}\p{Cf}\\/]+/gu, " ").trim(), 200), mime = mimeOf(name, args.mime.split(";")[0]!.trim().toLowerCase());
    if (!name) fail("invalid", "Send the file’s name.");
    if (!TAKEN.includes(mime)) fail("invalid", "climbOS can’t take that kind of file here. Send a PDF, a PowerPoint or Word file, a PNG, JPEG, WebP or GIF, or an email as .eml or .html.");
    if (!Number.isInteger(args.size) || args.size < 1) fail("invalid", "Send the file’s size in bytes.");
    if (args.size > ASK_SIZE) fail("too_big", `A file can be ${MB} at most.`);
    // Limits of their own, so a website that sends too much never stops the team's own uploads.
    if (args.ip) await limit(ctx, `askfile:${intake._id}:${netOf(args.ip)}`, 30, DAY, MANY);
    await limit(ctx, `askfile:${intake._id}`, 60, HOUR, MANY);
    await limitDay(ctx, `askfile:${team._id}`, (await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", team._id)).first()) ? 400 : 100, MANY);
    let waiting = args.size;
    for await (const f of ctx.db.query("askFiles").withIndex("by_team_ask", (q) => q.eq("team", team._id).eq("ask", undefined))) if ((f.asset || f.until > Date.now()) && (waiting += f.size) > WAITING) fail("slow_down", MANY);
    const secret = randomToken(24), ref = `file_${randomToken(16)}`, until = Date.now() + HOUR;
    await ctx.db.insert("askFiles", { team: team._id, intake: intake._id, ref, key: await sha256(secret), name, mime, size: args.size, tries: 0, until });
    return { id: ref, secret, until };
  },
});

const awaited = async (ctx: MutationCtx, key: string) => { const row = await ctx.db.query("askFiles").withIndex("by_key", (q) => q.eq("key", key)).unique(); return row && !row.asset && row.until > Date.now() ? row : null; };
/** What an address waits for, asked before a byte is read. Something wrong may be sent again, a few times. */
export const expects = internalMutation({
  args: { key: v.string() }, returns: v.union(v.null(), v.object({ mime: v.string(), size: v.number() })),
  handler: async (ctx, { key }) => {
    const row = await awaited(ctx, key);
    if (!row || row.tries >= TRIES) return null;
    await ctx.db.patch(row._id, { tries: row.tries + 1 });
    return { mime: row.mime, size: row.size };
  },
});
/** Keeps what was sent. Of two that arrive at once, one is kept. */
export const arrived = internalMutation({
  args: { key: v.string(), file: v.id("_storage") }, returns: v.union(v.null(), v.object({ id: v.string(), name: v.string(), size: v.number() })),
  handler: async (ctx, { key, file }) => {
    const row = await awaited(ctx, key), team = row && (await ctx.db.get(row.team));
    if (!row || !team || team.deletedAt) { await ctx.storage.delete(file); return null; }
    const asset = await ctx.db.insert("assets", { team: row.team, file, name: row.name, mime: row.mime, size: row.size, by: team.owner, at: Date.now(), linked: false, asked: true });
    await ctx.db.patch(row._id, { asset, until: Date.now() + DAY });
    return { id: row.ref, name: row.name, size: row.size };
  },
});

const starts = (bytes: Uint8Array, ...marks: number[]) => marks.every((m, n) => bytes[n] === m);
/** Whether these bytes begin as a file of this kind does. What is inside is looked at again when the test starts. */
export function isReally(mime: string, bytes: Uint8Array): boolean {
  if (mime === "application/pdf") return starts(bytes, 0x25, 0x50, 0x44, 0x46, 0x2d);
  if (mime === PPTX || mime === DOCX) return starts(bytes, 0x50, 0x4b, 0x03, 0x04);
  if (mime === "image/png") return starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (mime === "image/jpeg") return starts(bytes, 0xff, 0xd8, 0xff);
  if (mime === "image/gif") return starts(bytes, 0x47, 0x49, 0x46, 0x38);
  if (mime === "image/webp") return starts(bytes, 0x52, 0x49, 0x46, 0x46) && starts(bytes.subarray(8), 0x57, 0x45, 0x42, 0x50);
  // An email is text: a page has a tag, and a message starts with its headers.
  const head = bytes.subarray(0, 64 * 1024), text = head.includes(0) ? "" : new TextDecoder().decode(head);
  return mime === "text/html" ? /<[a-z!]/i.test(text) : mime === "message/rfc822" && /^[\w-]+:/.test(text.replace(/^\uFEFF?\s*(From .*\r?\n)?/, ""));
}
/** A page of the other website may send the file itself. The address is the only key, so any page may. */
const OPEN = { "access-control-allow-origin": "*", "cache-control": "no-store" };
const say = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { ...OPEN, "content-type": "application/json" } });
const no = (status: number, code: string, message: string) => say(status, { error: { code, message } });
export const receive = httpAction(async (ctx, request) => {
  const secret = new URL(request.url).pathname.split("/").at(-1) ?? "", key = /^[\w-]{20,64}$/.test(secret) ? await sha256(secret) : null, want = key && (await ctx.runMutation(internal.askFiles.expects, { key }));
  if (!key || !want) return no(404, "not_found", "This address was used already, or has ended. Ask for a new one.");
  // Never more than was announced: the rest isn't even read.
  const bytes = new Uint8Array(want.size), reader = request.body?.getReader(), tooBig = () => no(413, "too_big", "The file is larger than you said. Ask for a new address with its real size.");
  if (Number(request.headers.get("content-length") ?? 0) > want.size) return tooBig();
  let size = 0;
  for (let next = await reader?.read(); next && !next.done; next = await reader!.read()) {
    const part = next.value as Uint8Array;
    if (size + part.byteLength > want.size) { void reader!.cancel().catch(() => {}); return tooBig(); }
    bytes.set(part, size); size += part.byteLength;
  }
  if (size < want.size) return no(400, "invalid", "The file didn’t arrive whole. Send it again to the same address.");
  if (!isReally(want.mime, bytes)) return no(400, "invalid", OTHER);
  const kept = await ctx.runMutation(internal.askFiles.arrived, { key, file: await ctx.storage.store(new Blob([bytes], { type: want.mime })) });
  return kept ? say(200, kept) : no(404, "not_found", "This address was used already, or has ended. Ask for a new one.");
});
export const allow = httpAction(async () => new Response(null, { status: 204, headers: { ...OPEN, "access-control-allow-methods": "PUT", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } }));

/** The files a request names, once it is sure that they are this connection's, have arrived and went with no other request, and that an audit of this type shows them. */
export async function filesFor(ctx: MutationCtx, intake: Id<"intakes">, type: string, refs: string[]): Promise<Row[]> {
  const takes = ASK_FILES[type], s = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  if (!takes) return refs.length ? fail("invalid", "This kind of audit takes no files.") : [];
  if (refs.length < takes.least) fail("invalid", `This audit needs ${s(takes.least)}${takes.least < takes.most ? " or more" : ""}. Send each to an address of its own first, then name it here.`);
  if (refs.length > takes.most) fail("invalid", `This audit takes ${s(takes.most)} at most.`);
  if (new Set(refs).size < refs.length) fail("invalid", "Name each file once.");
  const found: Row[] = [];
  for (const ref of refs) {
    const row = await ctx.db.query("askFiles").withIndex("by_ref", (q) => q.eq("ref", ref)).unique();
    if (!row || row.intake !== intake || row.until <= Date.now()) return fail("not_found", GONE);
    if (row.ask) fail("invalid", "That file went with another request already. Send it again for this one.");
    if (!row.asset) fail("invalid", "That file hasn’t arrived yet. Send it to its address first.");
    if (!(await ctx.db.get(row.asset!))) fail("not_found", GONE);
    if (!takes.mimes.includes(row.mime)) fail("invalid", `This audit can’t show ${cut(row.name, 60)}. Send another kind of file.`);
    found.push(row);
  }
  return found;
}
/** They are this request's now. One that waits for a yes keeps them as long as a finished test does. */
export async function take(ctx: MutationCtx, files: Row[], ask: Id<"asks">) {
  for (const f of files) { await ctx.db.patch(f._id, { ask, until: Date.now() + 30 * DAY }); await ctx.db.patch(f.asset!, { linked: true }); }
}
const ofAsk = (ctx: MutationCtx, ask: Id<"asks">) => ctx.db.query("askFiles").withIndex("by_ask", (q) => q.eq("ask", ask)).take(20);
/** Its test has them. From here on they go when that test's files do. */
export async function handOver(ctx: MutationCtx, ask: Id<"asks">) { for (const f of await ofAsk(ctx, ask)) await ctx.db.delete(f._id); }
async function erase(ctx: MutationCtx, f: Row) {
  const asset = f.asset && (await ctx.db.get(f.asset)), link = asset && (await ctx.db.query("runAssets").withIndex("by_asset", (q) => q.eq("asset", asset._id)).first());
  // A test that was made just before its request ended has it still. No request is left to end it with, so it goes when that test is over.
  if (link) await forgetFiles(ctx, link.run); else if (asset) await eraseAsset(ctx, asset);
  await ctx.db.delete(f._id);
}
/** Deletes the files of a request that won't start. */
export async function dropFiles(ctx: MutationCtx, ask: Id<"asks">) { for (const f of await ofAsk(ctx, ask)) await erase(ctx, f); }
/** For a team that is erased: some of its files, and whether there may be more. */
export async function eraseSome(ctx: MutationCtx, team: Id<"teams">) { const some = await ctx.db.query("askFiles").withIndex("by_team", (q) => q.eq("team", team)).take(50); for (const f of some) await erase(ctx, f); return some.length === 50; }

/** Every hour: addresses that ended, files no request named within a day, and those of requests that waited 30 days. Such a request has nothing left to audit, so it ends too. */
export const sweep = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db.query("askFiles").withIndex("by_until", (q) => q.lte("until", Date.now())).take(100);
    for (const f of old) {
      const a = f.ask && (await ctx.db.get(f.ask));
      if (a && !a.run && (await inputOf(ctx, a)) !== undefined) {
        await dropInput(ctx, a._id);
        // One that failed before a test had it can’t be tried again either.
        await ctx.db.patch(a._id, { input: undefined, secret: undefined, updatedAt: Date.now(), ...(a.state === "confirm_email" || a.state === "waiting_for_approval" || a.state === "failed" ? { state: "refused" as const, problem: "Its files were deleted after 30 days." } : {}) });
      }
      await erase(ctx, f);
    }
    if (old.length === 100) await ctx.scheduler.runAfter(0, internal.askFiles.sweep, {});
    return null;
  },
});
