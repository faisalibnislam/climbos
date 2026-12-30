// What Claude costs climbOS. In a file of its own that no page imports: whatever a page imports, its visitors can read. Pages get finished amounts from the server.
import prices from "../shared/prices.json" with { type: "json" };
import { chatApp, inTest, OPUS, USUAL_VISIT, type Job, type LikelyVisit, type ModelUse, type Usage } from "./claude.ts";

/** Dollars per million tokens. */
export type Price = { input: number; output: number; cacheRead: number };
/** What a model costs at Anthropic. In a file of its own, so a page that never asks doesn't carry the prices. */
export const priceOf = (id: string): Price => (prices as Record<string, Price>)[id] ?? (chatApp(id) ? { input: 0, output: 0, cacheRead: 0 } : (prices as Record<string, Price>)[OPUS]!);

/** Dollars for one web search. What it finds is read as input and paid as tokens. */
const SEARCH = 0.01;
export function dollars(id: string, u: Usage) {
  const m = priceOf(id), times = id === "claude-haiku-5-5" && u.input + u.cacheRead + u.cacheWrite > 100_000 ? 5 : 1;
  return (times * (u.input * m.input + u.output * m.output + u.cacheRead * m.cacheRead + u.cacheWrite * m.input * 1.25)) / 1_000_000 + (u.searches ?? 0) * SEARCH;
}
/** A planning figure per visitor, from a usual visit unless `visit` says otherwise. Real visits vary a lot. */
export function perVisitor(id: string, visit?: LikelyVisit) {
  const m = priceOf(id), steps = visit?.steps ?? USUAL_VISIT, fresh = 2000, reply = 450, history = (fresh * steps * (steps - 1)) / 2;
  return (steps * fresh * m.input * 1.25 + history * m.cacheRead + steps * reply * m.output) / 1_000_000;
}
/** A rough cost in dollars of one job. Creating visitors is for a set of ten, questions for one, and a translation for one report. */
export function estimateJob(job: Job, use: ModelUse, visitors: number, visit?: LikelyVisit) {
  const m = priceOf(use[job]), cost = (input: number, output: number) => (input * m.input + output * m.output) / 1_000_000;
  switch (job) {
    case "people": return cost(2000, 5000);
    case "prepare": return cost(11_000, 1500);
    case "situations": return cost(500 + visitors * 60, visitors * 130);
    case "visitors": return visitors * perVisitor(use[job], visit);
    case "report": return cost(visitors * 2500 + 8000, 9000);
    case "check": return cost(4000 + visitors * 1500, 2000); // up to three screens for each finding
    case "questions": return cost(5000, 300);
    case "translate": return cost(9000, 12_000);
  }
}
export const estimate = (use: ModelUse, visitors: number, visit?: LikelyVisit) => inTest.reduce((n, j) => n + estimateJob(j, use, visitors, visit), 0);
/** A rough cost in dollars of a second group of three: their reasons, their visits, their own report and the comparison. */
export const estimateConfirm = (use: ModelUse, visit?: LikelyVisit) => (["situations", "visitors", "report", "check"] as const).reduce((n, j) => n + estimateJob(j, use, 3, visit), 0);

/** One part of a work that everyone goes through together: how long its text is as `textSize` counts it, with what is heard in it, and how many stills it shows. */
export type ReadPart = { bytes: number; stills?: number; /** What only this one person gets at it, such as a shelf in their own order, in bytes like the text. Nobody else has brought it to Claude. */ own?: number };
/**
 * What the estimate of such a test takes for granted, in tokens unless it says otherwise. The study, the tools and a person's own words were measured on requests
 * for a novel, an article and a film script, and the answers and the report on the first 20 real tests of ten kinds (2026-12-27), a little on the high side.
 */
