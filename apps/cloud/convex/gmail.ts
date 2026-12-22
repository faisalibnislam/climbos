// One person's mailbox: their drafts and sent emails, newsletters they received, and how many people answered an email. Reads only.
// A mailbox is full of other people's letters. Which email may be taken is decided here, from Gmail's own answer about it, and
// nothing about an email that was only listed is kept or logged.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { MOST_THREADS, THREADS_PER_CALL } from "./accountRules";
import { withToken } from "./connections";
import { cut } from "./cut";
import { bag, countOf, list as listOf, oneLine, read, short, str, type Bag } from "./fromAds";
import { DAY, fail, fromB64, text } from "./lib";
import { READS, taken, type Asker, type Taken } from "./providers";
import { MAX_SIZE, SERIES } from "./uploads";

export type Box = "drafts" | "sent" | "received";
export type Listed = { id: string; subject: string; from: string; at: number };
export const MOST_LISTED = 20;
/** The biggest email a test can read (`MAX_EMAIL` in the email package, which the cloud doesn't use). A test holds the two together. */
export const MOST_READ = 10 * 1024 * 1024;

const ROOT = `https://${READS.find((r) => r.host.startsWith("gmail."))!.host}/gmail/v1/users/me`;
/** What is asked about an email. Never its words: Gmail would send the first of them along, so the fields are named. */
const ABOUT = "id,threadId,labelIds,internalDate,sizeEstimate,payload/headers";
const HEADERS = ["Subject", "From", "Date", "Message-ID", "In-Reply-To", "References", "List-Unsubscribe", "List-Id", "List-Post", "X-Google-Group-Id"];
/** What shows that an email came by itself. */
const MACHINE = ["Auto-Submitted", "X-Autoreply", "Precedence", "X-Auto-Response-Suppress", "X-Failed-Recipients"];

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

/** An out-of-office message and the like. */
const automatic = ({ headers: h }: Mail) => [h["auto-submitted"], h["x-autoreply"]].some((x) => x !== undefined && !/^\s*no\b/i.test(x)) || /^\s*auto[_-]?reply/i.test(h.precedence ?? "") || /^\s*(?!none\b)\S/i.test(h["x-auto-response-suppress"] ?? "");
/** A mail server saying that an email didn't arrive, or that it is late. */
const fromServer = ({ headers: h }: Mail) => h["x-failed-recipients"] !== undefined || /^(?:(?:mailer-daemon|postmaster)@|microsoftexchange[0-9a-f]+@)/.test(addressOf(h.from ?? ""));
const late = ({ headers: h }: Mail) => /\(delay\)|^\s*(?:delivery )?delayed:/i.test(h.subject ?? "");

/** A forwarded email's subject in English, German, French, Spanish, Italian, Portuguese, Dutch, Swedish, Danish, Finnish, Polish, Turkish and Japanese, after any "Re:" or "[tag]". */
const PASSED_ON = /^\s*(?:(?:\[[^\]]{0,60}\]|(?:re|r|aw|antw|sv|odp|ref|res|ynt)(?:\[\d{1,3}\])?\s*[:：])\s*)*(?:fwd?|wg|tr|rv|i|enc|doorst|vb|vs|vl|pd|[iİ]lt|転送)\s*[:：]/iu;
/**
 * Whether this message may be imported, from its headers and its thread's. Header names are in lower case.
 * Something the person wrote: only when nobody else wrote before it, since an answer usually quotes the letter it answers.
 * What it quotes in its own words is looked at once it is fetched (`holdsAnother`).
 * Something they received: only bulk mail. A group puts the same headers on the letters people send it, so those that can be written to are left out, and so are answers.
 */
