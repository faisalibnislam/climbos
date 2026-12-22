// One person's mailbox: their drafts and sent emails, newsletters they received, and how many people answered an email. Reads only.
// A mailbox is full of other people's letters. Which email may be taken is decided here, from Gmail's own answer about it, and
// nothing about an email that was only listed is kept or logged.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { withToken } from "./connections";
import { cut } from "./cut";
import { bag, countOf, list as listOf, oneLine, read, short, str, type Bag } from "./fromAds";
import { DAY, fail, fromB64, text } from "./lib";
import { ask, READS, taken, type Asker, type Taken } from "./providers";
import { MAX_SIZE, SERIES } from "./uploads";

export type Box = "drafts" | "sent" | "received";
export type Listed = { id: string; subject: string; from: string; at: number };
export const MOST_LISTED = 20, MOST_THREADS = 300, THREADS_PER_CALL = 50;
/** The biggest email a test can read (`MAX_EMAIL` in the email package, which the cloud doesn't use). A test holds the two together. */
export const MOST_READ = 10 * 1024 * 1024;

const ROOT = `https://${READS.find((r) => r.host.startsWith("gmail."))!.host}/gmail/v1/users/me`;
/** What is asked about an email. Never its words: Gmail would send the first of them along, so the fields are named. */
const ABOUT = "id,threadId,labelIds,internalDate,sizeEstimate,payload/headers";
const HEADERS = ["Subject", "From", "Date", "Message-ID", "In-Reply-To", "References", "List-Unsubscribe", "List-Id", "List-Post", "X-Google-Group-Id"];
const REPLY_HEADERS = ["Subject", "From", "Auto-Submitted", "X-Autoreply", "X-Failed-Recipients"];

