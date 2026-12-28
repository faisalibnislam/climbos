// Amounts in the books are whole micro-units. For Claude's price 1,000,000 are one dollar; for credit 10,000 are one credit.
import type { MediaKind } from "@climbos/engine/media";

export const DOLLAR = 1_000_000;
/** One credit, which stands for $0.005 of what climbOS pays: Claude and the servers. */
export const CREDIT = 10_000;
/** The servers' part of every request to Claude, in micro-dollars. A visitor's step keeps Fly's machine ($66 a month) busy for up to 15 seconds. */
export const SERVER = 400;

/** The packages, in dollars before tax. Bought once; there is no subscription. */
export const PACKS = [10, 30, 50, 100] as const;
/** What each brings. Of the price 50%, 45%, 40% and 25% are left once every credit is used, before Polar's fee. */
const BRINGS: Record<number, number> = { 10: 1000, 30: 3300, 50: 6000, 100: 15_000, /* Not sold since 2026-12-24. One paid for late still brings what it did. */ 5: 500, 25: 2500 };
export const sold = (pack: number) => (PACKS as readonly number[]).includes(pack);
/** What Polar takes of one payment, in dollars: 5% and 50 cents. */
export const feeOf = (price: number) => price * 0.05 + 0.5;
/** What Polar adds for a card from outside the United States, as a part of the price. Checked with its other fees at polar.sh/docs/merchant-of-record/fees on 2026-12-28. */
export const ABROAD = 0.015;
/** One package taken apart, in dollars: the fee, what its credits cost climbOS, and what is left of it, also when the card is from abroad. */
export function madeOf(price: number, profit: number | null) {
  const credits = creditsOf(price, profit), cost = (credits * CREDIT) / 2 / DOLLAR, fee = feeOf(price);
  return { price, credits, fee, cost, left: price - fee - cost, abroad: price - fee - price * ABROAD - cost };
}
/** The profit the platform owner may choose, in percent on top of what a package's credits cost climbOS. */
export const PROFIT = { least: 0, most: 400 } as const;
/**
 * The credits a package brings. With a profit chosen in Admin: what is left of the price after Polar's fee pays for the credits, at $0.005 each, and the profit on top of them. Rounded down to ten.
 * Before one is chosen, what the packages have brought since 2026-12-24. One that isn't sold any more keeps what it brought.
 */
export const creditsOf = (pack: number, profit?: number | null) => (profit === undefined || profit === null || !sold(pack) ? BRINGS[pack] ?? 0 : Math.floor((pack - feeOf(pack)) / (1 + profit / 100) / 0.05 + 1e-9) * 10);
/** What a payment brings: the credits its checkout promised, as long as that could be a package of climbOS's, or today's. */
export const promised = (said: number | undefined, pack: number, profit?: number | null) => (said !== undefined && Number.isSafeInteger(said) && said > 0 && said <= pack * 200 ? said : creditsOf(pack, profit));
/** "3,300 credits", for a line in the books and for emails. */
export const saysCredits = (micro: number) => { const n = Math.floor(micro / CREDIT); return `${n.toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}`; };

/** What a request takes in credit: Claude's price and the servers' part, twice, so that a credit is worth $0.005. A visitor's step on a Mac keeps no server busy, so `servers` is false there. */
export const charge = (cost: number, servers = true) => Math.ceil((cost + (servers ? SERVER : 0)) * 2);
/** The same for an estimate: what `requests` requests that cost this many dollars at Claude take, where 1 is 100 credits. For a test on a Mac that is none of them. */
export const inCredit = (dollars: number, requests = 1) => (dollars + (requests * SERVER) / DOLLAR) * 2;

type Price = { title: string; input: number; output: number; cacheRead: number; /** Costs more above this many prompt tokens. */ long?: { over: number; times: number } };
/**
 * Dollars per million tokens, which is also micro-dollars per token.
 * Checked against platform.claude.com/docs/en/about-claude/pricing on 2026-12-24.
 */
export const MODELS: Record<string, Price> = {
  "claude-fable-5-2": { title: "Claude Fable 5.2", input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-6": { title: "Claude Opus 5.6", input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { title: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { title: "Claude Sonnet 5.6", input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { title: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { title: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, long: { over: 100_000, times: 5 } },
};
/** Models Anthropic may hand a declined request to. Nobody can choose these. */
const FALLBACKS: Record<string, Price> = {
  "claude-sonnet-5": { title: "Claude Sonnet 5", input: 2, output: 10, cacheRead: 0.2 },
};
/** For any other model, priced as Claude Opus 5, the dearest one a request could land on. */
const OTHER: Price = { title: "Claude", input: 5, output: 25, cacheRead: 0.5 };

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; /** Web searches. */ searches?: number };
/** What Anthropic charges for one web search, whatever the model: $10 per 1,000. */
export const SEARCH = 10_000;