export function importable(box: Box, own: string, headers: Record<string, string>, earlierFrom: string[]): boolean {
  if (box !== "received") return !PASSED_ON.test(headers.subject ?? "") && earlierFrom.every((from) => addressOf(from) === own.toLowerCase());
  return bulk(headers) && !grouped(headers);
}
const bulk = (h: Record<string, string>) => /<[^<>\s]+>/.test(h["list-unsubscribe"] ?? "") || /<[^<>\s]+>/.test(h["list-id"] ?? "");
const grouped = (h: Record<string, string>) => h["in-reply-to"] !== undefined || h.references !== undefined || h["x-google-group-id"] !== undefined || /mailto:/i.test(h["list-post"] ?? "");
/** Who wrote before this email, as From lines: the person's own address for what Gmail says they wrote, and "" for anyone who can't be told. */
async function earlier(ask: Asker, own: string, m: Mail): Promise<string[]> {
  const answers = [m.headers["in-reply-to"], m.headers.references].filter((x) => x !== undefined);
  // A thread has the id of its first email.
  if (!answers.length && m.thread === m.id) return [];
  const before = ((await thread(ask, m.thread, ["From", "Message-ID", ...MACHINE])) ?? unread()).filter((x) => x.id !== m.id && !(x.at !== null && m.at !== null && x.at > m.at));
  // What it answers must be there to be judged: a letter that was deleted, or lies in another thread, is still quoted.
  const known = before.map((x) => x.headers["message-id"]?.trim()), named = answers.flatMap((a) => a.match(/<[^<>\s]+>/g) ?? [""]);
  // An automatic answer or a bounce isn't a letter, and one this email doesn't name isn't quoted in it.
  const letters = before.filter((x) => wrote(x) || !(automatic(x) || fromServer(x)) || named.includes(x.headers["message-id"]?.trim() ?? ""));
  return [...letters.map((x) => (wrote(x) ? own : "")), ...named.filter((id) => !known.includes(id)).map(() => "")];
}
/** Null when it may not be taken. `fresh` is an email of the person's own that starts its thread: anything it quotes is from elsewhere. */
async function mayTake(ask: Asker, own: string, box: Box, m: Mail): Promise<{ fresh: boolean } | null> {
  // What its own headers refuse needs no look at its thread.
  if (boxOf(m) !== box || !importable(box, own, m.headers, [])) return null;
  if (box === "received") return { fresh: false };
  const before = await earlier(ask, own, m);
  return importable(box, own, m.headers, before) ? { fresh: before.length === 0 } : null;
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
export const KEPT = /^(?:from|subject|date|reply-to|list-unsubscribe(?:-post)?|dkim-signature|authentication-results|mime-version|content-[\w-]+)$/;
/** The part before the @ in the results of the sender's checks. A sender often writes the reader's own address there. */
const PERSONS = /((?:smtp|header|envelope)[.-]\w+=)?"?[^\s@;:()"<>]{0,320}"?@/gi;
/** Bytes as text, one character each. */
function binary(b: Uint8Array): string { let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; }

/**
 * A way to unsubscribe as the email check reads it: a web address, a mail address, or neither. Its own addresses name the reader or hold a token
 * made for them, in the path, the query or the host itself, so only their kind is kept. Null when there is nothing to say.
 */
