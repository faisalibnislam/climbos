// Findings as data: in groups, as CSV, and the before and after of a retest. No React here, so it can be tested.
import { completed, pageOf, problemId, title, type Finding, type FindingArea, type Run, type Severity, type Step, type Visit } from "@climbos/engine";

/** A problem as the Problems list keeps it, as far as these need it. */
export type Kept = { key: string; first: number; times: number; back: boolean; state: "open" | "fixed"; owner: string | null; due: number | null };
export type By = "rank" | "page" | "area" | "severity";
const NO_PAGE = "Page not recorded";
const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];

/** Findings in groups: each group keeps the report's order, worst first. */
export function groupFindings(run: Run, all: Finding[], by: By): { name: string; findings: Finding[] }[] {
  if (by === "rank") return [{ name: "", findings: all }];
  const key = (f: Finding) => (by === "page" ? pageOf(run, f) || NO_PAGE : by === "area" ? title("finding", f.area) : title("severity", f.severity));
  const groups = Map.groupBy(all, key), order = by === "severity" ? SEVERITIES.map((s) => title("severity", s)) : [];
  return [...groups].map(([name, findings]) => ({ name, findings })).sort((a, b) => (order.length ? order.indexOf(a.name) - order.indexOf(b.name) : Number(a.name === NO_PAGE) - Number(b.name === NO_PAGE) || b.findings.length - a.findings.length || (a.name < b.name ? -1 : 1)));
}

const cell = (v: string | number) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
/** Every finding as a row: reach, severity, fix, where it stands across tests, who owns it, and a link. */
export function findingsCsv(run: Run, id: string, all: Finding[], problems: Kept[], people: { id: string; name: string; email: string }[], origin: string) {
  const n = completed(run).length;
  const rows: (string | number)[][] = [["Problem", "Severity", "Area", "Visitors who hit it", "Visitors", "Reach (%)", "Effort", "Fix", "Detail", "Page", "First seen", "Tests that saw it", "Came back", "State", "Owner", "Due", "Link"]];
  for (const f of all) {
    const p = problems.find((x) => x.key === problemId(run, f)), owner = p?.owner ? people.find((x) => x.id === p.owner) : undefined;
    rows.push([f.title, title("severity", f.severity), title("finding", f.area as FindingArea), f.visitors.length, n, n ? Math.round((f.visitors.length / n) * 100) : 0, f.effort, f.recommendation, f.detail, pageOf(run, f),
      p ? new Date(p.first).toISOString().slice(0, 10) : "", p?.times ?? "", p?.back ? "yes" : "", p ? (p.state === "fixed" ? "Fixed" : "Open") : "", owner ? owner.name || owner.email : "", p?.due ? new Date(p.due).toISOString().slice(0, 10) : "",
      `${origin}/app/tests/${id}?tab=findings#${encodeURIComponent(f.id)}`]);
  }
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
export type Pair = { before: { uuid: string; visit: Visit; step: Step; date: string }; after: { uuid: string; visit: Visit; step: Step; date: string } | null };
/** The screen where the problem was seen, and the same visitor's screen on that page in the retest. */
export function pairOf(before: Run, beforeId: string, after: Run, afterId: string, key: string): Pair | null {
  const f = before.analysis?.findings.find((x) => problemId(before, x) === key);
  const e = f?.evidence.map((x) => ({ visit: before.visits.find((v) => v.id === x.visitor), step: x.step })).find((x) => x.visit?.steps[x.step]?.screenshot);
  if (!e?.visit) return null;
  const old = e.visit.steps[e.step]!, path = (u: string) => { try { return new URL(u).pathname; } catch { return u; } };
  // The same person, or failing that, the first visitor of the retest who reached that page.
  const again = after.analysis?.findings.find((x) => problemId(after, x) === key || x.problem === key)?.evidence.map((x) => ({ visit: after.visits.find((v) => v.id === x.visitor), step: x.step })).find((x) => x.visit?.steps[x.step]);
  const same = after.visits.find((v) => v.persona.id === e.visit!.persona.id), candidates = [same, ...after.visits.filter((v) => v !== same)].filter((v): v is Visit => Boolean(v));
  let now: { visit: Visit; step: Step } | null = again?.visit ? { visit: again.visit, step: again.visit.steps[again.step]! } : null;
  for (const v of candidates) { if (now) break; const s = v.steps.find((x) => x.screenshot && path(x.url) === path(old.url)); if (s) now = { visit: v, step: s }; }
  return { before: { uuid: beforeId, visit: e.visit, step: old, date: before.date }, after: now ? { uuid: afterId, ...now, date: after.date } : null };
}
