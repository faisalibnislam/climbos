// Asks the growth agent what to change next on a website, from its newest report and its open problems.
import "server-only";
import { estimate, estimateGrowth, findIdeas, type Run } from "@climbos/engine";
import type { Result } from "@climbos/cloud/client";
import { cloud, CloudError } from "./cloud";
import { gateway, plainly } from "./people";
import type { Who } from "./api";
import { assemble, retest } from "./tests";

export const plainHost = (typed: string) => typed.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "");
export type Move = Result<"web", "growth.list">[number];

async function material(w: Who, host: string) {
  const at = { token: w.token, team: w.team ?? null }, [problems, tried, models] = await Promise.all([cloud("problems.list", { ...at, host }), cloud("growth.list", { ...at, host }), cloud("models.ofTeam", at)]);
  const open = problems.filter((p) => p.state === "open"), busy = new Set(tried.filter((t) => t.state === "approved" || t.state === "measuring").map((t) => t.problem));
  return { at, open, tried, models, waiting: open.filter((p) => !busy.has(p.key)) };
}
/** Dollars of credit, before anything is spent. Null when there is nothing to work on. */
export async function priceOf(w: Who, host: string, factor: number) {
  const { waiting, models } = await material(w, host);
  return waiting.length ? estimateGrowth(models.use.growth) * factor : null;
}
/** Answers the new list, and what it cost in dollars. */
export async function plan(w: Who, host: string, signal: AbortSignal) {
  const { at, open, tried, models, waiting } = await material(w, host);
  if (!open.length) throw new CloudError("invalid", `climbOS knows no open problems on ${host}. Run a full test first.`);
  if (!waiting.length) throw new CloudError("invalid", "Every open problem already has an approved idea. Measure those first.");
  // The report that saw the newest problem has the most to say about it.
  const newest = [...waiting].sort((a, b) => b.last - a.last)[0]!, run: Run = assemble(await cloud("runs.get", { ...at, uuid: newest.run }));
  let cost = 0;
  const brain = gateway(w.token, models.team), counted = { send: async (...a: Parameters<typeof brain.send>) => { const r = await brain.send(...a); cost += r.cost ?? 0; return r; } };
  const ideas = await plainly(() => findIdeas(counted, models.use.growth, run, open, tried, signal));
  if (!ideas.length) throw new CloudError("claude", "The growth agent found nothing worth changing this time.");
  await cloud("growth.suggest", { ...at, host, run: run.id, ideas });
  return { moves: await cloud("growth.list", { ...at, host }), cost };
}
async function about(w: Who, id: string) {
  const at = { token: w.token, team: w.team ?? null }, m = (await cloud("growth.list", at)).find((x) => x.id === id);
  if (!m) throw new CloudError("not_found", "That idea doesn’t exist any more.");
  const p = (await cloud("problems.list", { ...at, host: m.host })).find((x) => x.key === m.problem);
  if (!p) throw new CloudError("not_found", "The problem behind this idea is gone, so there is nothing to measure.");
  return { at, m, p };
}
/** The visitors a check sends: whoever hit the problem in the test that saw it last, at least three. */
export async function checkPrice(w: Who, id: string, factor: number) {
  const { at, m, p } = await about(w, id), [run, models] = await Promise.all([cloud("runs.get", { ...at, uuid: p.run }), cloud("models.ofTeam", at)]), hit = assemble(run).analysis?.findings.find((f) => f.id === p.finding)?.visitors.length ?? 0;
  const count = Math.min(10, Math.max(3, hit));
  return { move: m, visitors: count, cost: estimate(models.use, count) * factor, limit: run.limit / 1e6 };
}
/** The change is live: the same visitors look for the problem again. */
export async function measure(w: Who, id: string, most?: number) {
  const { at, m, p } = await about(w, id), models = await cloud("models.ofTeam", at);
  if (m.state !== "approved") throw new CloudError("invalid", m.state === "measuring" ? "A test is measuring this already." : "Approve the idea first.");
  const run = await retest({ token: w.token, team: models.team, source: w.source }, p.run, p.finding, most);
  await cloud("growth.measuring", { ...at, id, check: run.uuid });
  return run;
}