function leaving(name: string, value: string): string | null {
  if (name === "list-unsubscribe-post") return /List-Unsubscribe\s*=\s*One-Click/i.test(value) ? "List-Unsubscribe-Post: List-Unsubscribe=One-Click" : null;
  if (!value.trim()) return null;
  const ways = [...(/<\s*https:\/\/[^>\s]+\s*>/i.test(value) ? ["<https://climbos.invalid/unsubscribe>"] : []), ...(/<\s*mailto:[^>\s]+\s*>/i.test(value) ? ["<mailto:unsubscribe@climbos.invalid>"] : [])];
  return `List-Unsubscribe: ${ways.join(", ") || "<climbos.invalid>"}`;
}
/** Stands in for the id of the email this one answers. The checks ask only whether it is a reply. */
const ANSWERS = "In-Reply-To: <an-earlier-email@climbos.invalid>";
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
  let answers = false;
  if (lines.at(-1) === "") lines.pop();
  for (let i = 0; i < lines.length;) {
    const own = [lines[i++]!];
    while (i < lines.length && /^[ \t]/.test(lines[i]!)) own.push(lines[i++]!);
    const name = /^([!-9;-~]+)[ \t]*:/.exec(own[0]!)?.[1]?.toLowerCase();
    answers ||= name === "in-reply-to" || name === "references";
    if (!name || !KEPT.test(name)) continue;
    if (name.startsWith("list-")) { const line = leaving(name, own.join("").replace(/\r/g, " ").replace(/^[^:]*:/, "")); if (line) out.push(line); continue; }
    // A lone return inside a line starts a new header for some readers.
    for (const line of own) { const x = line.replace(/\r+$/, "").replace(/\r/g, " "); out.push(name === "authentication-results" ? x.replace(PERSONS, "$1@") : x); }
  }
  const head = [...out, ...(answers ? [ANSWERS] : []), "To: undisclosed-recipients:;", ""].join(eol), result = new Uint8Array(head.length + raw.length - body);
  for (let i = 0; i < head.length; i++) result[i] = head.charCodeAt(i);
  result.set(raw.subarray(body), head.length);
  return result;
}

const tooBig = (size: number) => { if (size > MAX_SIZE) fail("too_big", "That email is over 25 MB."); if (size > MOST_READ) fail("too_big", "That email is over 10 MB, the most climbOS can read."); };
const gone = () => fail("not_found", "That email isn’t in the mailbox any more. Pick another one.");
/** A header's value without comments, with encoded words and names put back together, as far as a file's name needs it. */
const plainly = (value: string) => value.replace(/\([^()]{0,200}\)/g, " ").replace(/"?\s*;\s*(?:file)?name\*[1-9]\d?\*?\s*=\s*"?/gi, "")
  .replace(/=\?[^?\s]{1,40}\?([bq])\?([^?\s]*)\?=\s*/gi, (all, how: string, x: string) => { try { return how.toLowerCase() === "b" ? atob(x) : unquoted(x); } catch { return all; } })
  .replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
