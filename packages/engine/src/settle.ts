// Final touches to a report, made once when it is written. Stored reports are never settled again, so they read as they always did.
import type { Analysis, Finding, Run } from "./types.ts";

/** Why a finding without proof moved to "Check with people". */
const NO_PROOF = "No quote and screen back this up.";

/** True when one of the finding's steps has both something the person said and a screen of it. */
export function hasProof(run: Run, f: Finding): boolean {
  return f.evidence.some((e) => {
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

/** Everything a report goes through after the analyst and the second look. */
export function settle(run: Run, a: Analysis): Analysis {
  return needsProof(run, a);
}
