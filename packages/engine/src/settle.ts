// Final touches to a report, made once when it is written. Stored reports are never settled again, so they read as they always did.
import { weightOf } from "./character.ts";
import { measuredBy } from "./insight.ts";
import { completed, ids, isFriction, type Analysis, type Finding, type Run, type Severity, type Visit } from "./types.ts";

/** Why a finding without proof moved to "Check with people". */
const NO_PROOF = "No quote and screen back this up.";

/** True when a failed measured check backs the finding, or one of its steps has both something the person said and a screen of it. */
export function hasProof(run: Run, f: Finding): boolean {
  return !!f.check || f.evidence.some((e) => {
    const step = run.visits.find((v) => v.id === e.visitor)?.steps[e.step];
    return !!step && step.act.comment.trim() !== "" && step.screenshot !== "";
  });
}

/** Findings without proof move to `unsure`, after any already there. Those that stay are numbered again from F1. */
export function needsProof(run: Run, a: Analysis): Analysis {
  const kept = a.findings.filter((f) => hasProof(run, f)), moved = a.findings.filter((f) => !hasProof(run, f));
  const before = a.unsure ?? [];
  return {
    ...a,
    findings: kept.map((f, n) => ({ ...f, id: `F${n + 1}` })),
    ...(moved.length ? { unsure: [...before, ...moved.map((f, n) => ({ ...f, id: `U${before.length + n + 1}`, shownWhy: NO_PROOF }))] } : {}),
  };
}

/** True when a visit couldn't go on: the person left over a problem, gave up on the task, or never reached the test's goal. */
export function stopped(run: Run, v: Visit): boolean {
  const goal = run.setup.goal;
  return isFriction(v.leaveReason) || v.interview?.task_outcome === "gave_up" || (!!(goal?.page || goal?.text) && v.reachedAt === undefined);
}

/** A page's own address, without what follows ? or #. */
const pageOf = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "");
/** How close to the end of a visit a problem must be to have ended it, in steps. */
const NEAR = 3;
/** True when a visit couldn't go on and this finding was among the last things it met. Someone who saw a typo early and left later over something else wasn't stopped by the typo. */
export function stoppedOver(run: Run, v: Visit, f: Finding): boolean {
  if (!stopped(run, v)) return false;
  const own = f.evidence.filter((e) => e.visitor === v.id);
  if (own.length) return own.some((e) => e.step >= v.steps.length - NEAR);
  // The writer names a few steps for everyone. The others count when they ended where the problem was seen.
  const pages = new Set(f.evidence.flatMap((e) => { const s = run.visits.find((x) => x.id === e.visitor)?.steps[e.step]; return s ? [pageOf(s.url)] : []; }));
  return v.steps.slice(-NEAR).some((s) => pages.has(pageOf(s.url)));
}

/** Worst first. */
const RANK = ids<Severity>("severity");

/**
 * How serious a finding is, from how many finished visits hit it and how many of those stopped. A visit out of character counts half.
 * It never ends more than one level from the writer's own rating. `hit` and `stopped` count visits, not weights.
 */
export function measuredSeverity(run: Run, f: Finding, weight = weightOf(run)): { severity: Severity; hit: number; stopped: number } {
  const done = completed(run), n = done.length, who = done.filter((v) => f.visitors.includes(v.id)), out = who.filter((v) => stoppedOver(run, v, f));
  const sum = (list: Visit[]) => list.reduce((t, v) => t + (weight.get(v.id) ?? 1), 0), h = sum(who), s = sum(out);
  const measured: Severity = s >= Math.max(1, 0.2 * n) ? "critical" : s > 0 || h >= 0.4 * n ? "high" : h >= Math.max(2, 0.15 * n) ? "medium" : "low";
  const at = RANK.indexOf(measured), writer = RANK.indexOf(f.severity), level = writer < at ? at - 1 : Math.max(at, writer - 1);
  return { severity: RANK[level]!, hit: who.length, stopped: out.length };
}

/** Each finding gets the severity of what happened, worst first and then by how many hit it, numbered again from F1. */
export function measure(run: Run, a: Analysis): Analysis {
  const weight = weightOf(run);
  const findings = a.findings.map((f) => { const m = measuredSeverity(run, f, weight); return { ...f, severity: m.severity, measured: { hit: m.hit, stopped: m.stopped, writer: f.severity } }; });
  findings.sort((x, y) => RANK.indexOf(x.severity) - RANK.indexOf(y.severity) || y.visitors.length - x.visitors.length);
  return { ...a, findings: findings.map((f, n) => ({ ...f, id: `F${n + 1}` })) };
}

/** Each finding that a failed measured check speaks to names that check. */
export function withChecks(run: Run, a: Analysis): Analysis {
  return { ...a, findings: a.findings.map((f) => { const check = measuredBy(run, f); return check ? { ...f, check: check.id } : f; }) };
}

/** Everything a report goes through after the analyst and the second look. A failed check counts as proof, so checks come first. */
export function settle(run: Run, a: Analysis): Analysis {
  return measure(run, needsProof(run, withChecks(run, a)));
}
