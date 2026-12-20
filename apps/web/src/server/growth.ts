// Asks the growth agent what to do next: on one website, from its newest report and its open problems, or for everything, from totals the backend puts together.
import "server-only";
import { estimate, estimateGrowth, estimateWider, findIdeas, findWider, type Run } from "@climbos/engine";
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
/** What there is to go on for the whole team. Without a CRM only the website tested last is left. */
async function everything(w: Who) {
  const at = { token: w.token, team: w.team ?? null }, told = await cloud("growth.facts", at), [problems, tried, models] = await Promise.all([cloud("problems.list", at), cloud("growth.list", at), cloud("models.ofTeam", at)]);
  const open = problems.filter((p) => p.state === "open"), busy = new Set(tried.filter((t) => t.state === "approved" || t.state === "measuring").map((t) => t.problem)), waiting = open.filter((p) => !busy.has(p.key));
  return { at, told, open, tried: tried.filter((t) => t.kind === "website"), models, newest: [...waiting].sort((a, b) => b.last - a.last)[0] ?? null };
}
/** Dollars of credit, before anything is spent. Null when there is nothing to work on. An empty host is everything. */
export async function priceOf(w: Who, host: string, factor: number): Promise<number | null> {
  if (!host) {
    const e = await everything(w);
    return e.told.can.length === 1 ? (e.newest ? estimateGrowth(e.models.use.growth) * factor : null) : e.told.enough || e.newest ? estimateWider(e.models.use.growth) * factor : null;
  }
  const { waiting, models } = await material(w, host);
  return waiting.length ? estimateGrowth(models.use.growth) * factor : null;
}
/** Answers the new list, and what it cost in dollars. */
export async function plan(w: Who, host: string, signal: AbortSignal): Promise<{ moves: Move[]; cost: number }> {
  if (!host) {
    const e = await everything(w);
    if (e.told.can.length === 1 && e.newest) return await plan(w, e.newest.host, signal);
    if (e.told.can.length === 1 || !(e.told.enough || e.newest)) throw new CloudError("invalid", "There is nothing to go on yet. Test a website or bring in your people first.");
    const { brain, cost } = counted(w, e.models.team), ideas = await plainly(() => findWider(brain, e.models.use.growth, e.told.facts, e.told.can, e.open, e.tried, signal));
    const { kept } = ideas.length ? await cloud("growth.propose", { token: w.token, team: e.models.team, ideas }) : { kept: 0 };
    if (!kept) throw new CloudError("claude", "The growth agent found nothing worth doing this time.");
    return { moves: await cloud("growth.list", e.at), cost: cost() };
  }
  const { at, open, tried, models, waiting } = await material(w, host);
  if (!open.length) throw new CloudError("invalid", `climbOS knows no open problems on ${host}. Run a full test first.`);
  if (!waiting.length) throw new CloudError("invalid", "Every open problem already has an approved idea. Measure those first.");
  // The report that saw the newest problem has the most to say about it.
  const newest = [...waiting].sort((a, b) => b.last - a.last)[0]!, run: Run = assemble(await cloud("runs.get", { ...at, uuid: newest.run }));
  const { brain, cost } = counted(w, models.team), ideas = await plainly(() => findIdeas(brain, models.use.growth, run, open, tried, signal));
  if (!ideas.length) throw new CloudError("claude", "The growth agent found nothing worth changing this time.");
  await cloud("growth.suggest", { ...at, host, run: run.id, ideas });
  return { moves: await cloud("growth.list", { ...at, host }), cost: cost() };
}
/** Claude, and what it charged so far in dollars. */
function counted(w: Who, team: Parameters<typeof gateway>[1]) {
  let spent = 0; const brain = gateway(w.token, team);
  return { brain: { send: async (...a: Parameters<typeof brain.send>) => { const r = await brain.send(...a); spent += r.cost ?? 0; return r; } }, cost: () => spent };
}
async function about(w: Who, id: string) {
  const at = { token: w.token, team: w.team ?? null }, m = (await cloud("growth.list", at)).find((x) => x.id === id);
  if (!m) throw new CloudError("not_found", "That idea doesn’t exist any more.");
  if (m.kind !== "website") throw new CloudError("invalid", "climbOS counts the results of this one by itself.");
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