export const READING = {
  /** Bytes of text to a token, and letters. Anthropic says a million tokens are about 555,000 words or 2.5 million letters. Bytes count where they come to more, because a letter in Chinese or Bengali is close to a token of its own. */
  bytes: 3.5, letters: 2.5,
  /** A still of 960 by 540, and the picture of a first look at 1200 by 960: a token for each 28 by 28 pixels. */
  still: 700, look: 1500,
  /** The study and the tools, which come first in every request and stay in the cache. */
  brief: 2100,
  /** What is one reader's alone and never cached: who they are, why they came and the question. Then their own note on each part before. */
  own: 650, note: 70,
  /** What they answer at a part, and to the closing questions. */
  reply: 450, closing: 600,
  /** What the report reads of each reader at each part, and of each reader besides. Then what it reads and writes anyway, and what it writes for each reader. */
  told: 150, reader: 600, report: 6000, written: 2500, more: 750,
  /** The most of a work that is read again to say what it is about as a whole, see `wholeKey`. */
  whole: 20_000,
};
/** How long a text is for an estimate, in bytes that are `READING.bytes` to a token: as many as its letters come to, or its own when those are more. */
export const textSize = (text: string): number => Math.max(new TextEncoder().encode(text).length, Math.ceil((text.length * READING.bytes) / READING.letters));
/**
 * A rough cost in dollars of a test whose readers go through the parts together, and how many requests its readers make. At each part one reader goes first and brings the text to Claude, at a
 * quarter over the usual price. The others find it in Claude's cache. Everyone is taken to read on for `steps` parts, or to the end when that comes first.
 * It grows by the same with each reader. `looks`: they first pick from a picture of several.
 */
export function estimateReading(use: ModelUse, readers: number, parts: readonly ReadPart[], { steps, looks, blind }: { steps: number; looks?: boolean; /** Nobody writes them a reason to come. */ blind?: boolean }): { dollars: number; requests: number } {
  const id = use.visitors, last = Math.min(steps, parts.length), R = READING, said = (own: number, u: Partial<Usage>) => dollars(id, { input: own, output: R.reply, cacheRead: 0, cacheWrite: 0, ...u });
  let sum = 0, before = R.brief;
  if (looks) sum += readers * said(R.own, { cacheRead: R.brief, cacheWrite: R.look });
  for (let n = 0; n < last; n++) {
    const part = parts[n]!.bytes / R.bytes + (parts[n]!.stills ?? 0) * R.still, alone = (parts[n]!.own ?? 0) / R.bytes, own = R.own + n * R.note;
    sum += said(own, n ? { cacheRead: before, cacheWrite: part + alone } : { cacheWrite: before + part + alone }) + (readers - 1) * said(own, { cacheRead: before + part, ...(alone ? { cacheWrite: alone } : {}) });
    before += part + alone;
  }
  sum += readers * said(R.own + last * R.note, { cacheRead: before, output: R.closing });
  const m = priceOf(use.report), report = ((readers * (R.reader + R.told * last) + R.report) * m.input + (R.written + R.more * readers) * m.output) / 1_000_000, all = parts.slice(0, last).reduce((n, p) => n + (p.bytes + (p.own ?? 0)) / R.bytes, 0);
  // Its opening is described before anybody reads it, and all of it when they are through.
  const around = estimateText(use.prepare, 2500 + Math.min(all, R.whole), 1500) + estimateText(use.check, 3000 + readers * 1300 + Math.min(all, R.whole), 1200) + (blind ? 0 : estimateJob("situations", use, readers));
  return { dollars: sum + report + around, requests: readers * (last + 1 + (looks ? 1 : 0)) };
}

export const estimateText = (id: string, input: number, output: number) => { const m = priceOf(id); return (input * m.input + output * m.output) / 1_000_000; };
/** Dollars at Claude's price for one question. */
export const estimateQuestion = (id: string) => estimateText(id, 4000, 300);

/**
 * A rough cost in dollars of a review by the marketing critics, and how many requests it makes. The first critic brings the material to Claude, at a quarter over the usual price, and the others find it in the cache.
 * The chair reads the text and everybody's answers, and no screens. The figures are guesses until real reviews were made.
 */
