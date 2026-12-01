import { keepCited } from "../intel/opportunities";
import type { LocalModels } from "./types";

// Candidate problems by the tier's Qwen (intelligence step 1): given a
// company's fresh evidence and the team's offers, it names up to three
// problems the evidence points to, each with the offer it fits and the
// evidence ids it rests on. Checked in code: ids must be ones it was given
// (uncited problems are dropped), the offer must be one of the list word for
// word, and the problem must be short. Null on Macs without a language model.

const SCHEMA = {
  type: "object",
  properties: {
    problems: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: { problem: { type: "string", maxLength: 140 }, offer: { type: "string", maxLength: 80 }, evidence_ids: { type: "array", items: { type: "string" }, maxItems: 5 } },
        required: ["problem", "offer", "evidence_ids"],
      },
    },
  },
  required: ["problems"],
};
const SYSTEM =
  "You read public evidence about a company and name at most three business problems it points to, each matched to one of the offers listed (copied exactly) or an empty string when none fits. Cite the ids of the evidence each problem rests on. Use only the evidence; never invent facts. Answer only with JSON.";

export type LocalProblem = { problem: string; offer: string | null; evidenceIds: string[] };

export async function suggestProblems(
  models: LocalModels,
  input: { company: string; evidence: { id: string; text: string; date: string }[]; offers: string[] },
): Promise<LocalProblem[] | null> {
  if (!models.has.llm || !input.evidence.length) return null;
  const ids = new Map(input.evidence.map((e, i) => [`e${i + 1}`, e.id]));
  const lines = input.evidence.slice(0, 10).map((e, i) => `e${i + 1} (${e.date}): ${e.text.slice(0, 200)}`);
  const prompt = `Company: ${input.company}\n\nOffers:\n${input.offers.map((o) => `- ${o}`).join("\n") || "(none)"}\n\nEvidence:\n${lines.join("\n")}`;
  const r = await models.generateJson<{ problems?: { problem?: string; offer?: string; evidence_ids?: string[] }[] }>(prompt, SCHEMA, { system: SYSTEM, maxTokens: 400 });
  if (!r?.problems) return null;
  const offers = new Map(input.offers.map((o) => [o.trim().toLowerCase(), o]));
  const { kept } = keepCited(
    r.problems.map((p) => ({ text: String(p.problem ?? "").slice(0, 140), offer: String(p.offer ?? ""), evidence_ids: (p.evidence_ids ?? []).map((x) => ids.get(String(x).trim()) ?? "") })),
    new Set(input.evidence.map((e) => e.id)),
  );
  return kept
    .filter((p) => p.text.length >= 8)
    .map((p) => ({ problem: p.text.replace(/[.\s]+$/, ""), offer: offers.get(p.offer.trim().toLowerCase()) ?? null, evidenceIds: p.evidence_ids }));
}
