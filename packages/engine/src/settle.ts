// Final touches to a report, made once when it is written. Stored reports are never settled again, so they read as they always did.
import { weightOf } from "./character.ts";
import { measuredBy } from "./insight.ts";
import { byParts } from "./staying.ts";
import { completed, ids, leftOverCopy, overProblem, type Analysis, type Finding, type Run, type Severity, type Visit } from "./types.ts";

/** Why a finding without proof moved to "Check with people". */
const NO_PROOF = "No quote and screen back this up.", NO_QUOTE = "No quote backs this up.";

/** True when a failed measured check backs the finding, or one of its steps has both something the person said and a screen of it. What is read or heard part by part has no screens: there it takes what the person said at that part, or a sentence of the work itself. */
export function hasProof(run: Run, f: Finding): boolean {
  return !!f.check || f.evidence.some((e) => {
    const step = run.visits.find((v) => v.id === e.visitor)?.steps[e.step];
    return !!step && step.part !== undefined ? step.act.comment.trim() !== "" || Boolean(e.quote?.trim()) : !!step && step.act.comment.trim() !== "" && step.screenshot !== "";
  });
}

/** Findings without proof move to `unsure`, after any already there. Those that stay are numbered again from F1. */
export function needsProof(run: Run, a: Analysis): Analysis {
  const kept = a.findings.filter((f) => hasProof(run, f)), moved = a.findings.filter((f) => !hasProof(run, f));
  const before = a.unsure ?? [];
  return {
    ...a,
    findings: kept.map((f, n) => ({ ...f, id: `F${n + 1}` })),
    ...(moved.length ? { unsure: [...before, ...moved.map((f, n) => ({ ...f, id: `U${before.length + n + 1}`, shownWhy: byParts(run) ? NO_QUOTE : NO_PROOF }))] } : {}),
  };
}

/** True when a visit couldn't go on: the person left over a problem, gave up on the task, or never reached the test's goal. A bot check is there because of the test's own browser, so ending at one is none of these, nor is ending where a saved copy does. */
export function stopped(run: Run, v: Visit): boolean {
  if (v.leaveReason === "bot_check" || leftOverCopy(v)) return false;
  const goal = run.setup.goal;
  return overProblem(run, v) || v.interview?.task_outcome === "gave_up" || (!!(goal?.page || goal?.text) && v.reachedAt === undefined);
}

/** A page's own address, without what follows ? or #. */
const pageOf = (url: string) => url.replace(/[?#].*$/, "").replace(/(?<!\/)\/+$/, "");
/** How close to the end of a visit a problem must be to have ended it, in steps. */
const NEAR = 3;
const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.replace(/(ing|es|ed|s)$/, "")));
/** A price that isn't there or can't be found. People say this in so many ways that shared words don't tell. */
const PRICE = /\b(pric(e|es|ing)|costs?|fees?)\b/i, MISSING = /\b(hard to (find|see)|hidden|hides?|missing|nowhere|never (saw|found|shown?)|not (shown|there|listed|given|said)|isn.t (shown|there|listed)|can.?t (find|see|tell)|cannot (find|see|tell)|couldn.t (find|see)|(do|does|did)n.t (find|see|show|say|list)|no (clear )?(prices?|pricing|costs?)|without (a )?(price|prices|pricing))\b/i;
const noPrice = (t: string) => PRICE.test(t) && MISSING.test(t);
/** Whether what a visitor noted is this problem: at least half of the title's longer words, and never just one. */
function sameWords(title: string, note: string): boolean {
  if (noPrice(title) && noPrice(note)) return true;
  const a = words(title), b = words(note), both = [...a].filter((w) => b.has(w)).length;
  return both >= 2 && both * 2 >= a.size;
}
/** True when a visit couldn't go on and this finding was among the last things it met. Someone who saw a typo early and left later over something else wasn't stopped by the typo. */
export function stoppedOver(run: Run, v: Visit, f: Finding): boolean {
  if (!stopped(run, v)) return false;
  // Late, and they noted nothing else after it. What someone noted last says why they left.
  const late = (steps: number[], of: Visit) => steps.some((s) => s >= of.steps.length - NEAR && !of.steps.slice(s + 1).some((x) => x.act.issue.trim() && !sameWords(f.title, x.act.issue) && !sameWords(of.steps[s]!.act.issue, x.act.issue)));
  const own = f.evidence.filter((e) => e.visitor === v.id).map((e) => e.step);
  if (own.length) return late(own, v);
  // The writer names a few steps for everyone. For the others, what they noted themselves says when they met it.
  const noted = v.steps.flatMap((s, n) => (sameWords(f.title, s.act.issue) ? [n] : []));
  if (noted.length) return late(noted, v);
  // Nobody is guessed at when the second look only half agreed.
  if (f.shown === "partly") return false;
  // Someone who noted nothing isn't guessed at when everyone who was named met it early and went on.
  const named = run.visits.filter((x) => f.visitors.includes(x.id)).flatMap((x) => { const at = f.evidence.filter((e) => e.visitor === x.id).map((e) => e.step); return at.length ? [late(at, x)] : []; });
  if (named.length && !named.includes(true)) return false;
  // Otherwise they count when they ended where the problem was seen.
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

/** The writer knows visitors by number. A reader knows them by name: the first name, or the whole one when two people share it. */
export function withNames(run: Run, a: Analysis): Analysis {
  const first = (v: Visit) => v.persona.name.trim().split(/\s+/)[0]!, names = new Map(run.visits.map((v) => [v.id, run.visits.some((x) => x.id !== v.id && first(x) === first(v)) ? v.persona.name : first(v)]));
  const said = (x: unknown): unknown => {
    // A number on its own is data that points at a visit.
    if (typeof x === "string") return names.has(x) ? x : x.replace(/\bV\d{2,}\b/g, (id) => names.get(id) ?? id);
    if (Array.isArray(x)) return x.map(said);
    return x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, said(v)])) : x;
  };
  return said(a) as Analysis;
}

/** Everything a report goes through after the analyst and the second look. A failed check counts as proof, so checks come first. */
export function settle(run: Run, a: Analysis): Analysis {
  return withNames(run, measure(run, needsProof(run, withChecks(run, a))));
}
