// Warm-up: the ramp, pairing mailboxes across the network, natural-looking
// emails, and what the receiving mailbox does with them.
//
// Adapted from Warmbly (Apache-2.0, https://github.com/warmbly/warmbly;
// internal/app/warmupramp, internal/scheduler/warmup_scheduler.go
// selectWarmupPartner, internal/app/consumer/warmup_engagement.go and
// warmup_reply_back.go, internal/pkg/warmlint; ported to TypeScript and
// changed): a ramp with a deterministic daily wobble, a 0.75 volume cut after
// spam placement, partner buckets that avoid the same organisation and
// recent pairs, engagement rates (rescue from spam 85%, mark read 95%, mark
// important 30%, about 7% left alone) and a reply rate. climbOS starts at
// about 2 a day (Warmbly starts at 10), never pairs mailboxes on the same
// domain, and identifies warm-up mail by the Message-ID it minted, so no
// marker header or code is added to the email.

import { fnv1a32, seededRandom } from "./hash";

export const WARMUP_START = 2;
export const WARMUP_DAYS = 21;
export const WARMUP_DAYS_SLOW = 35;

export type RampInput = {
  /** Whole days since warm-up started (day 0 is the first day). */
  day: number;
  target: number;
  slow: boolean;
  /** A warm-up email landed in spam in the last 48 hours. */
  spamRecently: boolean;
  /** Stable per mailbox and day, for the daily wobble. */
  seed: string;
};

/** Warm-up emails to send today: from about 2 a day up to the target, rising by 2 a day (1 when slow). */
export function rampToday(r: RampInput): number {
  const step = r.slow ? 1 : 2;
  const base = Math.min(r.target, WARMUP_START + Math.max(0, r.day) * step);
  const rand = seededRandom(`${r.seed}:wobble`);
  const wobble = rand() < 0.15 ? 0.6 : 0.75 + rand() * 0.35;
  let n = Math.round(base * wobble * (r.spamRecently ? 0.75 : 1));
  n = Math.max(Math.min(WARMUP_START, r.target), n);
  return Math.min(r.target, n);
}

/** Own-mailbox warm-up (owner's decision 2026-12-07): the most warm-up emails one mailbox sends a day. */
export const OWN_DAILY_MAX = 40;
/** Own-mailbox warm-up: the most first emails one mailbox sends the same partner a day. */
export const PAIR_DAILY_CAP = 4;

/** The ramp without the daily wobble: what's planned on `day` (0 is the first day). Same as warmup.rs `ramp_base`. */
export function rampBase(day: number, target: number, slow: boolean): number {
  return Math.min(target, OWN_DAILY_MAX, WARMUP_START + Math.floor(Math.max(0, day)) * (slow ? 1 : 2));
}

/** The planned ramp for the first `days` days. */
export function rampSchedule(target: number, slow: boolean, days: number): number[] {
  return Array.from({ length: Math.max(0, days) }, (_, d) => rampBase(d, target, slow));
}

/** Today's planned number within the own-mailbox limits: `partners` mailboxes take PAIR_DAILY_CAP each. */
export function cappedToday(today: number, partners: number): number {
  return Math.min(today, OWN_DAILY_MAX, Math.max(0, partners) * PAIR_DAILY_CAP);
}

/** The day the ramp first reaches its top (1-based), within the limits. */
export function rampTopDay(target: number, slow: boolean, partners: number): { top: number; day: number } {
  const top = cappedToday(Math.min(target, OWN_DAILY_MAX), partners);
  if (top <= WARMUP_START) return { top, day: 1 };
  return { top, day: Math.ceil((top - WARMUP_START) / (slow ? 1 : 2)) + 1 };
}