/** `at` is when the request ran: a price may change with the date. */
export function cost(model: string, u: Usage, at = Date.now()): number {
  const p = MODELS[model] ?? listenerPrice(model, at) ?? FALLBACKS[model] ?? OTHER;
  const times = p.long && u.input + u.cacheRead + u.cacheWrite > p.long.over ? p.long.times : 1;
  return Math.ceil(times * (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.input * 1.25)) + SEARCH * Math.max(0, Math.ceil(u.searches ?? 0));
}

// Listening. Claude can't hear or watch, so a Google model writes down what there is, once for each clip of a film or a recording.

/**
 * Who can listen. Never among `MODELS`: these can't be a visitor or write a report, and only the platform owner knows of them.
 * Checked against aistudio.google.com/docs/pricing on 2026-12-27. Google says the day a price ends and no hour, so the new one counts from midnight in UTC, which is never too late.
 */
export const LISTENERS: Record<string, Price & { later?: { at: number } & Pick<Price, "input" | "output" | "cacheRead"> }> = {
  "gemini-3.8-flash": { title: "Gemini 3.8 Flash", input: 0.75, output: 3.75, cacheRead: 0.075, later: { at: Date.UTC(2027, 0, 1), input: 1.5, output: 7.5, cacheRead: 0.15 } },
  "gemini-helium": { title: "Gemini Helium", input: 1.5, output: 7.5, cacheRead: 0.075 },
};
export const LISTENER = "gemini-3.8-flash";
function listenerPrice(model: string, at: number): Price | undefined {
  const p = LISTENERS[model];
  return p?.later && at >= p.later.at ? { ...p, ...p.later } : p;
}

/** The longest clip, in seconds, and up to where something counts as short. The browser cuts by the same numbers. */
export const CLIP = 600, SHORT = 180;
/** How many clips something is cut into. Less than a second at the end isn't one. */
export const clipsOf = (seconds: number) => Math.max(1, Math.ceil(Math.floor(seconds) / CLIP));
/** How often a second of film is looked at, by the length of the whole. Many small looks catch the movement of a short one; fewer large ones can still read the small print of a long one. */
export const looksAt = (whole: number) => (whole <= SHORT ? { fps: 10, low: true } : { fps: 1, low: false });
/** Google's tokens for a second of sound and for one look, small or not; what climbOS asks with each clip; and about what is thought and written, from the lengths of such answers. */
const SOUND = 32, LOOK = { low: 66, full: 258 }, ASKED = 1500, THOUGHT = 2000, WRITTEN = 15;
/** The most tokens one answer may have, thinking included: room for a fast rapper, and never more than the 65,536 Google allows. */
export const mostWritten = (seconds: number) => 9000 + Math.ceil(seconds) * 50;
const readFor = (seconds: number, kind: MediaKind, whole: number) => { const { fps, low } = looksAt(whole); return ASKED + seconds * (SOUND + (kind === "video" ? fps * (low ? LOOK.low : LOOK.full) : 0)); };
type Asks = { model?: string; at?: number };
/** What one clip likely takes of Google. It stands in the books when a request went out and no answer came: such a request may be billed all the same. */
export const likelyHeard = (seconds: number, kind: MediaKind, whole: number): Usage => ({ input: Math.round(readFor(seconds, kind, whole)), output: Math.round(THOUGHT + seconds * WRITTEN), cacheRead: 0, cacheWrite: 0 });
const clipsIn = (seconds: number) => Array.from({ length: clipsOf(seconds) }, (_, n) => Math.max(0, Math.min(CLIP, seconds - n * CLIP)));
/** What it likely costs to listen to something once, in micro-dollars before the markup. */
export function listening(seconds: number, kind: MediaKind, { model = LISTENER, at }: Asks = {}): number {
  return clipsIn(seconds).reduce((sum, s) => sum + cost(model, { input: readFor(s, kind, seconds), output: THOUGHT + s * WRITTEN, cacheRead: 0, cacheWrite: 0 }, at), 0);
}
/** What is set aside for one clip of something this long. Twice the usual answer, as a talk can be all words. What it really takes is charged either way. */
export const heldFor = (seconds: number, kind: MediaKind, whole: number, { model = LISTENER, at }: Asks = {}): number => cost(model, { input: readFor(seconds, kind, whole) * 1.1, output: 2 * (THOUGHT + seconds * WRITTEN), cacheRead: 0, cacheWrite: 0 }, at);
/** The credits, in the books' units, that have to be free before any of it is listened to: all clips are set aside at once, and what isn't used comes back. */
export const setAside = (seconds: number, kind: MediaKind, asks: Asks = {}): number => clipsIn(seconds).reduce((sum, s) => sum + charge(heldFor(s, kind, seconds, asks)), 0);