export function estimateReview(use: Pick<ModelUse, "check" | "report">, { seats, letters, shots, pages = 0, rivals = 0, pictures = 0, follows = false, replies = 0 }: { seats: number; letters: number; shots: number; /** The owner's other pages, the one a text leads to included. Each has a usual page's words and one screen. */ pages?: number; /** Rivals' pages, which are cut shorter and which the chair doesn't read. */ rivals?: number; /** Pictures somebody added, which are larger than a screen. */ pictures?: number; /** It is held against the review before it. */ follows?: boolean; /** How many answer somebody who disagrees with them. Nobody knows before whether anyone will. */ replies?: number }): { dollars: number; requests: number } {
  const text = (Math.min(letters, 24_000) + pages * 6000) / READING.letters, material = 700 + text + (rivals * 5000) / READING.letters + (shots + pages + rivals) * 1500 + pictures * 2500, own = 250, answer = 1500, of = (id: string, u: Partial<Usage>) => dollars(id, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...u });
  // What became of the earlier points is one more question to the chair's model.
  const compared = follows ? of(use.report, { input: 700 + text + 2000 + seats * 300, output: 1200 }) : 0, answered = replies * of(use.check, { input: 900 + text + 1800, output: 400 });
  return { dollars: of(use.check, { input: own, cacheWrite: material, output: answer }) + (seats - 1) * of(use.check, { input: own, cacheRead: material, output: answer }) + of(use.report, { input: 700 + text + seats * 1000, output: 1800 }) + compared + answered, requests: seats + 1 + (follows ? 1 : 0) + replies };
}
/** A rough cost in dollars of one question to a critic, who sees again what the review was made with. The next one within minutes takes less. */
export const estimateAsking = (use: Pick<ModelUse, "check">, { letters, shots }: { letters: number; shots: number }): number => dollars(use.check, { input: 2500, output: 600, cacheRead: 0, cacheWrite: 700 + Math.min(letters, 60_000) / READING.letters + shots * 1500 });
/** The size of a council's fixed words in tokens: the rules with what this review adds, and one member. */
const COUNCIL = { rules: 2600, member: 900, answer: 2600, shot: 1600, list: 900 };
/** What a review by the Design council will likely take, in dollars. `shots` are all pictures of the design, `letters` the words of its pages. `clash`: two of them disagree and answer each other. A guess until real ones were made. */
export function estimateCouncil(use: Pick<ModelUse, "check" | "report">, { members, shots, letters = 0, rivals = 0, follows = false, clash = true }: { members: number; shots: number; letters?: number; rivals?: number; follows?: boolean; clash?: boolean }): { dollars: number; requests: number } {
  const of = (id: string, u: Partial<Usage>) => dollars(id, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...u }), { rules, member, answer, shot, list } = COUNCIL, text = 300 + Math.min(letters, 16_000) / READING.letters;
  // The list under the pictures is cut to about 420 lines over all of them.
  const shared = rules + text + shots * shot + Math.min(shots * list, 12_000), said = members * answer;
  const pair = clash ? of(use.check, { input: 400 + said, output: 200 }) + 2 * of(use.check, { input: 1500 + text + 2 * answer + 3 * (shot + 400), output: 350 }) : of(use.check, { input: 400 + said, output: 60 });
  return { dollars: of(use.check, { input: member, cacheWrite: shared, output: answer }) + (members - 1) * of(use.check, { input: member, cacheRead: shared, output: answer }) + (rivals ? of(use.check, { input: rivals * (1300 + shot), output: rivals * 150 }) : 0) + pair + of(use.report, { input: 1200 + text + said, output: 1800 }) + (follows ? of(use.report, { input: shared + 1000, output: 1200 }) : 0), requests: members + 2 + (clash ? 2 : 0) + (follows ? 1 : 0) };
}
/** A rough cost in dollars of one request of a desk tool: its rules, the letters it reads and the tokens it writes. A guess until real ones were made. */
export const estimateWork = (id: string, { letters, output }: { letters: number; output: number }): number => estimateText(id, 1500 + letters / READING.letters, output);