/** How far along a mailbox is: "Day 9 of 21", and when it's ready for campaigns. */
export function warmupProgress(startedAt: Date | null, now: Date, slow: boolean): { day: number; of: number; ready: boolean; readyAt: Date | null } {
  const of = slow ? WARMUP_DAYS_SLOW : WARMUP_DAYS;
  if (!startedAt) return { day: 0, of, ready: false, readyAt: null };
  const day = Math.max(0, Math.floor((now.getTime() - startedAt.getTime()) / 86_400_000));
  return { day: Math.min(day + 1, of), of, ready: day >= of, readyAt: new Date(startedAt.getTime() + of * 86_400_000) };
}

/** While warming up, campaigns may send at most this many a day (Warmbly's graduation ceiling, simplified). */
export function warmupCeiling(day: number, repliesConfirmed7d: number, cap: number): number {
  return Math.min(cap, 5 + Math.min(repliesConfirmed7d, Math.max(0, day) * 2));
}

export type PoolMailbox = {
  id: string;
  workspaceId: string | null;
  domain: string;
  provider: "gmail" | "outlook" | "yahoo";
  /** Warm-up emails this mailbox has received today, and how many it may take. */
  receivedToday: number;
  receiveCap: number;
};

export type PairHistory = {
  /** Pairs (sender id + ">" + recipient id) used in the last 72 hours. */
  recentPairs: ReadonlySet<string>;
  /** Warm-up emails the sender sent to each recipient domain in the last 7 days. */
  domainCounts7d: ReadonlyMap<string, number>;
  /** Recipients already used by this sender today. */
  usedToday: ReadonlySet<string>;
};

/**
 * Picks who a mailbox's next warm-up email goes to. Never the same domain or
 * mailbox, never one at its daily cap or already used today. Other
 * workspaces come first, then pairs not used in 72 hours; inside a bucket a
 * weighted draw favours domains this sender wrote to least, a different
 * provider, and mailboxes that have received least today.
 */
export function pickPartner(sender: PoolMailbox, pool: readonly PoolMailbox[], history: PairHistory, rand: () => number = Math.random): PoolMailbox | null {
  const eligible = pool.filter(
    (m) => m.id !== sender.id && m.domain !== sender.domain && m.receivedToday < m.receiveCap && !history.usedToday.has(m.id),
  );
  if (!eligible.length) return null;
  const bucket = (m: PoolMailbox) => (m.workspaceId !== null && m.workspaceId === sender.workspaceId ? 2 : 0) + (history.recentPairs.has(`${sender.id}>${m.id}`) ? 1 : 0);
  const lowest = Math.min(...eligible.map(bucket));
  const inBucket = eligible.filter((m) => bucket(m) === lowest);
  const weight = (m: PoolMailbox) => (1 / (1 + (history.domainCounts7d.get(m.domain) ?? 0))) * (m.provider !== sender.provider ? 1.3 : 1) * (1 / (1 + m.receivedToday));
  const total = inBucket.reduce((s, m) => s + weight(m), 0);
  let x = rand() * total;
  for (const m of inBucket) {
    x -= weight(m);
    if (x <= 0) return m;
  }
  return inBucket[inBucket.length - 1] ?? null;
}

export type Engagement = { markRead: boolean; markImportant: boolean; rescue: boolean; reply: boolean; neglect: boolean };

/** What the receiving mailbox does with one warm-up email (stable per email). */
export function engagementFor(token: string, opts: { inSpam: boolean; replyRate?: number; recovering?: boolean }): Engagement {
  const r = seededRandom(`${token}:engage`);
  const neglect = r() < 0.07 && !opts.inSpam;
  const recovering = opts.recovering === true;
  const replyRate = recovering ? Math.max(0.6, opts.replyRate ?? 0.35) : (opts.replyRate ?? 0.35);
  return {
    neglect,
    rescue: opts.inSpam && r() < (recovering ? 0.95 : 0.85),
    markRead: !neglect && r() < 0.95,
    markImportant: !neglect && r() < (recovering ? 0.6 : 0.3),
    reply: !neglect && r() < replyRate,
  };
}

// ---------------------------------------------------------------------------
// Warm-up email text: short, ordinary, no links, no images, no tracking.
// ---------------------------------------------------------------------------

