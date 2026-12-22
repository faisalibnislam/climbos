// What the cloud and the web app both need to know about connected accounts: rates and what they leave out, and which pictures are Meta's. No server code, so a browser can import it.
import type { Proposal } from "./providers";

/** A count a provider gave, or null when it gave none. A missing count is never 0. */
export type Count = number | null;
const said = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
/** One rate, to one decimal: none without both counts or when the part is more than the whole, and an empty one when there are too few to say. */
export function rate(measure: Proposal["measure"], part: Count, whole: Count, least: number, of: string): Proposal[] {
  if (part === null || whole === null || part > whole) return [];
  return [{ measure, value: whole < least ? null : Math.round((part / whole) * 1000) / 10, counts: `${said(part)} of ${said(whole)} ${of}` }];
}

/** Emails counted for one reply rate at most, and in one call. */
export const MOST_THREADS = 300, THREADS_PER_CALL = 50;
/** What the counts leave out, to be said beside them. */
export const NOT_COUNTED = "Only emails with exactly this subject are counted, 300 at most. Automatic answers, bounces and answers in a new thread aren’t counted as replies.";
/** The fewest emails that arrived for a reply rate. */
export const LEAST_SENT = 30;
/** The reply rate over all pages together: no value when there are too few to say, nothing at all when none arrived. */
export const replyRate = (n: { sent: number; replied: number; bounced: number }): Proposal[] => (n.sent > n.bounced ? rate("replyRate", n.replied, n.sent - n.bounced, LEAST_SENT, "emails that arrived") : []);

/** Where Meta keeps an ad's pictures. A picture from anywhere else isn't fetched. */
export const PICTURE_HOSTS = /(^|\.)fbcdn\.net$|(^|\.)facebook\.com$/;
/** A picture's address, when it is one of Meta's own. `l.php` is Meta's way out to any other address. */
export function pictureOf(x: unknown): string | null {
  try {
    const u = new URL(typeof x === "string" ? x : "");
    return u.protocol === "https:" && !u.port && !u.username && !u.password && PICTURE_HOSTS.test(u.hostname) && !/^\/l\.php\b/i.test(u.pathname) ? u.href : null;
  } catch { return null; }
}
