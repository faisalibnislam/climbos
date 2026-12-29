// Every number in a report is counted here from the visit records. Claude judges text; it never supplies totals.
import { letter } from "./facts.ts";
import { byOpeners, grasped, judged, noGrade, someCount } from "./ad.ts";
import { INBOX, scenePath } from "./inbox.ts";
import { inDay } from "./more.ts";
import { anyClickLeadsOn, hiddenAs, kindOf } from "./kinds/index.ts";
import { ageBand, completed, ids, madeSince, overProblem, pagesSeen, patienceBand, skillBand, title, type Audit, type CheckArea, type Intent, type Leave, type Run, type Visit } from "./types.ts";

export type Score = { id: string; title: string; value: number; weight: number; basis: string; letter: string };
export type Scorecard = { scores: Score[]; overall: number; letter: string };
const average = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
/** How much one person wanted to go on while they were there, from 1 to 5. 0 when nobody asked them. */
export const wish = (v: Pick<Visit, "steps">): number => average(v.steps.flatMap((s) => (s.act.want ? [s.act.want] : [])));
/** How much people wanted to go on. Each counts once: over all their answers, whoever finished 40 parts would count 40 times as much as whoever left at the first, and losing people early would look like holding them. */
export const wishToGoOn = (visits: Pick<Visit, "steps">[]): number => average(visits.map(wish).filter(Boolean));
/** Which scale a report's grades are on. 2 since engine 4: people are told that the middle of a scale is a normal answer, and the first scale graded it F. 3 since engine 6: ratings count the same, but come from visitors who are harder to please. Two scales are never compared as they are. */
export const gradeScale = (run: Pick<Run, "engine">): 1 | 2 | 3 => (madeSince(run, 6) ? 3 : madeSince(run, 4) ? 2 : 1);
/** A 1 to 5 rating as 0 to 100. Since the second scale 3 is a C, 4 a B and 5 an A. */
const percentOn = (scale: 1 | 2 | 3) => (rating: number) => Math.max(0, scale === 1 ? ((rating - 1) / 4) * 100 : rating <= 3 ? rating * 25 : rating <= 4 ? 75 + (rating - 3) * 10 : 85 + (rating - 4) * 15);

/** 0 to 100: passes count in full, warnings half, unchecked items not at all. */
export function technical(a: Audit, area?: CheckArea): number | null {
  const used = a.checks.filter((c) => c.result !== "notChecked" && (!area || c.area === area)), total = used.reduce((n, c) => n + c.weight, 0);
  return total > 0 ? (used.reduce((n, c) => n + c.weight * (c.result === "pass" ? 1 : c.result === "warning" ? 0.5 : 0), 0) / total) * 100 : null;
}

/** Who took part, in the kind's words: visitors for a website. */
const many = (run: Run) => { const k = kindOf(run.setup); return k.type === "website" ? "visitors" : k.readers; };

