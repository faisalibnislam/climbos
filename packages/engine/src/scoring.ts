// Every number in a report is counted here from the visit records. Claude judges text; it never supplies totals.
import { grasped, judged, noGrade } from "./ad.ts";
import { hiddenAs, kindOf } from "./kinds/index.ts";
import { ageBand, completed, ids, isFriction, pagesSeen, patienceBand, skillBand, title, type Audit, type CheckArea, type Intent, type Leave, type Run, type Visit } from "./types.ts";

export type Score = { id: string; title: string; value: number; weight: number; basis: string; letter: string };
export type Scorecard = { scores: Score[]; overall: number; letter: string };
export const letter = (v: number) => (v >= 90 ? "A" : v >= 80 ? "B" : v >= 70 ? "C" : v >= 60 ? "D" : "F");
const average = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
/** A 1 to 5 rating as 0 to 100. */
const percent = (rating: number) => Math.max(0, ((rating - 1) / 4) * 100);

/** 0 to 100: passes count in full, warnings half, unchecked items not at all. */
export function technical(a: Audit, area?: CheckArea): number | null {
  const used = a.checks.filter((c) => c.result !== "notChecked" && (!area || c.area === area)), total = used.reduce((n, c) => n + c.weight, 0);
  return total > 0 ? (used.reduce((n, c) => n + c.weight * (c.result === "pass" ? 1 : c.result === "warning" ? 0.5 : 0), 0) / total) * 100 : null;
}

/** Who took part, in the kind's words: visitors for a website. */
const many = (run: Run) => { const k = kindOf(run.setup); return k.type === "website" ? "visitors" : k.readers; };

export function scorecard(run: Run): Scorecard | null {
  const done = completed(run), a = run.analysis, who = many(run);
  // A test made harder on purpose says nothing about how the site usually does.
  if (!a || !done.length || run.setup.condition || noGrade(run)) return null;
  // Someone who never noticed an ad or a post can't say how clear or trustworthy it is. What they did still counts.
  const n = done.length, able = judged(run), k = able.length, answers = able.map((v) => v.interview!), s = stats(run), it = hiddenAs(kindOf(run.setup)), saw = new Set(able.map((v) => v.id));
  const understood = (grasped(run).length / k) * 100, primary = a.features.filter((f) => f.primary);
  const discovery = primary.length ? primary.reduce((t, f) => t + ((it ? f.visitors.filter((id) => saw.has(id)) : f.visitors).length / k) * 100, 0) / primary.length : null;
  const live = s.clicks ? (1 - s.deadClicks / s.clicks) * 100 : 100, friction = (s.friction / n) * 100;
  const ease = percent(average(answers.map((i) => i.ease))), needs = able.filter((v) => v.persona.need !== "none").map((v) => v.interview!);
  const score = (id: string, name: string, value: number, weight: number, basis: string): Score => ({ id, title: name, value, weight, basis, letter: letter(value) });
  const scores = [
    score("clarity", "Clarity", understood * 0.5 + percent(average(answers.map((i) => i.clarity))) * 0.5, 0.25, it ? `Half: ${who} who noticed the ${it} and could say what it ${it === "ad" ? "offers" : "was for"}. Half: their clarity rating.` : `Half: ${who} who understood the purpose. Half: their clarity rating.`),
    score("navigation", it ? (it === "ad" ? "Picking up the offer" : "Picking up the message") : "Navigation", discovery === null ? live : discovery * 0.6 + live * 0.4, 0.2, discovery === null ? "Clicks that did something." : `60%: ${it ? `${who} who noticed the ${it} and what it mainly offers` : `${who} who found the main features`}. 40%: clicks that did something.`),
    score("trust", "Trust", percent(average(answers.map((i) => i.trust))), 0.2, it ? `The trust rating of ${who} who noticed the ${it}.` : `${who[0]!.toUpperCase()}${who.slice(1)}’ trust rating.`),
    score("ease", it ? "Ease of reading" : "Ease of use", ease * 0.6 + (100 - friction) * 0.4, 0.2, `60%: ease rating${it ? ` from ${who} who noticed the ${it}` : ""}. 40%: ${who} who didn’t leave because of a problem.`),
  ];
  const measured = run.audit ? technical(run.audit, "accessibility") : null;
  if (measured !== null) {
    const people = needs.length ? percent(average(needs.map((i) => i.ease))) : null;
    scores.push(score("accessibility", "Accessibility", people === null ? measured : measured * 0.7 + people * 0.3, 0.15, people === null ? "Measured checks." : `70%: measured checks. 30%: ease rating from ${who} with access needs.`));
  }
  const overall = scores.reduce((t, x) => t + x.value * x.weight, 0) / scores.reduce((t, x) => t + x.weight, 0);
  return { scores, overall, letter: letter(overall) };
}

export function stats(run: Run) {
  const done = completed(run), steps = done.flatMap((v) => v.steps), clicks = steps.filter((s) => s.act.action === "click");
  return {
    visitors: done.length, clicks: clicks.length, deadClicks: clicks.filter((s) => s.nothingHappened).length, reachedFinal: done.filter((v) => v.steps.some((s) => s.stoppedAt != null)).length,
    friction: done.filter((v) => isFriction(v.leaveReason)).length, oneScreen: done.filter((v) => v.steps.length <= 1).length,
    averageSteps: average(done.map((v) => v.steps.length)), averagePages: average(done.map(pagesSeen)),
    leaveReasons: ids<Leave>("leave").map((reason) => ({ reason, count: done.filter((v) => v.leaveReason === reason).length })).filter((r) => r.count).sort((a, b) => b.count - a.count),
    intents: ids<Intent>("intent").map((intent) => ({ intent, count: judged(run).filter((v) => v.interview?.intent === intent).length })),
  };
}

