// The other emails in the inbox: made-up senders, picked the same way every time for the same seed.
import { INBOX_OTHERS } from "@climbos/engine";
import POOL from "./fillers.json" with { type: "json" };

export type Filler = { from: string; address: string; subject: string; preview: string; body: string; time: string; unread: boolean };
export type InboxType = "personal" | "work" | "press";

/** How many of the other emails are still unread. */
const UNREAD = 5;
/** When each row of the inbox arrived, newest first. A row takes the time of its place in the list. */
export const TIMES: Record<InboxType, string[]> = {
  personal: ["9:41 AM", "8:57 AM", "8:12 AM", "7:30 AM", "Yesterday", "Yesterday", "Sat", "Fri", "Thu", "Dec 17"],
  work: ["10:24 AM", "9:52 AM", "9:15 AM", "8:40 AM", "8:03 AM", "Yesterday", "Yesterday", "Mon", "Fri", "Dec 17"],
  // Pitches come at all hours, most of them in the morning.
  press: ["11:06 AM", "10:31 AM", "10:02 AM", "9:38 AM", "9:04 AM", "8:15 AM", "Yesterday", "Yesterday", "Fri", "Dec 18"],
};
export const timeAt = (inbox: InboxType, row: number) => TIMES[inbox][Math.min(row, TIMES[inbox].length - 1)]!;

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

/** `n` other emails for this seed, in list order: never two from one sender, never one with the tested subject (`avoid`), 5 of them unread. Those from an address in `shown` are left out, which can leave fewer than `n`. */
export function fillers(seed: string, inbox: InboxType, n = INBOX_OTHERS, avoid = "", shown: string[] = []): Filler[] {
  const rand = mulberry32(hash(`${inbox}:${seed}`));
  const pool = POOL[inbox].filter((f) => (!avoid.trim() || !same(f.subject, avoid)) && !shown.includes(f.address));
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
  return picked.map((f, i) => ({ ...f, time: timeAt(inbox, i), unread: unread.has(i) }));
}
