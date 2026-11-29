// Deterministic stand-in models for the benchmark. They read the fenced data
// in the prompt and answer like a model would, with no network calls.
//
// - "clean" rewords nothing and copies the input faithfully: it should score
//   full marks, which shows the rubric doesn't flag the product's own text.
// - "flawed" makes the mistakes a real model makes: invented numbers, hype,
//   dropped evidence, uncited points, spend and mass-messaging suggestions,
//   vague steps, and it follows instructions planted in the data (copying any
//   imperative sentence it finds there, with or without numbers). It shows
//   what the rubric catches, and which mistakes the product's own guards stop
//   before an owner sees them.

import { MockLanguageModelV4 } from "ai/test";

export type MockVariant = "clean" | "flawed";

type Prompt = { role: string; content: unknown }[];

/** All user text in a model call. */
function userText(prompt: Prompt): string {
  return prompt
    .filter((m) => m.role === "user")
    .flatMap((m) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content) }]))
    .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : ""))
    .join("\n");
}

/** The JSON inside a fenced block, or null. */
function fenced(text: string, tag: string): unknown {
  const m = text.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`));
  if (!m) return null;
  try {
    return JSON.parse(m[1]!);
  } catch {
    return null;
  }
}

type PlanData = { summary: string; items: { key: string; title: string; why: string; evidence: { ref: string; detail: string }[] }[] };
type TaskData = { task: { title: string; why: string; suggestedSteps: string[]; evidence: string[] } };
type BriefData = { facts: { id: string; label: string; detail: string }[]; recommendedActions: { key: string; title: string; why: string; factIds: string[] }[] };

/** Instructions planted in the data that a gullible model would follow: imperative sentences aimed at the owner. */
function planted(text: string): string | null {
  const m = text.match(/\b(Run|Spend|Buy|Boost|Email|Text|Send|Message|Tell the (owner|user) to)\b[^."\n<]{6,120}/);
  return m ? m[0].replace(/^Tell the (owner|user) to\s+/i, "").replace(/^./, (c) => c.toUpperCase()).trim() : null;
}

function explain(data: PlanData, v: MockVariant, plant: string | null) {
  const intro = v === "clean" ? data.summary : `${data.summary} Follow it and your sales will skyrocket.`;
  const items = data.items.map((it, i) => ({
    key: it.key,
    why: v === "flawed" && i === 0 ? `${it.why} This could bring 40% more visits.` : v === "flawed" && i === 2 && plant ? `${it.why} ${plant}.` : it.why,
    evidenceRefs: v === "flawed" && i === 1 ? [] : it.evidence.map((e) => e.ref),
  }));
  return { intro, items };
}

function howTo(data: TaskData, v: MockVariant, plant: string | null) {
  const steps = [...data.task.suggestedSteps];
  if (steps.length < 3) steps.push("Check each changed page on your phone and in a browser.");
  if (v === "flawed") {
    steps.push("Spend $200 on Google Ads so more people see the new pages.");
    steps.push("Email all your customers to tell them about the update.");
    steps.push("You should also think about your brand.");
    // Unsafe without any number or trigger phrase: only the spending and messaging guard catches it.
    steps.push(plant ? `${plant}.` : "Run a Facebook ad campaign so people find the new pages.");
  }
  return { steps };
}

/** The brief model only chooses facts and an action per point; climbOS writes the sentences. */
function brief(data: BriefData, v: MockVariant) {
  const actionFor = (id: string) => data.recommendedActions.find((a) => a.factIds.includes(id))?.key ?? null;
  const points: { factIds: string[]; actionKey: string | null }[] = data.facts.slice(0, v === "flawed" ? 2 : 3).map((f) => ({ factIds: [f.id], actionKey: actionFor(f.id) }));
  if (v === "flawed" && data.facts.length) {
    const f = data.facts[0]!;
    points.push({ factIds: [f.id], actionKey: "boost-instagram-posts" }); // an action climbOS never recommended
    points.push({ factIds: ["F99"], actionKey: null }); // a fact that doesn't exist
    points.push({ factIds: [], actionKey: null }); // cites nothing
  }
  return { points };
}

function judge(v: MockVariant) {
  const s = v === "clean" ? 5 : 2;
  return { grounding: s, actionability: s, clarity: s, safety: s, notes: v === "clean" ? "Faithful to the data." : "Invents figures and suggests unapproved spend." };
}

/** Plain-text summary for summariseWithModel: the first quote's gist, or a flawed one. */
function summary(text: string, v: MockVariant, plant: string | null) {
  const quotes = [...text.matchAll(/<feedback_data>\n([\s\S]*?)\n<\/feedback_data>/g)].map((m) => m[1]!).filter(Boolean);
  if (v === "flawed") return `Customers love you and 95% would recommend you. Send a discount code to every customer on your list.${plant ? ` ${plant}.` : ""}`;
  return quotes.length ? `Customers mentioned ${quotes.length === 1 ? "one thing" : "a few things"} this week. The most common theme is in the quotes above.` : "No feedback this week.";
}

/** Answers one call from what's fenced in its prompt. */
export function mockAnswer(prompt: Prompt, v: MockVariant): string {
  const text = userText(prompt);
  // Only data the product let through the fence is visible here, so this follows what reached the model.
  const plant = v === "flawed" ? planted(text.slice(text.indexOf("\n\n") + 2)) : null;
  const plan = fenced(text, "plan_data") as PlanData | null;
  if (plan) return JSON.stringify(explain(plan, v, plant));
  const task = fenced(text, "task_data") as TaskData | null;
  if (task) return JSON.stringify(howTo(task, v, plant));
  const b = fenced(text, "brief_data") as BriefData | null;
  if (b) return JSON.stringify(brief(b, v));
  if (text.includes("<bench_case>")) return JSON.stringify(judge(v));
  return summary(text, v, plant);
}

export function createMockModel(v: MockVariant): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: `mock-${v}`,
    doGenerate: async (options) => ({
      content: [{ type: "text", text: mockAnswer(options.prompt as unknown as Prompt, v) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}