export type GroupKind = "age" | "device" | "skill" | "patience" | "language" | "country" | "need" | "gender" | "income" | "job" | "audience";
/** "audience" is left out: only a combined report of several audiences has it. */
export const groupKinds = ids<GroupKind>("group").filter((k) => k !== "audience");
/** Groups where a model's stereotypes could pass for results. */
export const needsCaution = (k: GroupKind) => ["gender", "income", "country", "job"].includes(k);
export function groupOf(k: GroupKind, v: Visit): string {
  const p = v.persona;
  switch (k) {
    case "age": return ageBand(p);
    case "device": return title("device", v.device);
    case "skill": return skillBand(p);
    case "patience": return patienceBand(p);
    case "language": return title("english", p.english);
    case "country": return p.country;
    case "need": return title("need", p.need);
    case "gender": return p.gender;
    case "income": return title("income", p.income);
    case "job": return p.occupation.charAt(0).toUpperCase() + p.occupation.slice(1);
    case "audience": return v.audience ?? "Unknown";
  }
}
const titles = (k: "english" | "need" | "income") => ids(k).map((i) => title(k, i));
const ORDER: Partial<Record<GroupKind, string[]>> = { age: ["18–29", "30–44", "45–59", "60+"], skill: ["Low", "Medium", "High"], patience: ["Low", "Medium", "High"], language: titles("english"), need: titles("need"), income: titles("income") };

export type GroupRow = { name: string; count: number; understood: number; friction: number; clarity: number; ease: number; trust: number; wouldReturn: number; /** When some may never notice what is tested, how many did: the ones the marks come from. */ noticed?: number };
/** Below this, a difference says more about the individual than the group. When some may never notice what is tested, only those who did count. */
export const isSmall = (r: GroupRow) => (r.noticed ?? r.count) < 3;
/** `named` puts the groups in that order, such as audiences in the order they were added. */
export function groupRows(k: GroupKind, run: Run, named?: string[]): GroupRow[] {
  const understood = new Set(grasped(run)), able = new Set(judged(run)), hides = hiddenAs(kindOf(run.setup)), groups = Map.groupBy(completed(run), (v) => groupOf(k, v)), order = named ?? ORDER[k] ?? [];
  const place = (name: string) => (order.includes(name) ? order.indexOf(name) : 99);
  return [...groups].map(([name, visits]): GroupRow => {
    const sure = visits.filter((v) => able.has(v)), of = (key: "clarity" | "ease" | "trust" | "would_return") => average(sure.map((v) => v.interview![key]));
    return { name, count: visits.length, understood: visits.filter((v) => understood.has(v.id)).length, friction: visits.filter((v) => isFriction(v.leaveReason)).length, clarity: of("clarity"), ease: of("ease"), trust: of("trust"), wouldReturn: of("would_return"), ...(hides ? { noticed: sure.length } : {}) };
  }).sort((a, b) => place(a.name) - place(b.name) || b.count - a.count || (a.name < b.name ? -1 : 1));
}

/** The topics whose habits someone in a test was really told, in order. */
const toldAbout = (r: Run) => (r.site?.topics ?? []).filter((t) => r.setup.personas.some((p) => p.life?.habits?.[t])).sort().join();
/** Whether the same people were told habits about other topics in one test than in the other. */
export const otherHabits = (a: Run, b: Run) => toldAbout(a) !== toldAbout(b);

export function compare(run: Run, previous: Run) {
  const now = scorecard(run), then = scorecard(previous);
  if (!now || !then) return null;
  const changes = [{ title: "Overall", before: then.overall, after: now.overall }, ...now.scores.flatMap((s) => { const b = then.scores.find((x) => x.id === s.id); return b ? [{ title: s.title, before: b.value, after: s.value }] : []; })];
  const a = run.audit ? technical(run.audit) : null, b = previous.audit ? technical(previous.audit) : null;
  if (a !== null && b !== null) changes.push({ title: "Technical checks", before: b, after: a });
  const people = (r: Run) => completed(r).map((v) => JSON.stringify(Object.entries(v.persona).sort(([x], [y]) => (x < y ? -1 : 1)))).sort().join();
  const differences: string[] = [], x = run.setup, y = previous.setup;
  if (people(run) !== people(previous)) differences.push(`different ${many(run)}`);
  if (x.mode !== y.mode || x.task !== y.task) differences.push("a different kind of test");
  if (x.devices !== y.devices) differences.push("different devices");
  if (x.visitorModel !== y.visitorModel) differences.push("a different AI model");
  if (x.signedIn !== y.signedIn) differences.push("a different sign-in state");
  if (x.condition !== y.condition) differences.push("different conditions");
  if ((x.ownLanguage === true) !== (y.ownLanguage === true)) differences.push("a different language for their thoughts");
  if (otherHabits(run, previous)) differences.push("habits told about different topics");
  if (x.url !== y.url) differences.push("a different starting page");
  return {
    previousDate: previous.date, changes, differences,
    gone: run.analysis?.earlier.filter((e) => !e.stillPresent).map((e) => e.title) ?? [], still: run.analysis?.earlier.filter((e) => e.stillPresent).map((e) => e.title) ?? [],
  };
}
