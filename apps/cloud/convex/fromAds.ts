// What importing an ad from Google Ads and from Meta have in common: tidying text that came from an account, turning counts into
// rates, which days a number covers, and what is said when a provider refuses. No Convex functions here.
import { cut } from "./cut";
import { DAY, fail } from "./lib";
import { codeOf, sentence, tokenRefused, type Asked, type Proposal, type Provider } from "./providers";

export type Bag = Record<string, unknown>;
export const bag = (x: unknown): Bag => (x && typeof x === "object" && !Array.isArray(x) ? (x as Bag) : {});
export const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
export const str = (x: unknown): string => (typeof x === "string" ? x : typeof x === "number" ? String(x) : "");

/** Characters nobody sees, the ones the forms refuse (lib/subject-lines.ts and lib/ad-lines.ts in the web app). A test holds the lists together. */
const HIDDEN = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u2060-\u206f\u3164\uffa0\ufff9-\ufffb\p{Cs}\u{e0000}-\u{e007f}]/gu;
const seen = (t: string) => t.replace(HIDDEN, "").replace(UNSEEN, "");
/** A text from an account as one line, without hidden characters. */
export const oneLine = (x: unknown): string => seen(str(x)).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
/** The same with its line breaks kept. */
export const manyLines = (x: unknown): string => seen(str(x)).replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ").trim();
/** The start of a one-line text, for a list. */
export const short = (x: unknown, most: number): string => cut(oneLine(x), most).trim();

/** A web address an ad opens, or "" when the start of a test would refuse it. The same rule as the engine's `webAddress`, for an address written in full. */
export function webAddress(x: unknown): string {
  const text = oneLine(x);
  try {
    const u = new URL(text), host = u.hostname;
    return /^https?:$/.test(u.protocol) && !text.includes(" ") && !u.username && !u.password && (host.includes(".") || host === "localhost" || host.includes(":")) && text.length <= 2000 ? text : "";
  } catch { return ""; }
}

/** An id as both providers write theirs. Anything else is refused before it can reach an address or a query. */
export const idOf = (x: string): string => (/^\d{1,20}$/.test(x) ? x : fail("invalid", "That isn’t an account or an ad climbOS can read."));

/** Google's codes for an account that is closed or was never finished, and for climbOS's own project not being let in. */
const CLOSED = ["CUSTOMER_NOT_ENABLED", "INCOMPLETE_SIGNUP"], OURS = ["PROJECT_DISABLED", "MISSING_TOS", "SERVICE_ACCESS_DENIED", "CLOUD_PROJECT_NOT_UNDER_ORGANIZATION"];
/** The answer's body, or the reason there is none in plain words: what to do when it won't pass, and to try again only when that may help. */
export function read(provider: Provider, r: Asked): Bag {
  if (r.status >= 200 && r.status < 300 && r.json && typeof r.json === "object") return r.json as Bag;
  const code = codeOf(r.json), said = sentence(provider, r.status, code), like = (status: number) => said === sentence(provider, status, "");
  if (code === "CUSTOMER_NOT_FOUND") return accountGone();
  if (tokenRefused(provider, r.status, code) || like(401)) fail("ended", said);
  if (like(429)) fail("slow_down", said);
  if (code === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION") fail("not_approved", said);
  if (code === "NOT_ADS_USER") fail("no_ads", said);
  if (OURS.includes(code)) fail("not_approved", "Google isn’t letting climbOS read Google Ads right now. climbOS staff can fix it.");
  if (CLOSED.includes(code)) fail("closed", "That Google Ads account is closed or not active yet.");
  // Meta's codes for a missing permission can come with status 400.
  if (r.status === 403 || (provider === "meta" && /^(10|2\d\d)$/.test(code))) fail("no_access", "This connection can’t open that account. Pick another account, or connect again as someone who can.");
  return fail("offline", said);
}
export const accountGone = () => fail("not_found", "That ad account isn’t there any more. Pick another one.");
export const gone = () => fail("not_found", "That ad isn’t in the account any more. Pick another one.");

/** A count a provider gave, or null when it gave none. A missing count is never 0. */
export type Count = number | null;
export function countOf(x: unknown): Count {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() ? Number(x) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
const said = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
/** One rate, to one decimal: none without both counts or when the part is more than the whole, and an empty one when there are too few to say. */
export function rate(measure: Proposal["measure"], part: Count, whole: Count, least: number, of: string): Proposal[] {
  if (part === null || whole === null || part > whole) return [];
  return [{ measure, value: whole < least ? null : Math.round((part / whole) * 1000) / 10, counts: `${said(part)} of ${said(whole)} ${of}` }];
}
/** What the person should know about counts that are missing. `what` follows "how many". */
export function missing(provider: Provider, counts: [what: string, n: Count][], whose = "this ad on these days"): string[] {
  const name = provider === "meta" ? "Meta" : "Google Ads";
  if (counts.every(([, n]) => n === null)) return [`${name} has no numbers for ${whose}.`];
  return counts.filter(([, n]) => n === null).map(([what]) => `${name} didn’t say how many ${what}.`);
}

/** The whole days before today in the account's own time zone, which is how both providers count them. */
export function daysBack(days: number, zone: string, now = Date.now()): { from: string; to: string; note: string } {
  const today = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now), of = (type: string) => Number(parts.find((p) => p.type === type)!.value);
    return Date.UTC(of("year"), of("month") - 1, of("day"));
  };
  let start: number, note = `Days are in the account’s time zone, ${zone}.`;
  try { if (!zone) throw new Error("none"); start = today(zone); } catch { start = today("UTC"); note = "The account’s time zone couldn’t be read, so the days are picked in UTC."; }
  const day = (back: number) => new Date(start - back * DAY).toISOString().slice(0, 10);
  return { from: day(days), to: day(1), note };
}