/** The search for one box, or null while too little is typed to look through received mail. Nothing typed can reach outside the inbox. */
export function query(box: Box, typed: string): string | null {
  if (box !== "received") return `in:${box}`;
  const words = typed.normalize("NFKC").replace(/\b(?:in|from|label|is|has)\s*:/gi, " ").replace(/[^\p{L}\p{M}\p{N}@.'&]+/gu, " ").replace(/(?<!\S)(?:or|around)(?!\S)/gi, " ").replace(/\s+/g, " ").trim();
  return (words.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3 ? null : `in:inbox ${cut(words, 150).trim()}`;
}

/** An email as Gmail describes it. Header names are in lower case. */
type Mail = { id: string; thread: string; labels: string[]; at: number | null; size: number; headers: Record<string, string> };
function mailOf(x: unknown): Mail {
  const m = bag(x), headers: Record<string, string> = {};
  for (const h of listOf(bag(m.payload).headers).map(bag)) { const name = str(h.name).toLowerCase(); headers[name] = headers[name] === undefined ? str(h.value) : `${headers[name]}, ${str(h.value)}`; }
  return { id: str(m.id), thread: str(m.threadId), labels: listOf(m.labelIds).map(str), at: countOf(m.internalDate), size: countOf(m.sizeEstimate) ?? 0, headers };
}
/** The address in a From line, without the name in front of it. */
const addressOf = (from: string) => (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
/** Gmail puts these two labels on what the person wrote, and nobody can put them on anything else. A From line can say anything. */
const wrote = (m: Mail) => m.labels.includes("SENT") || m.labels.includes("DRAFT");
/** Where an email lies, from its labels. Nothing in Trash or Spam is climbOS's business, and no chat is an email. */
const boxOf = (m: Mail): Box | null => (m.labels.some((l) => l === "TRASH" || l === "SPAM" || l === "CHAT") ? null : m.labels.includes("DRAFT") ? "drafts" : m.labels.includes("SENT") ? "sent" : "received");

const about = (names: string[], fields: string) => new URLSearchParams([["format", "metadata"], ["fields", fields], ...names.map((n) => ["metadataHeaders", n])]);
const idOf = (x: string) => (/^[\w-]{1,64}$/.test(x) ? x : fail("invalid", "That isn’t an email climbOS can read."));
const noPage = () => fail("invalid", "That page of the mailbox can’t be read. Start again.");
const pageOf = (x: string) => (/^[\w=.~-]{1,500}$/.test(x) ? x : noPage());
/** A few at a time: Gmail refuses a person's requests when too many run at once. */
async function each<A, B>(all: A[], go: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = [];
  for (let i = 0; i < all.length; i += 5) out.push(...await Promise.all(all.slice(i, i + 5).map(go)));
  return out;
}
/** The email, or null when it isn't there any more. */
async function mail(ask: Asker, id: string): Promise<Mail | null> {
  const r = await ask(`${ROOT}/messages/${idOf(id)}?${about(HEADERS, ABOUT)}`);
  return r.status === 404 ? null : mailOf(read("gmail", r));
}
async function thread(ask: Asker, id: string, names: string[]): Promise<Mail[] | null> {
  const r = await ask(`${ROOT}/threads/${idOf(id)}?${about(names, `id,messages(${ABOUT})`)}`);
  if (r.status === 404) return null;
  const { messages } = read("gmail", r);
  return Array.isArray(messages) && messages.length ? messages.map(mailOf) : unread();
}
const unread = (): never => fail("offline", "Google couldn’t be read just now. Try again in a minute.");
/** The mailbox's own address. */
const ownOf = async (ask: Asker) => str(read("gmail", await ask(`${ROOT}/profile`)).emailAddress) || unread();

const PASSED_ON = /^\s*(?:fwd?|wg|tr|rv)\s*:/i;
/**
 * Whether this message may be imported, from its headers and its thread's. Header names are in lower case.
 * Something the person wrote: only when nobody else wrote before it, since an answer usually quotes the letter it answers.
 * Something they received: only bulk mail. A group puts the same headers on the letters people send it, so those that can be written to are left out, and so are answers.
 */
export function importable(box: Box, own: string, headers: Record<string, string>, earlierFrom: string[]): boolean {
  if (box !== "received") return !PASSED_ON.test(headers.subject ?? "") && earlierFrom.every((from) => addressOf(from) === own.toLowerCase());
  if (headers["in-reply-to"] !== undefined || headers.references !== undefined || headers["x-google-group-id"] !== undefined || /mailto:/i.test(headers["list-post"] ?? "")) return false;
  return /<[^<>\s]+>/.test(headers["list-unsubscribe"] ?? "") || /<[^<>\s]+>/.test(headers["list-id"] ?? "");
}
/** Who wrote before this email, as From lines: the person's own address for what Gmail says they wrote, and "" for anyone who can't be told. */
async function earlier(ask: Asker, own: string, m: Mail): Promise<string[]> {
  const answers = [m.headers["in-reply-to"], m.headers.references].filter((x) => x !== undefined);
  // A thread has the id of its first email.
  if (!answers.length && m.thread === m.id) return [];
  const before = ((await thread(ask, m.thread, ["From", "Message-ID"])) ?? unread()).filter((x) => x.id !== m.id && !(x.at !== null && m.at !== null && x.at > m.at));
  // What it answers must be there to be judged: a letter that was deleted, or lies in another thread, is still quoted.
  const known = before.map((x) => x.headers["message-id"]?.trim()), named = answers.flatMap((a) => a.match(/<[^<>\s]+>/g) ?? [""]);
  return [...before.map((x) => (wrote(x) ? own : "")), ...named.filter((id) => !known.includes(id)).map(() => "")];
}
async function mayTake(ask: Asker, own: string, box: Box, m: Mail): Promise<boolean> {
  if (boxOf(m) !== box) return false;
  // What its own headers refuse needs no look at its thread.
  return importable(box, own, m.headers, []) && (box === "received" || importable(box, own, m.headers, await earlier(ask, own, m)));
}

export async function listMail(ask: Asker, box: Box, typed: string, page?: string): Promise<{ items: Listed[]; next?: string }> {
  const q = query(box, typed), at = page === undefined ? undefined : pageOf(page);
  if (q === null) return { items: [] };
  const own = box === "received" ? "" : await ownOf(ask);
  const found = read("gmail", await ask(`${ROOT}/messages?${new URLSearchParams({ q, maxResults: String(MOST_LISTED), ...(at === undefined ? {} : { pageToken: at }) })}`)), next = str(found.nextPageToken);
  const items = await each(listOf(found.messages).slice(0, MOST_LISTED).map((x) => str(bag(x).id)).filter(Boolean), async (id): Promise<Listed[]> => {
    const m = await mail(ask, id);
    if (!m || !(await mayTake(ask, own, box, m))) return [];
    const when = m.at ?? Date.parse(m.headers.date ?? "");
    return Number.isFinite(when) ? [{ id, subject: short(m.headers.subject, 200) || "No subject", from: short(m.headers.from, 200), at: when }] : [];
  });
  return { items: items.flat(), ...(next ? { next } : {}) };
}

/** The headers an imported email keeps: who it is from, what it is called, and what the checks and the reader need. Every other one goes, known or not. */
export const KEPT = /^(?:from|subject|date|reply-to|list-[\w-]+|dkim-signature|authentication-results|mime-version|content-[\w-]+)$/;
/** The part before the @ in the results of the sender's checks. A sender often writes the reader's own address there. */
const PERSONS = /((?:smtp|header|envelope)[.-]\w+=)?"?[^\s@;:()"<>]{0,320}"?@/gi;
const latin1 = new TextDecoder("latin1");
/** Bytes as text, one character each. "latin1" is windows-1252 to a decoder, which reads some bytes as other characters. */
function binary(b: Uint8Array): string { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; }

/** The raw email without its recipients and its route. Only the header block is touched. */
export function stripEmail(raw: Uint8Array): Uint8Array {
  // The headers end at the first line with nothing on it but its end, as the email reader sees it.
  let end = raw.length, body = raw.length;
  for (let i = 0, from = 0; i < raw.length; i++) {
    if (raw[i] !== 10) continue;
    let k = from;
    while (raw[k] === 13) k++;
    if (k === i) { end = from; body = from; break; }
    from = i + 1;
  }
  const lines = binary(raw.subarray(0, end)).split("\n"), eol = lines[0]!.endsWith("\r") ? "\r\n" : "\n", out: string[] = [];
  if (lines.at(-1) === "") lines.pop();
  for (let i = 0; i < lines.length;) {
    const own = [lines[i++]!];
    while (i < lines.length && /^[ \t]/.test(lines[i]!)) own.push(lines[i++]!);
    const name = /^([!-9;-~]+)[ \t]*:/.exec(own[0]!)?.[1]?.toLowerCase();
    if (!name || !KEPT.test(name)) continue;
    // A lone return inside a line starts a new header for some readers.
    for (const line of own) { const x = line.replace(/\r+$/, "").replace(/\r/g, " "); out.push(name === "authentication-results" ? x.replace(PERSONS, "$1@") : x); }
  }
  const head = [...out, "To: undisclosed-recipients:;", ""].join(eol), result = new Uint8Array(head.length + raw.length - body);
  for (let i = 0; i < head.length; i++) result[i] = head.charCodeAt(i);
  result.set(raw.subarray(body), head.length);
  return result;
}

const tooBig = (size: number) => { if (size > MAX_SIZE) fail("too_big", "That email is over 25 MB."); if (size > MOST_READ) fail("too_big", "That email is over 10 MB, the most climbOS can read."); };
const gone = () => fail("not_found", "That email isn’t in the mailbox any more. Pick another one.");
/** A part that is itself an email, with someone's letter and addresses inside. */
const INSIDE = /^content-type[ \t]*:\s*(?:message\/|multipart\/digest)|name\*?\d*\*?\s*=\s*[^\r\n]{0,300}\.eml\b/im;

/** The email with this id, once it is sure it may be taken. The id and the box come from a browser. */
async function checked(ask: Asker, own: string, box: Box, id: string): Promise<{ id: string; name: string }> {
  const m = (await mail(ask, id)) ?? gone();
  if (!(await mayTake(ask, own, box, m))) fail("forbidden", "That email can’t be imported. climbOS imports your own drafts and sent emails, and newsletters.");
  tooBig(m.size);
  return { id, name: `${cut(oneLine(oneLine(m.headers.subject).replace(/[\\/:*?"<>|]/g, " ")), 100).trim() || "Email"}.eml` };
}
/** Its bytes, stripped. Only for one that was `checked`. */
async function bytesOf(ask: Asker, id: string): Promise<Uint8Array> {
  const r = await ask(`${ROOT}/messages/${idOf(id)}?${new URLSearchParams({ format: "raw", fields: "raw" })}`);
  if (r.status === 404) gone();
  const { raw } = read("gmail", r);
  if (typeof raw !== "string" || !raw) return unread();
  tooBig(Math.floor((raw.length * 3) / 4) - 2);
  let bytes: Uint8Array;
  try { bytes = fromB64(raw); } catch { return unread(); }
  tooBig(bytes.length);
  if (INSIDE.test(latin1.decode(bytes))) fail("forbidden", "That email has another email attached, so it can’t be imported.");
  return stripEmail(bytes);
}
export async function takeMail(ask: Asker, own: string, box: Box, id: string): Promise<{ name: string; bytes: Uint8Array }> {
  const { name } = await checked(ask, own, box, id);
  return { name, bytes: await bytesOf(ask, id) };
}

/** What the counts leave out, to be said beside them. */
export const NOT_COUNTED = "Automatic answers and bounced emails don’t count as replies. Up to 300 emails are counted.";
const plainSubject = (x: string) => oneLine(oneLine(x).replace(/["\\]/g, " "));
/** Whether something came by itself, such as an out-of-office message. */
const automatic = (h: Record<string, string>) => [h["auto-submitted"], h["x-autoreply"]].some((x) => x !== undefined && !/^\s*no\b/i.test(x));
/** One page of the emails the person started with this subject in these days: how many, how many a person answered, how many bounced. `next` holds how many were looked at. */
export async function countReplies(ask: Asker, own: string, subject: string, days: number, page?: string): Promise<{ sent: number; replied: number; bounced: number; next?: string }> {
  const title = text(plainSubject(subject), "The subject", 500);
  if (!Number.isInteger(days) || days < 1 || days > 365) fail("invalid", "Pick between 1 and 365 days.");
  const [, seen = "0", token] = page === undefined ? [] : /^(\d{1,3})\.(.+)$/s.exec(page) ?? noPage(), done = Number(seen);
  if (token !== undefined) pageOf(token);
  if (done >= MOST_THREADS) noPage();
  const q = `in:sent subject:"${title}" newer_than:${days}d`, since = Date.now() - days * DAY;
  const found = read("gmail", await ask(`${ROOT}/threads?${new URLSearchParams({ q, maxResults: String(Math.min(THREADS_PER_CALL, MOST_THREADS - done)), fields: "threads/id,nextPageToken,resultSizeEstimate", ...(token === undefined ? {} : { pageToken: token }) })}`));
  // Gmail leaves the list out when there is nothing. Without its number too, it said nothing, which isn't 0.
  if (!Array.isArray(found.threads) && countOf(found.resultSizeEstimate) === null) unread();
  const ids = listOf(found.threads).slice(0, THREADS_PER_CALL).map((x) => str(bag(x).id)).filter(Boolean), sum = { sent: 0, replied: 0, bounced: 0 };
  for (const all of await each(ids, (id) => thread(ask, id, REPLY_HEADERS))) {
    if (!all) continue; // deleted since
    const [first, ...later] = all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    // The search also finds answers in other people's threads, longer subjects, and follow-ups to something older.
    if (!first?.labels.includes("SENT") || (first.at ?? 0) < since || plainSubject(first.headers.subject ?? "").toLowerCase() !== title.toLowerCase()) continue;
    const back = later.filter((m) => !wrote(m) && !m.labels.includes("SPAM") && addressOf(m.headers.from ?? "") !== own.toLowerCase());
    const bounce = (m: Mail) => m.headers["x-failed-recipients"] !== undefined || /^(?:mailer-daemon|postmaster)@/.test(addressOf(m.headers.from ?? ""));
    sum.sent++;
    if (back.some(bounce)) sum.bounced++;
    if (back.some((m) => !bounce(m) && !automatic(m.headers))) sum.replied++;
  }
  const more = str(found.nextPageToken), now = done + ids.length;
  return { ...sum, ...(more && ids.length && now < MOST_THREADS ? { next: `${now}.${more}` } : {}) };
}

const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, box = v.union(v.literal("drafts"), v.literal("sent"), v.literal("received"));
type At = { token: string; team: Id<"teams">; id: Id<"connections"> };
/** Asks as the mailbox's own person. Anyone else is refused before a request. */
async function asker(ctx: ActionCtx, a: At): Promise<{ by: Asker; subject: string }> {
  const { access, row } = await withToken(ctx, { token: a.token, team: a.team, id: a.id, provider: "gmail" });
  return { by: (url, init) => ask(url, { ...init, token: access }), subject: row.subject };
}

export const list = internalAction({
  args: { ...at, box, typed: v.optional(v.string()), page: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object({ id: v.string(), subject: v.string(), from: v.string(), at: v.number() })), next: v.optional(v.string()) }),
  handler: async (ctx, a): Promise<{ items: Listed[]; next?: string }> => await listMail((await asker(ctx, a)).by, a.box, a.typed ?? "", a.page),
});

const MIME = "message/rfc822";
/** One email, or a sequence in the order it was picked. All are checked before any is fetched. */
export const take = internalAction({
  args: { ...at, box, messages: v.array(v.string()) }, returns: taken,
  handler: async (ctx, a): Promise<Taken> => {
    const ids = a.messages, first = ids[0] ?? fail("invalid", "Pick an email first.");
    if (ids.length !== 1 && (ids.length < SERIES.least || ids.length > SERIES.most)) fail("invalid", `A sequence has ${SERIES.least} to ${SERIES.most} emails.`);
    if (new Set(ids).size !== ids.length) fail("invalid", "Pick each email once.");
    ids.forEach(idOf);
    const { by, subject } = await asker(ctx, a), own = a.box === "received" ? "" : await ownOf(by), picked: { id: string; name: string }[] = [], files: Taken["files"] = [];
    for (const id of ids) picked.push(await checked(by, own, a.box, id));
    for (const { id, name } of picked) {
      const bytes = await bytesOf(by, id), file = await ctx.storage.store(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: MIME }));
      try {
        files.push({ id: await ctx.runMutation(internal.assets.add, { token: a.token, team: a.team, file, name, mime: MIME, size: bytes.length }), name, mime: MIME, size: bytes.length });
      } catch (e) {
        await ctx.storage.delete(file).catch(() => { /* `add` deletes a file it refuses */ });
        throw e;
      }
    }
    return { fields: {}, files, pictures: [], notes: ["Imported without its recipients."], origin: { provider: "gmail", connection: a.id, account: subject, item: first } };
  },
});

export const replies = internalAction({
  args: { ...at, subject: v.string(), days: v.number(), page: v.optional(v.string()) },
  returns: v.object({ sent: v.number(), replied: v.number(), bounced: v.number(), next: v.optional(v.string()) }),
  handler: async (ctx, a): Promise<{ sent: number; replied: number; bounced: number; next?: string }> => {
    const { by } = await asker(ctx, a);
    return await countReplies(by, await ownOf(by), a.subject, a.days, a.page);
  },
});
