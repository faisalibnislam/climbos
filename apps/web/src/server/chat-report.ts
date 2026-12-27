// A finished test as a chat app reads it: who the visitors are, so it can say names and ask the right one, and the checks without the ones that passed.
import { completed, countedIn, endTitle, type Run } from "@climbos/engine";

/** With more people than this, only who they are and why they left. */
const IN_FULL = 20;
export function chatReport(run: Run) {
  // Of what only asks questions nobody has left, and whoever got to the end of a story did just that.
  const done = new Set(completed(run).map((v) => v.id)), full = run.visits.length <= IN_FULL, checks = run.audit?.checks;
  return {
    people: run.visits.map((v) => {
      const p = v.persona, i = v.interview, finished = done.has(v.id);
      return { id: v.id, name: p.name, who: `${p.age}, ${p.occupation}, ${p.country}`, finished, ...(finished && !countedIn(run) ? { left_because: endTitle(run, v) } : {}), ...(finished && i && full ? { best: i.best, worst: i.worst, would_change: i.one_change } : {}) };
    }),
    technical: checks ? { passed: checks.filter((c) => c.result === "pass").length, to_fix: checks.filter((c) => c.result === "fail" || c.result === "warning").map((c) => ({ area: c.area, title: c.title, result: c.result, detail: c.detail, examples: c.examples.slice(0, 3) })) } : null,
  };
}
