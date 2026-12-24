// The other emails in the inbox: made-up senders, picked the same way every time for the same seed.
import { INBOX_OTHERS } from "@climbos/engine";
import POOL from "./fillers.json" with { type: "json" };

export type Filler = { from: string; address: string; subject: string; preview: string; body: string; time: string; unread: boolean };
/** One of the pool: its dates are written as places in time (dated), and `season` is there when it only fits a part of the year. */
type Stored = Omit<Filler, "time" | "unread"> & { season?: string };
export type InboxType = "personal" | "work" | "press";

/** How many of the other emails are still unread. */
const UNREAD = 5;
/** When each row of the inbox arrived, newest first: the hours of those from today, then how many days ago the rest came. Days nearer than `named` are called by their name. `usual` is the day an inbox is opened on when nobody says: a Monday, or a Wednesday at work. */
const ROWS: Record<InboxType, { hours: string[]; ages: number[]; named: number; usual: string }> = {
  personal: { hours: ["9:41 AM", "8:57 AM", "8:12 AM", "7:30 AM"], ages: [1, 1, 2, 3, 4, 5], named: 5, usual: "2025-12-22" },
  work: { hours: ["10:24 AM", "9:52 AM", "9:15 AM", "8:40 AM", "8:03 AM"], ages: [1, 1, 2, 5, 7], named: 7, usual: "2025-12-24" },
  // Pitches come at all hours, most of them in the morning.
  press: { hours: ["11:06 AM", "10:31 AM", "10:02 AM", "9:38 AM", "9:04 AM", "8:15 AM"], ages: [1, 1, 3, 4], named: 4, usual: "2025-12-22" },
};
const DAY = 86_400_000, said = (d: Date, how: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", { ...how, timeZone: "UTC" });
/** The day an inbox is opened on, and when each of its rows came. `day` is the day of the test, such as 2027-03-08. */
export type Clock = { today: Date; times: string[]; ages: number[]; /** What a mail app calls a day that many days ago. Today is `now`. */ when(age: number, now: string): string };
export function clockOf(inbox: InboxType, day?: string): Clock {
  const { hours, ages, named, usual } = ROWS[inbox], today = new Date(`${day ?? usual}T00:00:00Z`), back = (age: number) => new Date(today.getTime() - age * DAY);
  // Hardly anyone writes to a workplace at the weekend, so what would have come then came on the Friday.
  const sent = ages.map((age) => (!day || inbox === "personal" ? age : age + ({ 6: 1, 0: 2 }[back(age).getUTCDay()] ?? 0))).sort((a, b) => a - b);
  const when = (age: number, now: string) => (age <= 0 ? now : age === 1 ? "Yesterday" : age < named ? said(back(age), { weekday: "short" }) : said(back(age), { month: "short", day: "numeric" }));
  return { today, when, ages: [...hours.map(() => 0), ...sent], times: [...hours, ...sent.map((age) => when(age, ""))] };
}
/** The times of each inbox's rows on its usual day. */
export const TIMES: Record<InboxType, string[]> = { personal: clockOf("personal").times, work: clockOf("work").times, press: clockOf("press").times };

const NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const STYLES: Record<string, (d: Date) => string> = {
  long: (d) => said(d, { month: "long", day: "numeric" }), short: (d) => said(d, { month: "short", day: "numeric" }), month: (d) => said(d, { month: "long" }),
  wlong: (d) => `${said(d, { weekday: "long" })} ${STYLES.long!(d)}`, wshort: (d) => `${said(d, { weekday: "short" })} ${STYLES.short!(d)}`, day: (d) => `${d.getUTCDate()} ${STYLES.month!(d)}`,
  ord: (d) => { const n = d.getUTCDate(), end = n % 10 < 4 && Math.floor(n / 10) !== 1 ? ["th", "st", "nd", "rd"][n % 10] : "th"; return `${n}${end}`; },
};
/**
 * A text with its dates counted from `today`: {+13} is in 13 days, {tue15} the first Tuesday at least 15 days on and {wd15} the first weekday, {m+1} next month and {q+1} the next quarter.
 * After a colon stands how it is written (STYLES).
 */
export const dated = (text: string, today: Date): string => text.replace(/\{(?:([mq])([+-]\d+)|(\+|[a-z]{2,3})(\d+))(?::(\w+))?\}/g, (_raw, unit: string | undefined, by: string, from: string, n: string, style = "long") => {
  const month = today.getUTCMonth();
  if (unit === "q") return `Q${(((Math.floor(month / 3) + Number(by)) % 4) + 4) % 4 + 1}`;
  if (unit === "m") return STYLES.month!(new Date(Date.UTC(today.getUTCFullYear(), month + Number(by), 1)));
  let at = new Date(today.getTime() + Number(n) * DAY);
  while (from === "wd" ? at.getUTCDay() % 6 === 0 : from !== "+" && NAMES[at.getUTCDay()] !== from) at = new Date(at.getTime() + DAY);
  return STYLES[style]!(at);
});
/** Whether an email that only fits a part of the year, such as "12-10 12-30", fits this day. */
function inSeason(season: string | undefined, today: Date): boolean {
  if (!season) return true;
  const [from, to] = season.split(" ") as [string, string], now = today.toISOString().slice(5, 10);
  return from <= to ? from <= now && now <= to : now >= from || now <= to;
}

/** A number from any text, the same every time. */
export function hash(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
  return h >>> 0;
}

/** A small seeded random number source: the same seed gives the same numbers. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `n` other emails for this seed, in list order: never two from one sender, never one with the tested subject (`avoid`), 5 of them unread. Those from an address in `shown` are left out, which can leave fewer than `n`. Their dates fit `day`, the day of the test. */
export function fillers(seed: string, inbox: InboxType, n = INBOX_OTHERS, avoid = "", shown: string[] = [], day?: string): Filler[] {
  const rand = mulberry32(hash(`${inbox}:${seed}`)), { today, times } = clockOf(inbox, day);
  const pool = (POOL[inbox] as Stored[]).filter((f) => inSeason(f.season, today)).map(({ season: _, ...f }) => ({ ...f, subject: dated(f.subject, today), preview: dated(f.preview, today), body: dated(f.body, today) })).filter((f) => (!avoid.trim() || !same(f.subject, avoid)) && !shown.includes(f.address));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const picked: (typeof pool)[number][] = [];
  for (const f of pool) {
    if (picked.length >= n) break;
    if (picked.some((p) => same(p.address, f.address) || same(p.from, f.from))) continue;
    picked.push(f);
  }
  const unread = new Set<number>();
  while (unread.size < Math.min(UNREAD, picked.length)) unread.add(Math.floor(rand() * picked.length));
  return picked.map((f, i) => ({ ...f, time: times[Math.min(i, times.length - 1)]!, unread: unread.has(i) }));
}