export function scorecard(run: Run): Scorecard | null {
  const done = completed(run), a = run.analysis, who = many(run), percent = percentOn(gradeScale(run));
  // A test made harder on purpose says nothing about how the site usually does.
  if (!a || !done.length || run.setup.condition || noGrade(run)) return null;
  // Someone who never noticed an ad or a post can't say how clear or trustworthy it is. What they did still counts.
  const n = done.length, able = judged(run), k = able.length, answers = able.map((v) => v.interview!), s = stats(run), it = hiddenAs(kindOf(run.setup)), saw = new Set(able.map((v) => v.id));
  const understood = (grasped(run).length / k) * 100, primary = a.features.filter((f) => f.primary);
  const discovery = primary.length ? primary.reduce((t, f) => t + ((it ? f.visitors.filter((id) => saw.has(id)) : f.visitors).length / k) * 100, 0) / primary.length : null;
  const kind = kindOf(run.setup), fair = madeSince(run, 4), opened = byOpeners(run), capital = who[0]!.toUpperCase() + who.slice(1);
  // The only buttons of a document are climbOS's own, so clicks say nothing about it.
  const still = fair && !!run.setup.subject && !!kind.still?.(run.setup.subject);
  // On uploaded screens every click leads on, so neither clicks nor reaching the end says anything.
  const led = fair && anyClickLeadsOn(run.setup), mute = still || led;
  // Someone sent to do one thing isn't there to notice the rest. What counts is whether they did it.
  const task = fair && !led && run.setup.mode === "task", goal = run.setup.goal, got = done.reduce((t, v) => t + (goal?.page || goal?.text ? Number(v.reachedAt !== undefined) : v.interview!.task_outcome === "completed" ? 1 : v.interview!.task_outcome === "partly" ? 0.5 : 0), 0) / n * 100;
  // The inbox around an email is climbOS's own, so only clicks in the email itself say something about it.
  const pressed = kind.inbox && madeSince(run, 5) ? done.flatMap((v) => v.steps).filter((x) => x.act.action === "click" && inDay(scenePath(x.url)) === INBOX.email) : null;
  const clicks = pressed?.length ?? s.clicks, live = clicks ? (1 - (pressed?.filter((x) => x.nothingHappened).length ?? s.deadClicks) / clicks) * 100 : 100, friction = (s.friction / n) * 100;
  const ease = percent(average(answers.map((i) => i.ease))), needs = able.filter((v) => v.persona.need !== "none").map((v) => v.interview!);
  const score = (id: string, name: string, value: number, weight: number, basis: string): Score => ({ id, title: name, value, weight, basis, letter: letter(value) });
  const scores = [
    score("clarity", "Clarity", understood * 0.5 + percent(average(answers.map((i) => i.clarity))) * 0.5, 0.25, it ? `Half: ${who} who noticed the ${it} and could say what it ${it === "ad" ? "offers" : "was for"}. Half: their clarity rating.` : `Half: ${who} who ${opened ? "opened it and " : ""}${kind.reads ? "could say what it is about" : "understood the purpose"}. Half: their clarity rating.`),
    ...(mute && discovery === null ? [] : [score("navigation", it ? (it === "ad" ? "Picking up the offer" : "Picking up the message") : still ? "Main points" : "Navigation", mute ? discovery! : task ? got * 0.6 + live * 0.4 : discovery === null ? live : discovery * 0.6 + live * 0.4, 0.2, still ? `${capital} who found the main points.` : led ? `${capital} who found the main features.` : task ? `60%: ${who} who ${goal?.page || goal?.text ? "got to the goal" : "did the task"}. 40%: clicks that did something.` : discovery === null ? "Clicks that did something." : `60%: ${it ? `${who} who noticed the ${it} and what it mainly offers` : `${who} who ${opened ? "opened it and " : ""}found the main features`}. 40%: clicks that did something.`)]),
    score("trust", "Trust", percent(average(answers.map((i) => i.trust))), 0.2, it ? `The trust rating of ${who} who noticed the ${it}.` : opened ? `The trust rating of ${who} who opened it.` : `${capital}’ trust rating.`),
    score("ease", it ? "Ease of reading" : "Ease of use", ease * 0.6 + (100 - friction) * 0.4, 0.2, `60%: ease rating${it ? ` from ${who} who noticed the ${it}` : opened ? ` from ${who} who opened it` : ""}. 40%: ${who} who didn’t leave because of a problem.`),
  ];
  // A work met part by part is there to hold people. Whoever it isn't for says nothing about that, and whoever got to the end or was cut off wasn't put off.
  if (kind.reads) {
    const meant = done.filter((v) => v.leaveReason !== "not_for_me"), stayed = meant.length ? (1 - meant.filter((v) => overProblem(run, v)).length / meant.length) * 100 : 100, wants = wishToGoOn(meant);
    scores.splice(1, scores.findIndex((x) => x.id === "trust") - 1, score("staying", "Holding them", wants ? stayed * 0.5 + percent(wants) * 0.5 : stayed, 0.3, `${wants ? "Half: " : ""}${who} it didn’t put off, leaving out those it isn’t for.${wants ? " Half: how much they wanted to go on." : ""}`));
    Object.assign(scores.at(-1)!, score("ease", "Ease of following", ease, 0.2, "Their ease rating."));
  }
  const measured = run.audit ? technical(run.audit, "accessibility") : null;
  if (measured !== null) {
    const people = needs.length ? percent(average(needs.map((i) => i.ease))) : null;
    scores.push(score("accessibility", "Accessibility", people === null ? measured : measured * 0.7 + people * 0.3, 0.15, people === null ? "Measured checks." : `70%: measured checks. 30%: ease rating from ${who} with access needs.`));
  }
  const overall = scores.reduce((t, x) => t + x.value * x.weight, 0) / scores.reduce((t, x) => t + x.weight, 0);
  return { scores, overall, letter: letter(overall) };
}