const SUBJECTS = [
  "Quick question about Thursday", "Notes from today", "Following up on our chat", "Lunch next week?", "That article you mentioned",
  "Plans for the weekend", "Re-scheduling our call", "Thanks again", "Book recommendation", "Coffee sometime?", "Project timeline",
  "Catching up", "The workshop", "A small favour", "Your thoughts on this", "Weekend recap", "Ideas for the offsite", "Travel plans",
];
const OPENERS = ["Hi {name},", "Hello {name},", "Hey {name},", "Morning {name},", "Hi there,"];
const LINES = [
  "I was going through my notes and wanted to check one thing with you.",
  "Hope your week is going well so far.",
  "Thanks for the chat earlier, it was useful.",
  "I finally finished the book you recommended and really enjoyed it.",
  "Could we move our call to later in the week? Something came up on my side.",
  "I've been thinking about what you said about planning ahead.",
  "The team liked the idea, so let's talk about the next steps.",
  "I found a nice place for lunch near the office if you're free.",
  "Do you still have the list we put together last month?",
  "No rush on this, whenever you have a minute is fine.",
  "Let me know what works for you and I'll sort out the rest.",
  "I'll be away for a couple of days but back on Monday.",
  "The weather has been great here, perfect for a long walk.",
  "Shall we aim for the end of the month instead?",
];
const CLOSERS = ["Thanks,", "Best,", "Cheers,", "Speak soon,", "All the best,", "Talk later,"];
const REPLIES = [
  "Thanks for this, sounds good to me.",
  "Great, that works. Let's go with that.",
  "Thanks! I'll take a look later today.",
  "Good idea. Thursday afternoon is fine for me.",
  "Appreciate it. I'll get back to you by Friday.",
  "Sure, no problem at all.",
  "Perfect, see you then.",
  "Thanks for the reminder, almost forgot about it.",
];

const pick = <T,>(xs: readonly T[], r: () => number) => xs[Math.floor(r() * xs.length)] ?? xs[0]!;

/** A first warm-up email in a new thread. */
export function warmupEmail(seed: string, names: { from: string; to: string }): { subject: string; body: string } {
  const r = seededRandom(seed);
  const lines = new Set<string>();
  const n = 1 + Math.floor(r() * 3);
  while (lines.size < n) lines.add(pick(LINES, r));
  const to = names.to.split(/\s+/)[0] || "there";
  const body = `${pick(OPENERS, r).replace("{name}", to)}\n\n${[...lines].join(" ")}\n\n${pick(CLOSERS, r)}\n${names.from.split(/\s+/)[0] || names.from}`;
  return { subject: pick(SUBJECTS, r), body };
}

/** A warm-up reply in the same thread. */
export function warmupReply(seed: string, subject: string, fromName: string): { subject: string; body: string } {
  const r = seededRandom(`${seed}:reply`);
  return { subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, body: `${pick(REPLIES, r)}\n\n${pick(CLOSERS, r)}\n${fromName.split(/\s+/)[0] || fromName}` };
}

/** Warm-up text must never carry a link, a tracking pixel or an address. */
export function warmupTextProblem(t: string): string | null {
  if (/https?:\/\/|www\.|<img|<a\s/i.test(t)) return "link";
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)) return "address";
  return null;
}

/** Spreads n sends over the warm-up hours left today (Warmbly's interval with ×0.55–1.45 jitter). */
export function warmupSlots(n: number, from: Date, until: Date, seed: string): Date[] {
  if (n <= 0 || until <= from) return [];
  const r = seededRandom(seed);
  const span = until.getTime() - from.getTime();
  const out: Date[] = [];
  let t = from.getTime();
  for (let i = 0; i < n; i++) {
    const ideal = (until.getTime() - t) / (n - i);
    t += ideal * (0.55 + r() * 0.9) * (i === 0 ? 0.5 : 1);
    if (t >= from.getTime() + span) break;
    out.push(new Date(Math.round(t / 1000) * 1000 + (fnv1a32(`${seed}:${i}`) % 59) * 1000));
  }
  return out;
}
