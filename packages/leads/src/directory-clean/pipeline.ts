import { seniorityOfTitle } from "../clean/titles";
import { companyGroupByRules } from "./companies";
import { industryByRules } from "./industries";
import { IndustryE5, industryByQwen, nameSimilarity, placeByGliner, placeByQwen, TitleE5, titleByQwen } from "./models";
import { placeByRules } from "./places";
import { statusFor, THRESHOLDS, type CleanStatus } from "./thresholds";
import { titleByRules } from "./titles";
import { RULES_MODEL, type CleanField, type CleanItem, type CleanModels, type CompanySuggestion, type IndustrySuggestion, type PlaceSuggestion, type TitleSuggestion, type Verdict } from "./types";

// The phases of the pass for one field, on distinct values:
//   rules   -> verdicts for what they settle; `rest` (still unsettled) goes on
//   models  -> e5 or GLiNER on `rest`, in batches; what's still unsure goes on
//   qwen    -> the few values with no usable answer yet, most-used first
// The Directory runs them one at a time (applying results in between, with
// its throttles); the quality gate runs them straight through (cleanField).

export type Phased = { verdicts: Verdict[]; rest: CleanItem[] };

/** Partial answers the rules gave (a title's level or region, a place's country) that a later phase builds on. */
export type PartialAnswers = Map<string, Verdict>;

const verdict = <F extends CleanField>(field: F, key: string, suggestion: Verdict<F>["suggestion"], method: Verdict["method"], confidence: number, model: string, reason: string): Verdict<F> =>
  ({ key, field, suggestion, method, confidence: Math.round(confidence * 1000) / 1000, model, reason }) as Verdict<F>;

export const status = (v: Verdict) => statusFor(v.field, v.method, v.confidence);

/** Rules over many values hold the thread: callers pass a few thousand at a time (the Directory pauses between chunks). */
export function rulesPhase(field: CleanField, items: readonly CleanItem[], partial: PartialAnswers = new Map()): Phased {
  const verdicts: Verdict[] = [];
  const rest: CleanItem[] = [];
  for (const it of items) {
    if (field === "title") {
      const r = titleByRules(it.value);
      if (r?.complete) verdicts.push(verdict("title", it.key, r.suggestion, "rule", r.confidence, RULES_MODEL, r.reason));
      else {
        if (r) partial.set(it.key, verdict("title", it.key, r.suggestion, "rule", r.confidence, RULES_MODEL, r.reason));
        rest.push(it);
      }
    } else if (field === "industry") {
      const r = industryByRules(it.value);
      const v = r ? verdict("industry", it.key, { industry: r.industry }, "rule", r.confidence, RULES_MODEL, r.reason) : null;
      if (v && status(v) === "auto") verdicts.push(v);
      else {
        if (v) partial.set(it.key, v);
        rest.push(it);
      }
    } else if (field === "place") {
      const p = it.place ?? { city: it.value, state: null, country: null };
      const r = placeByRules(p.city, p.state, p.country);
      const v = r ? verdict("place", it.key, r.suggestion, "rule", r.confidence, RULES_MODEL, r.reason) : null;
      if (v && r!.complete && status(v) === "auto") verdicts.push(v);
      else {
        if (v) partial.set(it.key, v);
        rest.push(it);
      }
    } else {
      const g = companyGroupByRules(it);
      for (const r of g.rulings) verdicts.push(verdict("company", r.key, r.suggestion, "rule", r.confidence, RULES_MODEL, r.reason));
      for (const u of g.unsure) rest.push({ key: u.key, value: u.value, rows: it.company!.names.find((n) => n.key === u.key)?.rows ?? 1, canonical: u.canonical, company: it.company });
    }
  }
  return { verdicts, rest };
}

export type ModelOptions = { batch?: number; shouldStop?: () => boolean; between?: (done: number, total: number) => Promise<void> };

/** Reused across batches and runs (the labelled sets' vectors are worked out once). */
export type ModelCache = { titles?: TitleE5; industries?: IndustryE5 };