export function stats(run: Run) {
  const done = completed(run), steps = done.flatMap((v) => v.steps), clicks = steps.filter((s) => s.act.action === "click" && /* What a saved copy lacks was never there to press. */ !s.copy);
  return {
    visitors: done.length, clicks: clicks.length, deadClicks: clicks.filter((s) => s.nothingHappened).length, reachedFinal: done.filter((v) => v.steps.some((s) => s.stoppedAt != null)).length,
    friction: done.filter((v) => overProblem(run, v)).length, oneScreen: done.filter((v) => v.steps.length <= 1).length,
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
  const understood = new Set(grasped(run)), able = new Set(judged(run)), hides = someCount(run), groups = Map.groupBy(completed(run), (v) => groupOf(k, v)), order = named ?? ORDER[k] ?? [];
  const place = (name: string) => (order.includes(name) ? order.indexOf(name) : 99);
  return [...groups].map(([name, visits]): GroupRow => {
    const sure = visits.filter((v) => able.has(v)), of = (key: "clarity" | "ease" | "trust" | "would_return") => average(sure.map((v) => v.interview![key]));
    return { name, count: visits.length, understood: visits.filter((v) => understood.has(v.id)).length, friction: visits.filter((v) => overProblem(run, v)).length, clarity: of("clarity"), ease: of("ease"), trust: of("trust"), wouldReturn: of("would_return"), ...(hides ? { noticed: sure.length } : {}) };
  }).sort((a, b) => place(a.name) - place(b.name) || b.count - a.count || (a.name < b.name ? -1 : 1));
}

/** The topics whose habits someone in a test was really told, in order. */
const toldAbout = (r: Run) => (r.site?.topics ?? []).filter((t) => r.setup.personas.some((p) => p.life?.habits?.[t])).sort().join();
/** Whether the same people were told habits about other topics in one test than in the other. */
export const otherHabits = (a: Run, b: Run) => toldAbout(a) !== toldAbout(b);

/** Said beside a comparison whose older report was graded on the scale from before. */
export const REGRADED = "The earlier report used an older grading scale. It is graded again here the way this one is, so its numbers differ from the ones in that report.";
/** An older report as if it were made by the newer one's engine, so both are graded alike. */
const alike = (r: Run, by: Run): Run => (gradeScale(r) >= gradeScale(by) ? r : { ...r, engine: { prompts: "", models: {}, ...r.engine, version: by.engine!.version } });
export function compare(run: Run, before: Run) {
  // A saved copy lacks half of what the live website is graded on.
  if (!run.setup.copy !== !before.setup.copy) return null;
  const previous = alike(before, run), regraded = previous !== before && gradeScale(before) === 1, now = scorecard(alike(run, before)), then = scorecard(previous);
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
  if (x.mode === "motivation" && y.mode === "motivation" && (x.ready ?? "mix") !== (y.ready ?? "mix")) differences.push(`${many(run)} more or less ready to buy`);
  if (x.signedIn !== y.signedIn) differences.push("a different sign-in state");
  if (x.condition !== y.condition) differences.push("different conditions");
  if ((x.ownLanguage === true) !== (y.ownLanguage === true)) differences.push("a different language for their thoughts");
  if ((gradeScale(run) === 3) !== (gradeScale(before) === 3)) differences.push(`${many(run)} who are ${gradeScale(run) === 3 ? "harder" : "easier"} to please`);
  if (otherHabits(run, previous)) differences.push("habits told about different topics");
  if (x.url !== y.url) differences.push("a different starting page");
  return {
    previousDate: previous.date, changes, differences, ...(regraded ? { regraded: true as const } : {}),
    gone: run.analysis?.earlier.filter((e) => !e.stillPresent).map((e) => e.title) ?? [], still: run.analysis?.earlier.filter((e) => e.stillPresent).map((e) => e.title) ?? [],
  };
}
