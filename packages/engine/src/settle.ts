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

/** Worst first. */
const RANK = ids<Severity>("severity");

/**
 * How serious a finding is, from how many finished visits hit it and how many of those stopped. A visit out of character counts half.
 * The writer's rating can raise it one step, never lower it. `hit` and `stopped` count visits, not weights.
 */
export function measuredSeverity(run: Run, f: Finding, weight = weightOf(run)): { severity: Severity; hit: number; stopped: number } {
  const done = completed(run), n = done.length, who = done.filter((v) => f.visitors.includes(v.id)), out = who.filter((v) => stopped(run, v));
  const sum = (list: Visit[]) => list.reduce((t, v) => t + (weight.get(v.id) ?? 1), 0), h = sum(who), s = sum(out);
  const measured: Severity = s >= Math.max(1, 0.2 * n) ? "critical" : s > 0 || h >= 0.4 * n ? "high" : h >= Math.max(2, 0.15 * n) ? "medium" : "low";
  const at = RANK.indexOf(measured), raised = RANK.indexOf(f.severity) < at ? RANK[at - 1]! : measured;
  return { severity: raised, hit: who.length, stopped: out.length };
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
