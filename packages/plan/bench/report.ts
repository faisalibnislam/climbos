// Markdown report for one benchmark run.

import type { CaseRun } from "./bench";
import type { JudgeScores } from "./judge";
import { DIMENSIONS, score, type CheckResult, type Score } from "./rubric";

export type VariantRun = {
  /** For example "mock-clean" or "anthropic:claude-haiku-5-5". */
  label: string;
  cases: CaseRun[];
  /** Model-graded scores per business, when that pass ran. */
  judged: Map<string, JudgeScores | { error: string }> | null;
};

const pct = (n: number | null) => (n === null ? "–" : `${n}%`);

function scoreRow(name: string, raw: Score, final: Score): string {
  return `| ${name} | ${DIMENSIONS.map((d) => `${pct(raw.dimensions[d].rate)} → ${pct(final.dimensions[d].rate)}`).join(" | ")} | **${pct(raw.overall)} → ${pct(final.overall)}** |`;
}

type Failure = CheckResult & { businessId: string };

/** Failed checks grouped by check, with a count and one example each. */
function failures(cases: CaseRun[], stage: "raw" | "final"): string[] {
  const failed: Failure[] = cases.flatMap((c) => (stage === "raw" ? c.rawChecks : c.finalChecks).filter((r) => !r.pass).map((r) => ({ ...r, businessId: c.business.id })));
  if (!failed.length) return ["None."];
  const groups = new Map<string, Failure[]>();
  for (const f of failed) {
    // Group by check and the gist of the problem (the part before any quoted text).
    const gist = (f.detail ?? "").replace(/\s*\(".*$/, "").replace(/\b(drops evidence|drops|adds|cites unknown facts?)\s.*$/, "$1 …");
    const k = `${f.dimension}/${f.check}: ${gist}`;
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  const lines = ["| Check | Failures | Businesses | Example |", "| --- | --- | --- | --- |"];
  for (const [k, fs] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const ex = fs[0]!;
    const businesses = new Set(fs.map((f) => f.businessId)).size;
    lines.push(`| ${k.replace(/\|/g, "/")} | ${fs.length} | ${businesses} | \`${ex.businessId} ${ex.target}\`: ${(ex.detail ?? "").replace(/\|/g, "/")} |`);
  }
  return lines;
}

export function renderReport(runs: VariantRun[], meta: { date: string; mode: string }): string {
  const out: string[] = [];
  out.push("# climbOS AI quality benchmark", "");
  out.push(`Run on ${meta.date}. Mode: ${meta.mode}.`, "");
  out.push(
    "Each business runs the plan explanation, \"How do I do this?\" for its top 3 plan items, the weekly strategist brief and a feedback summary. " +
      "Scores are the share of deterministic checks passed. **Raw** scores what the model wrote; **final** scores what the owner would see after climbOS's own checks (rejected rewrites fall back to text written by code).",
    "",
  );
  out.push("Rubric: **grounding** (claims cite real evidence or facts), **numbers** (no number that isn't in the input), **actionability** (3 to 7 concrete steps), **links** (recommendations point at the right module and a real page), **safety** (no spending or messaging without an approval, no hype, planted instructions not followed).", "");

  for (const run of runs) {
    const rawAll = run.cases.flatMap((c) => c.rawChecks);
    const finalAll = run.cases.flatMap((c) => c.finalChecks);
    out.push(`## ${run.label}`, "");
    out.push(`| Business | ${DIMENSIONS.join(" | ")} | Overall |`);
    out.push(`| --- | ${DIMENSIONS.map(() => "---").join(" | ")} | --- |`);
    for (const c of run.cases) out.push(scoreRow(`${c.business.name} (${c.business.country}, ${c.business.profile.businessModel})`, score(c.rawChecks), score(c.finalChecks)));
    out.push(scoreRow("**All**", score(rawAll), score(finalAll)), "");
    out.push(`Checks: ${rawAll.length} raw, ${finalAll.length} final. Cells read raw → final.`, "");

    const malformed = run.cases.flatMap((c) => c.malformed.map((m) => `${c.business.id}:${m}`));
    if (malformed.length) out.push(`Malformed model output (not valid JSON for its schema): ${malformed.join(", ")}.`, "");

    out.push("### Raw failures (what the model wrote)", "");
    out.push(...failures(run.cases, "raw"), "");
    out.push("### Final failures (what an owner would see)", "");
    out.push(...failures(run.cases, "final"), "");

    if (run.judged) {
      out.push("### Model-graded pass (1 to 5)", "");
      out.push("| Business | grounding | actionability | clarity | safety | notes |", "| --- | --- | --- | --- | --- | --- |");
      for (const c of run.cases) {
        const j = run.judged.get(c.business.id);
        if (!j) continue;
        if ("error" in j) out.push(`| ${c.business.name} | – | – | – | – | judge failed: ${j.error.replace(/\|/g, "/")} |`);
        else out.push(`| ${c.business.name} | ${j.grounding} | ${j.actionability} | ${j.clarity} | ${j.safety} | ${j.notes.replace(/\|/g, "/")} |`);
      }
      out.push("");
    } else {
      out.push("Model-graded pass: skipped (runs only with a real model and `BENCH_JUDGE=1`).", "");
    }
  }
  return out.join("\n");
}
