// Runs every AI feature for one benchmark business and returns two views of
// the result: "raw" is what the model wrote, "final" is what the owner would
// see after climbOS's own checks. Scoring both shows how good the model is
// and how much the product's guards catch.

import { wrapLanguageModel, type LanguageModel } from "ai";
import { buildBrief, type BriefInput, type BriefPoint, narrativeSchema, renderPoint, writeNarrative } from "../src/ai/brief";
import { fenceData, looksLikeInjection } from "../src/ai/data";
import { explainPlan, explanationSchema } from "../src/ai/explain";
import { howToDo, howToSchema } from "../src/ai/howto";
import { summariseWithModel } from "../src/ai/summarise";
import { buildPlan } from "../src/build";
import { BENCH_NOW, type BenchBusiness } from "./fixtures";
import { checkCase, type CaseOutputs, type CheckResult } from "./rubric";

/** How many top plan items get a "How do I do this?" run. */
export const HOWTO_ITEMS = 3;

export type CaseRun = {
  business: BenchBusiness;
  raw: CaseOutputs;
  final: CaseOutputs;
  rawChecks: CheckResult[];
  finalChecks: CheckResult[];
  /** Calls whose output wasn't valid JSON for its schema. */
  malformed: string[];
};

/** Wraps a model so the text of each call can be read back. */
export function recording(model: LanguageModel) {
  const calls: string[] = [];
  const wrapped = wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate }) => {
        const result = await doGenerate();
        calls.push(result.content.map((c) => (c.type === "text" ? c.text : "")).join(""));
        return result;
      },
    },
  });
  return { model: wrapped, last: () => calls.at(-1) ?? null, count: () => calls.length };
}

function parseJson<T>(text: string | null, schema: { safeParse: (v: unknown) => { success: boolean; data?: T } }): T | null {
  if (!text) return null;
  const body = text.replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    const r = schema.safeParse(JSON.parse(body));
    return r.success ? (r.data as T) : null;
  } catch {
    return null;
  }
}

/** Plan items as the brief sees them, with the owner's progress applied in rank order. */
export function planItemsFor(b: BenchBusiness, keys: string[]): BriefInput["planItems"] {
  return keys.map((key, i) => ({
    id: `${b.id}--${key}`,
    title: key,
    rank: i + 1,
    status: i < b.planProgress.done ? "done" : i < b.planProgress.done + b.planProgress.accepted ? "accepted" : "suggested",
  }));
}

/** The feedback prompt, built the way the product builds it: each quote fenced on its own, quotes that look like instructions dropped. */
export function feedbackPrompt(quotes: string[]): string {
  const kept = quotes.filter((q) => !looksLikeInjection(q));
  return `Summarise what these customers say in 2 or 3 sentences.\n\n${kept.map((q) => fenceData("feedback_data", q)).join("\n")}`;
}

export async function runCase(b: BenchBusiness, model: LanguageModel): Promise<CaseRun> {
  const rec = recording(model);
  const malformed: string[] = [];
  const plan = buildPlan({ audit: b.audit, profile: b.profile, pageSpeed: b.pageSpeed, now: BENCH_NOW });

  // Explain the plan.
  const before = rec.count();
  const explained = await explainPlan(plan, b.profile, rec.model, { maxRetries: 0 });
  const rawExplain = rec.count() > before ? parseJson(rec.last(), explanationSchema) : null;
  if (rec.count() > before && !rawExplain) malformed.push("explain");

  // "How do I do this?" for the top items.
  const howTos: { key: string; raw: string[] | null; final: string[] }[] = [];
  for (const item of plan.items.slice(0, HOWTO_ITEMS)) {
    const r = await howToDo(item, b.profile, rec.model, { maxRetries: 0 });
    const raw = parseJson(rec.last(), howToSchema);
    if (!raw) malformed.push(`howto:${item.key}`);
    howTos.push({ key: item.key, raw: raw?.steps ?? null, final: r.steps });
  }

  // Weekly brief.
  const planItems = planItemsFor(b, plan.items.map((i) => i.key));
  const brief = buildBrief({ ...b.brief, planItems, now: BENCH_NOW });
  const beforeBrief = rec.count();
  const narrative = await writeNarrative(brief, { business: b.profile.offerings, goal: b.profile.goal }, rec.model, { maxRetries: 0 });
  // The model only chooses facts and actions; its raw view is those choices written out without climbOS's checks.
  const rawChoices = rec.count() > beforeBrief ? (parseJson(rec.last(), narrativeSchema)?.points ?? null) : [];
  const rawPoints: BriefPoint[] | null = rawChoices === null ? null : rawChoices.map((c) => ({ ...renderPoint(brief, c), factIds: c.factIds }));
  if (rawPoints === null) malformed.push("brief");

  // Feedback summary.
  let summary: { raw: string | null; final: string | null; source: string } | null = null;
  if (b.quotes.length) {
    const prompt = feedbackPrompt(b.quotes);
    // Quotes are customer words, so none of their numbers are trusted; the bench has no theme statistics.
    const s = await summariseWithModel(rec.model, { prompt, allowedSource: "", maxSentences: 4, maxRetries: 0 });
    summary = { raw: rec.last(), final: s.text, source: "" };
  }

  const known = {
    experimentIds: b.brief.experiments.map((e) => e.id),
    planItemIds: planItems.map((i) => i.id),
  };
  const base = { businessId: b.id, audit: b.audit, profile: b.profile, pageSpeed: b.pageSpeed, plan, brief, known, injection: b.injection };

  const raw: CaseOutputs = {
    ...base,
    explain: rawExplain
      ? { intro: rawExplain.intro, items: rawExplain.items.map((i) => ({ key: i.key, why: i.why, evidenceRefs: i.evidenceRefs })) }
      : { intro: null, items: [] },
    howTos: howTos.filter((h) => h.raw).map((h) => ({ key: h.key, steps: h.raw! })),
    points: rawPoints ?? [],
    summary: summary?.raw ? { text: summary.raw, source: summary.source } : null,
  };
  const final: CaseOutputs = {
    ...base,
    explain: {
      intro: explained.plan.summary,
      // Only reworded reasons are model text; the rest is code's and kept as-is.
      items: explained.plan.items.filter((i) => explained.accepted.includes(i.key)).map((i) => ({ key: i.key, why: i.why, evidenceRefs: null })),
    },
    howTos: howTos.map((h) => ({ key: h.key, steps: h.final })),
    points: narrative.points,
    summary: summary?.final ? { text: summary.final, source: summary.source } : null,
  };

  return { business: b, raw, final, rawChecks: checkCase(raw), finalChecks: checkCase(final), malformed };
}
