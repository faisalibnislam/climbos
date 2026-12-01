import { scoreLead, SCORE_BONUS, SCORE_WEIGHTS, type ScoreFactor, type ScoreInput, type ScoreProfile } from "../score";

// Lead scoring that learns (stage 2b): once a workspace has enough outcomes
// (about 50 replies, meetings or wins), logistic regression learns how much
// each of the fixed score's factors matters for this team. It is shown next
// to the fixed score with its reasons; the owner chooses which one ranks.

export const MIN_POSITIVE_OUTCOMES = 50;
const FACTORS = [...Object.keys(SCORE_WEIGHTS), ...Object.keys(SCORE_BONUS)] as ScoreFactor[];

export type LearnedModel = { factors: ScoreFactor[]; weights: number[]; bias: number; examples: number; positives: number; trainedAt: string };
export type Outcome = { input: ScoreInput; won: boolean };
export type LearnedScore = { score: number; reasons: { factor: ScoreFactor; effect: number; text: string }[] };

/** Each factor's share of its points (0 to 1), from the fixed score's reasons. */
export function features(input: ScoreInput, profile: ScoreProfile): number[] {
  const reasons = scoreLead(input, profile).reasons;
  return FACTORS.map((f) => {
    const r = reasons.find((x) => x.factor === f);
    return r && r.max ? r.points / r.max : 0;
  });
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

/** Null until there are enough outcomes of both kinds. Batch gradient descent with a small L2 penalty. */
export function trainLeadModel(outcomes: Outcome[], profile: ScoreProfile, opts: { minPositives?: number; epochs?: number; rate?: number; l2?: number; now?: () => Date } = {}): LearnedModel | null {
  const positives = outcomes.filter((o) => o.won).length;
  const minPositives = opts.minPositives ?? MIN_POSITIVE_OUTCOMES;
  if (positives < minPositives || outcomes.length - positives < minPositives) return null;
  const X = outcomes.map((o) => features(o.input, profile));
  const y = outcomes.map((o) => (o.won ? 1 : 0));
  const w = FACTORS.map(() => 0);
  let b = 0;
  const rate = opts.rate ?? 0.5;
  const l2 = opts.l2 ?? 0.01;
  for (let e = 0; e < (opts.epochs ?? 600); e++) {
    const gw = w.map(() => 0);
    let gb = 0;
    for (let i = 0; i < X.length; i++) {
      const err = sigmoid(X[i]!.reduce((s, x, j) => s + x * w[j]!, b)) - y[i]!;
      X[i]!.forEach((x, j) => (gw[j]! += err * x));
      gb += err;
    }
    for (let j = 0; j < w.length; j++) w[j]! -= rate * (gw[j]! / X.length + l2 * w[j]!);
    b -= rate * (gb / X.length);
  }
  return { factors: FACTORS, weights: w.map((x) => Math.round(x * 1e4) / 1e4), bias: Math.round(b * 1e4) / 1e4, examples: outcomes.length, positives, trainedAt: (opts.now?.() ?? new Date()).toISOString() };
}

const LABEL: Record<string, string> = { category: "category", location: "location", size: "size", tech: "tools", email: "email found", phone: "phone found", website: "website", hiring: "hiring" };

/** The learned chance of a good outcome as 0-100, with the factors that moved it most. */
export function learnedScore(model: LearnedModel, input: ScoreInput, profile: ScoreProfile): LearnedScore {
  const x = features(input, profile);
  const z = x.reduce((s, v, j) => s + v * (model.weights[j] ?? 0), model.bias);
  const reasons = model.factors
    .map((f, j) => ({ factor: f, effect: x[j]! * (model.weights[j] ?? 0) }))
    .filter((r) => Math.abs(r.effect) >= 0.05)
    .sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))
    .slice(0, 3)
    .map((r) => ({ ...r, effect: Math.round(r.effect * 100) / 100, text: `${r.effect > 0 ? "Helps" : "Hurts"}: ${LABEL[r.factor] ?? r.factor} (learned from your outcomes)` }));
  return { score: Math.round(sigmoid(z) * 100), reasons };
}
