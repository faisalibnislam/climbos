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

export const estimateText = (id: string, input: number, output: number) => { const m = priceOf(id); return (input * m.input + output * m.output) / 1_000_000; };
/** Dollars at Claude's price for one question. */
export const estimateQuestion = (id: string) => estimateText(id, 4000, 300);
