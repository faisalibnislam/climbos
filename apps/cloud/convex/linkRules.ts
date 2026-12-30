// What a shared link asks of whoever opens it: a password, a last day, and whether files can be had from it. One piece for reports, combined reports, reviews, results and client pages.
// Every function that answers a link looks here first, so the web server can't forget to.
import { type Infer, v } from "convex/values";
import { DAY, fail, hmac, HOUR, MINUTE, same } from "./lib";
import type { linkAccess } from "./schema";

export type Access = Infer<typeof linkAccess>;
/** How long a password that was given opens the link. */
export const STAYS = 12 * HOUR;
/** The furthest a last day may lie ahead, in days. */
const AHEAD = 3660;

/** After its last day a link answers like one that was turned off. */
export const isOver = (a: Access | undefined, now = Date.now()) => a?.last !== undefined && now >= a.last.until;
/** What the team and its programs are told: that there is a password, never what it is. */
export const accessSaid = (a: Access | undefined) => ({ password: a?.lock !== undefined, last: a?.last ? { day: a.last.day, zone: a.last.zone, over: isOver(a) } : null, download: a?.download === true });
export const saidAccess = v.object({ password: v.boolean(), last: v.union(v.object({ day: v.string(), zone: v.string(), over: v.boolean() }), v.null()), download: v.boolean() });
/** Nothing set is no row field at all. */
export const tidied = (a: Access): Access | undefined => { const kept = Object.entries(a).filter(([, x]) => x !== undefined && x !== false); return kept.length ? (Object.fromEntries(kept) as Access) : undefined; };
/** For a link that gets a new address because its last day is over: everything else stays as it was. */
export const renewed = (a: Access | undefined) => tidied({ ...a, last: undefined });

/** The words a pass vouches for: this one link, with this very password. A new password makes other words of them, so every pass from before is worth nothing. */
const words = (token: string, lock: string, until: number) => `link-pass:${token}:${lock}:${until}`;
export async function passFor(token: string, lock: string, now = Date.now()) { const until = now + STAYS; return `${until}.${await hmac(words(token, lock, until))}`; }
/** Whether what a link shows may be shown: it has no password, or the pass is for it. */
export async function opens(token: string, a: Access | undefined, pass: string | undefined) {
  if (a?.lock === undefined) return true;
  const [, until, mark] = /^(\d{13})\.([\w-]{43})$/.exec(pass ?? "") ?? [];
  return until !== undefined && Number(until) > Date.now() && same(mark!, await hmac(words(token, a.lock, Number(until))));
}
/** The moment a day ends in a zone, which is when the next one begins there. That isn't always midnight: where the clocks change at midnight, a day can begin at one. So it is looked for, to the minute, in the three days around it. */
export function endOfDay(day: string, zone: string) {
  const local = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }), dayAt = (at: number) => { const parts = local.formatToParts(at), of = (type: string) => parts.find((p) => p.type === type)!.value; return `${of("year")}-${of("month")}-${of("day")}`; };
  const next = Date.parse(`${day}T00:00:00Z`) + DAY;
  let on = next - 36 * HOUR, over = next + 36 * HOUR;
  while (over - on > MINUTE) { const middle = on + Math.floor((over - on) / 2 / MINUTE) * MINUTE; if (dayAt(middle) > day) over = middle; else on = middle; }
  return over;
}
/** A last day as it is kept, or a sentence on what is wrong with it. */
export function lastDay({ day, zone }: { day: string; zone: string }, now = Date.now()): NonNullable<Access["last"]> {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day) fail("invalid", "Pick a day, such as 2027-01-31.");
  let until: number;
  try { until = endOfDay(day, zone); } catch { return fail("invalid", "That time zone isn’t known. Use one such as Europe/Paris."); }
  if (until <= now) fail("invalid", "That day is over. Pick today or a later day.");
  if (until > now + AHEAD * DAY) fail("invalid", "Pick a day in the next ten years.");
  return { day, zone, until };
}