/** e5 or GLiNER on what the rules left; returns verdicts with any partial answer folded in, and what's still unsure. */
export async function modelPhase(field: CleanField, items: readonly CleanItem[], models: CleanModels, partial: PartialAnswers, cache: ModelCache = {}, o: ModelOptions = {}): Promise<Phased> {
  const verdicts: Verdict[] = [];
  const batch = o.batch ?? (field === "place" ? 16 : 256);
  const rest: CleanItem[] = [];
  for (let i = 0; i < items.length; i += batch) {
    if (o.shouldStop?.()) break;
    const part = items.slice(i, i + batch);
    if (field === "title" && models.has.embed) {
      cache.titles ??= new TitleE5(models);
      const guesses = await cache.titles.guess(part.map((x) => x.value));
      part.forEach((it, n) => {
        const g = guesses[n]!;
        const p = partial.get(it.key)?.suggestion as TitleSuggestion | undefined;
        const ruleLevel = p?.seniority ?? seniorityOfTitle(it.value);
        // The level only when the title is very near a labelled one and the rules found no level word.
        const seniority = (!ruleLevel || ruleLevel === "staff") && g.score >= 0.9 ? g.seniority : ruleLevel;
        verdicts.push(verdict("title", it.key, { department: g.department, seniority, region: p?.region ?? null }, "e5", g.score, models.versions.embed ?? "e5", `nearest known title: ${g.nearest}`));
      });
    } else if (field === "industry" && models.has.embed) {
      cache.industries ??= new IndustryE5(models);
      const guesses = await cache.industries.guess(part.map((x) => x.value));
      part.forEach((it, n) => {
        const g = guesses[n]!;
        const v = verdict("industry", it.key, { industry: g.industry }, "e5", g.score, models.versions.embed ?? "e5", `nearest industry: ${g.top.slice(0, 3).join(", ")}`);
        verdicts.push(v);
      });
    } else if (field === "place" && models.has.entities) {
      for (const it of part) {
        const p = it.place ?? { city: it.value, state: null, country: null };
        const text = [p.city, p.state, p.country].filter(Boolean).join(", ");
        const g = await placeByGliner(models, text);
        if (g) verdicts.push(verdict("place", it.key, g.suggestion, "gliner", g.score, models.versions.entities ?? "gliner", "read by GLiNER"));
      }
    } else if (field === "company" && models.has.embed && THRESHOLDS.company.e5) {
      // (Off since the gate: e5 judged name pairs worse than chance. Kept for when a better model is measured.)
      const sims = await nameSimilarity(models, part.map((x) => ({ a: x.value, b: x.canonical ?? x.value })));
      part.forEach((it, n) =>
        verdicts.push(verdict("company", it.key, { name: it.canonical!, evidence: "similar by e5; the same domain" } as CompanySuggestion, "e5", sims[n]!, models.versions.embed ?? "e5", `reads like ${it.canonical} (e5), same domain`)),
      );
    }
    await o.between?.(Math.min(items.length, i + batch), items.length);
  }
  // What the models settled replaces the rules' partial answer; the rest keeps it and stays unsure.
  const settled = new Map(verdicts.filter((v) => status(v) !== "none").map((v) => [v.key, v]));
  for (const it of items) if (!settled.has(it.key)) rest.push(it);
  return { verdicts: [...settled.values()], rest };
}

/** Qwen on the few values still without a usable answer, most-used first. */
export async function qwenPhase(field: CleanField, items: readonly CleanItem[], models: CleanModels, max: number, cache: ModelCache = {}, o: ModelOptions = {}): Promise<Phased> {
  const verdicts: Verdict[] = [];
  if (!models.has.llm || field === "company") return { verdicts, rest: [...items] };
  const todo = [...items].sort((a, b) => b.rows - a.rows).slice(0, max);
  const model = models.versions.llm ?? "qwen";
  let done = 0;
  for (const it of todo) {
    if (o.shouldStop?.()) break;
    if (field === "title") {
      const r = await titleByQwen(models, it.value);
      if (r) verdicts.push(verdict("title", it.key, { ...r, region: null }, "qwen", 0.75, model, "Qwen"));
    } else if (field === "industry") {
      const short = models.has.embed ? ((await (cache.industries ??= new IndustryE5(models)).guess([it.value]))[0]?.top ?? []) : [];
      const r = await industryByQwen(models, it.value, short);
      if (r) verdicts.push(verdict("industry", it.key, { industry: r } as IndustrySuggestion, "qwen", 0.75, model, "Qwen, from the nearest industries"));
    } else if (field === "place") {
      const p = it.place ?? { city: it.value, state: null, country: null };
      const r = await placeByQwen(models, [p.city, p.state, p.country].filter(Boolean).join(", "));
      if (r) verdicts.push(verdict("place", it.key, r as PlaceSuggestion, "qwen", 0.7, model, "Qwen, every part in the text"));
    }
    await o.between?.(++done, todo.length);
  }
  const got = new Set(verdicts.map((v) => v.key));
  return { verdicts, rest: items.filter((i) => !got.has(i.key)) };
}

/** Every phase straight through (the quality gate); the final verdict per key with its status. */
export async function cleanField(
  field: CleanField,
  items: readonly CleanItem[],
  models: CleanModels | null,
  opts: { qwenMax?: number; phases?: ("rules" | "models" | "qwen")[]; cache?: ModelCache } = {},
): Promise<Map<string, Verdict & { status: CleanStatus }>> {
  const phases = opts.phases ?? ["rules", "models", "qwen"];
  const partial: PartialAnswers = new Map();
  const out = new Map<string, Verdict & { status: CleanStatus }>();
  const put = (v: Verdict) => out.set(v.key, { ...v, status: status(v) });
  let rest: readonly CleanItem[] = items;
  if (phases.includes("rules")) {
    const r = rulesPhase(field, items, partial);
    r.verdicts.forEach(put);
    rest = r.rest;
  } else if (field === "company") {
    // Without the rules, company groups still need splitting into pairs for e5.
    rest = items.flatMap((it) => (it.company?.names ?? []).filter((n) => n.value !== it.company!.names[0]!.value).map((n) => ({ key: n.key, value: n.value, rows: n.rows, canonical: it.company!.names[0]!.value })));
  }
  if (models && phases.includes("models")) {
    const m = await modelPhase(field, rest, models, partial, opts.cache);
    m.verdicts.forEach(put);
    rest = m.rest;
  }
  if (models && phases.includes("qwen")) {
    const q = await qwenPhase(field, rest, models, opts.qwenMax ?? 50, opts.cache);
    q.verdicts.forEach(put);
    rest = q.rest;
  }
  // Partial rule answers nothing replaced (a title's region, a place's country).
  for (const [k, v] of partial) if (!out.has(k)) put(v);
  return out;
}