const unquoted = (x: string) => x.replace(/=[ \t]*\r?\n/g, "").replace(/=([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
/** An email kept inside another, with someone's letter and addresses in it. */
const LETTER_TYPE = /^\s*(?:message\/|multipart\/digest|application\/(?:vnd\.ms-outlook|ms-tnef|vnd\.ms-tnef))/i, LETTER_NAME = /name[^;]*?(?:\.(?:eml|msg)|winmail\.dat)["\s]*(?:;|$)/i;
/** The same, wherever it stands: a part that is put together oddly is still found by its type. */
const LETTER_LINE = /^content-type[ \t]*:\s*(?:message\/[\w.-]+|multipart\/digest)[ \t]*(?:;|\r?$)/im;

/** How much of one text is looked at, before it is decoded. An action has 64 MB for everything, so the rest is never decoded or copied. */
const LOOKED_AT = 1_400_000, MOST_HEADERS = 256 * 1024;
type Found = { /** Another email is attached. */ inside: boolean; /** One of its texts is what `see` looks for. */ seen: boolean; /** Its parts can't be told apart. */ odd: boolean };
/** Goes through an email's parts, and shows `see` the start of each text, decoded, one at a time. `s` holds one byte a character. */
function readParts(s: string, see: ((text: string, html: boolean) => boolean) | null, out: Found = { inside: false, seen: false, odd: false }, depth = 0): Found {
  const blank = /^\r*\n|\n\r*\n/.exec(s), end = blank ? blank.index + blank[0].length : s.length, headers = new Map<string, string>();
  for (const line of s.slice(0, Math.min(end, MOST_HEADERS)).replace(/\r/g, "").replace(/\n[ \t]+/g, " ").split("\n")) { const h = /^([\w-]+)[ \t]*:(.*)$/.exec(line); if (h && !headers.has(h[1]!.toLowerCase())) headers.set(h[1]!.toLowerCase(), h[2]!); }
  const type = plainly(headers.get("content-type") ?? "text/plain").trim(), named = `${type}; ${plainly(headers.get("content-disposition") ?? "")}`;
  if (LETTER_TYPE.test(type) || LETTER_NAME.test(named)) out.inside = true;
  if (/^multipart\//i.test(type)) {
    const edge = /boundary\s*=\s*(?:"([^"]+)"|([^\s;"]+))/i.exec(headers.get("content-type")!), mark = `--${edge?.[1] ?? edge?.[2] ?? ""}`;
    if (!edge || depth > 20) { out.odd = true; return out; }
    const next = (from: number) => { let i = s.indexOf(mark, from); while (i > end && s[i - 1] !== "\n") i = s.indexOf(mark, i + mark.length); return i; };
    for (let from = next(end); from >= 0;) {
      const after = next(from + mark.length), line = s.indexOf("\n", from);
      if (line >= 0 && s.slice(from + mark.length, from + mark.length + 2) !== "--") readParts(s.slice(line + 1, after < 0 ? s.length : after), see, out, depth + 1);
      from = after;
    }
    return out;
  }
  if (!see || out.seen || !/^text\//i.test(type) || /^\s*attachment/i.test(headers.get("content-disposition") ?? "")) return out;
  const how = (headers.get("content-transfer-encoding") ?? "").trim().toLowerCase(), start = s.slice(end, end + LOOKED_AT);
  let words = start;
  if (how === "base64") { const x = start.replace(/[^A-Za-z0-9+/]/g, ""); words = atob(x.slice(0, x.length - (x.length % 4 === 1 ? 1 : 0))); }
  else if (how === "quoted-printable") words = unquoted(start);
  const bytes = new Uint8Array(words.length), charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(type)?.[1] ?? "utf-8";
  for (let i = 0; i < words.length; i++) bytes[i] = words.charCodeAt(i);
  let text: string;
  try { text = new TextDecoder(charset).decode(bytes); } catch { text = new TextDecoder().decode(bytes); }
  out.seen = see(text, /^text\/html/i.test(type));
  return out;
}

// What mail programs write around someone's email when it is forwarded or answered, in the languages of `PASSED_ON`.
const FORWARDED = "forwarded (?:message|by)|weitergeleiteten? nachricht|message transféré|mensaje reenviado|messaggio inoltrato|mensagem (?:en|reen)caminhada|doorgestuurd bericht|vidarebefordrat (?:meddelande|brev|mail)|videresendt (?:meddelelse|besked|melding|mail)|(?:edelleen)?(?:väli|lähe)tetty viesti|(?:przekazan|przekazywan|przesłan)\\S* (?:dalej )?wiadomoś\\S*|wiadomoś\\S* przekazan\\S*|(?:yönlendirilen|iletilen) (?:ileti|mesaj)|転送(?:された)?メッセージ";
const ORIGINAL = "original message|(?:ursprüngliche|original)[ -]?nachricht|message d['’]origine|message original|mensaje original|messaggio originale|mensagem original|(?:oorspronkelijk|origineel) bericht|ursprungligt meddelande|(?:oprindelig|opprinnelig) (?:meddelelse|besked|melding)|alkuperäinen viesti|oryginalna wiadomość|wiadomość oryginalna|(?:orijinal|özgün) (?:ileti|mesaj)|元のメッセージ";
/** "---- Forwarded message ----", or "Begin forwarded message:" on a line of its own. A plain sentence with the same words is neither. */
const BANNER = new RegExp(`^[-_—–]{2,}\\s*(?:${FORWARDED}|${ORIGINAL})|^(?:\\S+ ){0,3}(?:${FORWARDED})(?: alkaa)?\\s*[:：]$`, "iu");
/** The names at the start of the lines Outlook and Apple Mail write above a letter. "Sent" stands apart: trips, events and offers have a From, a Date and a Subject too. */
const label = (names: string) => new RegExp(`^(?:${names})\\s*[:：]`, "iu");
const FROM = label("from|von|de|da|van|från|fra|lähettäjä|od|kimden|gönderen|差出人|送信者"), SUBJECT = label("subject|betreff|objet|oggetto|asunto|assunto|onderwerp|ämne|emne|aihe|temat|konu|件名");
const SENT = label("sent|gesendet|envoyé|inviato|enviad[oa](?: em| el)?|verzonden|skickat|sendt|lähetetty|wysłano|gönderildi|gönderme tarihi|送信日時"), DATE = label("date|datum|data|fecha|dato|päivämäärä|päiväys|tarih|日付|日時"), TO = label("to|an|à|a|para|aan|till|til|vastaanottaja|do|kime|宛先");
/** Whether the lines from here on are such a block. Its list of recipients can be long. */
function block(all: Line[], at: number): boolean {
  if (!FROM.test(all[at]!.bare)) return false;
  // A From with an address, a Sent line, or a To that doesn't follow From at once, as it does for a trip or a price.
  let letter = /\S@\S/.test(all[at]!.bare), date = false, subject = false, to = false;
  for (let k = 1; k <= (to ? 200 : 7) && at + k < all.length; k++) {
    const line = all[at + k]!.bare;
    if (SENT.test(line)) letter = date = true;
    else if (DATE.test(line)) date = true;
    else if (SUBJECT.test(line)) subject = true;
    else if (TO.test(line)) { to = true; if (k > 1) letter = true; }
    if (letter && date && subject) return true;
  }
  return false;
}
/** "wrote" in the languages where a name can follow it. In English it ends the line. */
const SAID = /(?:^|\s)(?:schrieb|écrit|scritto|escribió|escreveu|schreef|skrev|kirjoitti|napisał\S*|yazdı)(?=\s|[:：]|$)/iu, WROTE = /\bwrote\b/i, WROTE_LAST = /\bwrote\s*[:：]$/i;
const ADDRESS = /[<[](?:mailto:)?[^\s<>@[\]]+@[^\s<>@[\]]+[>\]]/, ADDRESS_LAST = /@[^\s<>@[\]]+[>\]]\s*[:：]$/, CLOCK = /(?:^|[^\d])\d{1,2}[:.h]\d\d(?!\d)/;
/** How the line above an answer's quote starts: "On", or the date itself. */
const OPENS = /^(?:(?:on|am|le|il|el|em|op|den|w dniu)\s|\d)/iu, DAY_IN = /\d|\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i;
/** Whether a line that ends in a colon says who wrote what follows, as mail programs do. `next`: a quoted line follows. `joined`: it was more than one line. */
function names(line: string, next: boolean, joined: boolean): boolean {
  const who = ADDRESS.test(line), when = CLOCK.test(line), opens = OPENS.test(line), said = SAID.test(line);
  if (who && (said || WROTE.test(line))) return true;
  // Without "wrote" in a language known here: a date in its first words and an address at its end. "Join on Tuesday at 14:30 with Anna <…>:" has only one.
  if (who && when && ADDRESS_LAST.test(line) && (opens || /[\d,]|[^\x00-\x7f]/.test(line.replace(/\d{1,2}[:.h]\d\d/g, "").split(" ").slice(0, 3).join(" ")))) return true;
  // Without an address: "On Tue, 1 Dec 2026, Alice wrote:", but not "On 5 January our founder wrote:".
  if (!opens || !(said || (WROTE_LAST.test(line) && /,|\b\d{4}\b|\byou wrote/i.test(line) && !/\b(?:our|my)(?: \S+){1,2} wrote|\bwe wrote/i.test(line)))) return false;
  return (next && DAY_IN.test(line)) || (when && !(joined && /[.!?] /.test(line.replace(/\b\S{1,4}\. /g, " "))));
}
/** Boxes mail programs put a quoted or forwarded email in. Gmail's own quote button makes a blockquote, which is only a quotation. An empty box holds nothing. */
const BOXES = /<div\b[^<>]{0,500}?\b(?:class|id)\s*=\s*["']?[^"'<>]{0,200}?(?:gmail_quote|gmail_attr|moz-forward-container|moz-cite-prefix|divRplyFwdMsg|yahoo_quoted|protonmail_quote|OutlookMessageHeader)(?![^<>]*>\s*(?:<br\b[^<>]*>\s*)*<\/div>)/i;

/** Without everything between these two. What never ends is left in, so nothing after it is overlooked. */
function without(html: string, opens: string, closes: string): string {
  const low = html.toLowerCase(), out: string[] = [];
  let at = 0;
  for (let from = low.indexOf(opens); from >= 0; from = low.indexOf(opens, at)) { const end = low.indexOf(closes, from); if (end < 0) break; out.push(html.slice(at, from)); at = end + closes.length; }
  return at ? `${out.join(" ")} ${html.slice(at)}` : html;
}
function wordsOf(html: string, kept: boolean): string {
  const bare = [["<!--", "-->"], ["<style", "</style"], ["<script", "</script"], ["<title", "</title"]].reduce((x, [opens, closes]) => without(x, opens!, closes!), html);
  return (kept ? bare : bare.replace(/\s+/g, " ")).replace(/<blockquote\b[^<>]*>/gi, "\n> ").replace(/<(?:br|hr|\/?(?:div|p|tr|li|ul|ol|table|h[1-6]|pre|blockquote))\b[^<>]*>/gi, "\n").replace(/<\/?t[dh]\b[^<>]*>/gi, " ").replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&#(x?)([0-9a-f]{1,6});/gi, (all, x: string, n: string) => { try { return String.fromCodePoint(parseInt(n, x ? 16 : 10)); } catch { return all; } })
    .replace(/&(nbsp|lt|gt|quot|apos|amp|[a-z]+);/gi, (all, n: string) => ({ nbsp: " ", lt: "<", gt: ">", quot: "\"", apos: "'", amp: "&" })[n.toLowerCase()] ?? LETTERS(all));
}
/** &eacute; and its like, which old mail programs write. */
const LETTERS = (entity: string) => { const [, letter, mark] = /^&([a-z])(acute|grave|circ|uml|cedil|ring|tilde);$/i.exec(entity) ?? []; return letter ? (letter + { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", cedil: "\u0327", ring: "\u030a", tilde: "\u0303" }[mark!.toLowerCase()]!).normalize("NFC") : entity; };

type Line = { quoted: boolean; bare: string };
/** Whether these words hold an email that was forwarded or answered. `answer` is an email whose subject says that it answers one. */
function quotes(text: string, answer: boolean): boolean {
  const all: Line[] = [];
  for (const raw of text.normalize("NFC").split("\n")) {
    const line = cut(oneLine(raw.slice(0, 2000)), 400), quoted = line.startsWith(">");
    if (line) all.push({ quoted, bare: line.replace(/^[>|*\s]+/, "").replace(/\*/g, "") });
  }
  return all.some(({ bare, quoted }, i) => {
    if ((answer && quoted) || BANNER.test(bare) || block(all, i)) return true;
    // A mail program breaks a long line in two or three.
    return /[:：]$/.test(bare) && [0, 1, 2].some((n) => {
      if (n > i) return false;
      const line = all.slice(i - n, i + 1).map((x) => x.bare).join(" ");
      return (n === 0 || OPENS.test(line)) && line.length <= 400 && names(line, all[i + 1]?.quoted === true, n > 0);
    });
  });
}
const holdsAnother = (text: string, html: boolean, answer: boolean) => (html ? BOXES.test(text) || quotes(wordsOf(text, false), answer) || quotes(wordsOf(text, true), answer) : quotes(text, answer));
const ANSWER = /^\s*(?:\[[^\]]{0,60}\]\s*)*(?:re|aw|antw|sv|vs|odp|res|ynt)(?:\[\d{1,3}\])?\s*[:：]/i;

type Picked = { id: string; name: string; /** See `mayTake`. */ fresh: boolean; /** Its subject says that it answers another. */ answer: boolean };
/** The email with this id, once it is sure it may be taken. The id and the box come from a browser. */
async function checked(ask: Asker, own: string, box: Box, id: string): Promise<Picked> {
  const m = (await mail(ask, id)) ?? gone();
  const may = await mayTake(ask, own, box, m);
  if (!may) {
    if (box === "received" && boxOf(m) === box && bulk(m.headers)) fail("forbidden", "That email came through a group, so climbOS can’t tell whether it’s a newsletter or a letter. If it’s a newsletter, save it as an .eml file and upload it.");
    return fail("forbidden", "That email can’t be imported. climbOS imports your own drafts and sent emails, and newsletters. If this is one, save it as an .eml file and upload it.");
  }
  tooBig(m.size);
  return { id, ...may, answer: ANSWER.test(m.headers.subject ?? ""), name: `${cut(oneLine(oneLine(m.headers.subject).replace(/[\\/:*?"<>|]/g, " ")), 100).trim() || "Email"}.eml` };
}
/** Its bytes, stripped. Only for one that was `checked`. */
async function bytesOf(ask: Asker, { id, fresh, answer }: Picked): Promise<Uint8Array> {
  const r = await ask(`${ROOT}/messages/${idOf(id)}?${new URLSearchParams({ format: "raw", fields: "raw" })}`);
  if (r.status === 404) gone();
  const { raw } = read("gmail", r);
  if (typeof raw !== "string" || !raw) return unread();
  tooBig(Math.floor((raw.length * 3) / 4) - 2);
  let bytes: Uint8Array;
  try { bytes = fromB64(raw); } catch { return unread(); }
  tooBig(bytes.length);
  const all = binary(bytes);
  let found: Found;
  // Someone's own text can be too odd for this. That is said, and never passed over.
  try { found = readParts(all, fresh ? (text, html) => holdsAnother(text, html, answer) : null); } catch { found = { inside: false, seen: false, odd: true }; }
  if (found.inside || LETTER_LINE.test(all)) fail("forbidden", "That email has another email attached, so it can’t be imported.");
  if (found.seen) fail("forbidden", "That email seems to hold someone else’s email, forwarded or quoted, so it can’t be imported. Put only your own words in a new draft and pick that. If it’s all yours, save it as an .eml file and upload it.");
  if (fresh && found.odd) fail("unreadable", "That email couldn’t be read well enough to import it. Save it as an .eml file and upload it.");
  return stripEmail(bytes);
}
export async function takeMail(ask: Asker, own: string, box: Box, id: string): Promise<{ name: string; bytes: Uint8Array }> {
  const picked = await checked(ask, own, box, id);
  return { name: picked.name, bytes: await bytesOf(ask, picked) };
}

const plainSubject = (x: string) => oneLine(oneLine(x).replace(/["\\]/g, " "));
/** One page of the emails the person started with this subject in these days: how many, how many a person answered, how many bounced. `next` holds how many were looked at. */
export async function countReplies(ask: Asker, own: string, subject: string, days: number, page?: string): Promise<{ sent: number; replied: number; bounced: number; next?: string }> {
  const title = text(plainSubject(subject), "The subject", 500);
  if (!Number.isInteger(days) || days < 1 || days > 365) fail("invalid", "Pick between 1 and 365 days.");
  const [, seen = "0", token] = page === undefined ? [] : /^(\d{1,3})\.(.+)$/s.exec(page) ?? noPage(), done = Number(seen);
  if (token !== undefined) pageOf(token);
  if (done >= MOST_THREADS) noPage();
  const q = `in:sent subject:"${title}" newer_than:${days}d`, since = Date.now() - days * DAY;
  const found = read("gmail", await ask(`${ROOT}/threads?${new URLSearchParams({ q, maxResults: String(Math.min(THREADS_PER_CALL, MOST_THREADS - done)), fields: "threads/id,nextPageToken,resultSizeEstimate", ...(token === undefined ? {} : { pageToken: token }) })}`));
  const more = str(found.nextPageToken), about = countOf(found.resultSizeEstimate);
  // Gmail leaves the list out when there is nothing. A first page that says there are some, or doesn't say, isn't 0.
  if (!Array.isArray(found.threads) && !more && (token === undefined ? about !== 0 : about === null)) unread();
  const ids = listOf(found.threads).slice(0, THREADS_PER_CALL).map((x) => str(bag(x).id)).filter(Boolean), sum = { sent: 0, replied: 0, bounced: 0 };
  for (const all of await each(ids, (id) => thread(ask, id, ["Subject", "From", ...MACHINE]))) {
    if (!all) continue; // deleted since
    const [first, ...later] = all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    // The search also finds answers in other people's threads, longer subjects, and follow-ups to something older.
    if (!first?.labels.includes("SENT") || (first.at ?? 0) < since || plainSubject(first.headers.subject ?? "").toLowerCase() !== title.toLowerCase()) continue;
    const back = later.filter((m) => !wrote(m) && !m.labels.includes("SPAM") && addressOf(m.headers.from ?? "") !== own.toLowerCase());
    sum.sent++;
    if (back.some((m) => fromServer(m) && !late(m))) sum.bounced++;
    if (back.some((m) => !fromServer(m) && !automatic(m))) sum.replied++;
  }
  // An empty page counts as one, so the pages always come to an end.
  const now = done + Math.max(ids.length, 1);
  return { ...sum, ...(more && now < MOST_THREADS ? { next: `${now}.${more}` } : {}) };
}

const at = { token: v.string(), team: v.id("teams"), id: v.id("connections") }, box = v.union(v.literal("drafts"), v.literal("sent"), v.literal("received"));
type At = { token: string; team: Id<"teams">; id: Id<"connections"> };
/** Asks as the mailbox's own person. Anyone else is refused before a request. */
async function asker(ctx: ActionCtx, a: At): Promise<{ by: Asker; subject: string }> {
  const { ask, row } = await withToken(ctx, { token: a.token, team: a.team, id: a.id, provider: "gmail" });
  return { by: ask, subject: row.subject };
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
    const { by, subject } = await asker(ctx, a), own = a.box === "received" ? "" : await ownOf(by), picked: Picked[] = [], kept: { file: Id<"_storage">; name: string; size: number }[] = [], files: Taken["files"] = [];
    for (const id of ids) picked.push(await checked(by, own, a.box, id));
    // One that turns out to hold a letter, or can't be fetched, leaves none of them behind.
    try {
      for (const one of picked) { const bytes = await bytesOf(by, one); kept.push({ file: await ctx.storage.store(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: MIME })), name: one.name, size: bytes.length }); }
      for (const { file, name, size } of kept) files.push({ id: await ctx.runMutation(internal.assets.add, { token: a.token, team: a.team, file, name, mime: MIME, size }), name, mime: MIME, size });
    } catch (e) {
      // Those already added are uploads no test uses, which go within a day.
      for (const { file } of kept.slice(files.length)) await ctx.storage.delete(file).catch(() => { /* `add` deletes a file it refuses */ });
      throw e;
    }
    return { fields: {}, files, pictures: [], notes: ["Imported without its list of recipients. Names and addresses in its text stay, such as “Sent to you@…”. Check them before you share the report."], origin: { provider: "gmail", connection: a.id, account: subject, item: first } };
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
