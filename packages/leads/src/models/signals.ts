import { classifyHeadline, type NewsClass } from "../signals-news";
import type { LocalModels } from "./types";
import { dot } from "./vectors";

// News and job posts against signal prototypes (stage 2b): a headline becomes
// a signal only when it is nearer one kind's examples than the plain-news
// examples by a margin, and above a floor. The rules (signals-news.ts
// classifyHeadline) stay the reference; the quality gate decides which wins.

export type SignalKind = NewsClass | "hiring";
export type SignalVerdict = { kind: SignalKind | null; score: number; margin: number; source: "rules" | "e5" };

export const SIGNAL_PROTOTYPES: Record<SignalKind | "other", string[]> = {
  funding: [
    "Company raises $20 million in Series B funding",
    "Startup closes seed round led by venture capital firm",
    "Firm secures new investment from private equity",
    "Company announces growth financing to expand",
    "Raised capital in an oversubscribed funding round",
  ],
  expansion: [
    "Company opens a new office in London",
    "Firm expands into the German market",
    "Company acquires competitor to grow",
    "Opening of our new location downtown",
    "Business launches operations in a new country",
  ],
  leadership: [
    "Company appoints new Chief Executive Officer",
    "Firm names new Chief Financial Officer",
    "Jane Doe joins as Vice President of Sales",
    "Board announces new chair",
    "Promoted to partner at the firm",
  ],
  launch: [
    "Company launches new product for small businesses",
    "Introducing our new platform",
    "Firm unveils new service",
    "Now available: the latest version of our app",
    "Company releases new feature",
  ],
  partnership: [
    "Company partners with Microsoft",
    "Firm announces strategic partnership",
    "Company signs agreement with new client",
    "Selected as supplier for major contract",
    "Joins forces with industry leader",
  ],
  hiring: [
    "We are hiring sales leaders",
    "Company plans to hire 200 new employees",
    "Join our growing team: open positions",
    "Recruiting engineers as it doubles headcount",
  ],
  other: [
    "Company wins industry award",
    "Our team at the annual conference",
    "Five tips for better marketing",
    "Happy holidays from all of us",
    "Thoughts on the future of the industry",
    "Webinar recording now online",
    "Case study: how a client saved time",
    "Celebrating ten years in business",
    "Court ruling in landmark case",
    "Charity fundraiser success",
  ],
};

/** Set on the quality gate's tuning half (2026-12-01); see evaluate.ts. */
export const SIGNAL_FLOOR = 0.84;
export const SIGNAL_MARGIN = 0.04;

/** The rules' kind for a headline: classifyHeadline's first class, else none. */
export function rulesSignal(headline: string): SignalVerdict {
  const classes = classifyHeadline(headline);
  return { kind: classes[0] ?? null, score: classes.length ? 1 : 0, margin: 0, source: "rules" };
}

/** How the step runs in enrichment: the rules' kind when they have one, else the model's (the gate's best mix). */
export function combinedSignal(rules: SignalVerdict, model: SignalVerdict | null): SignalVerdict {
  return rules.kind || !model?.kind ? rules : model;
}

export class SignalClassifier {
  private protos: { kind: SignalKind | "other"; v: number[] }[] | null = null;
  constructor(private models: LocalModels, private floor = SIGNAL_FLOOR, private margin = SIGNAL_MARGIN) {}

  private async ready() {
    if (this.protos) return this.protos;
    const entries = Object.entries(SIGNAL_PROTOTYPES).flatMap(([kind, texts]) => texts.map((t) => ({ kind: kind as SignalKind | "other", t })));
    const vs = await this.models.embed(entries.map((e) => `query: ${e.t}`));
    this.protos = entries.map((e, i) => ({ kind: e.kind, v: vs[i]! }));
    return this.protos;
  }

  async classify(headlines: string[]): Promise<SignalVerdict[]> {
    if (!headlines.length) return [];
    if (!this.models.has.embed) return headlines.map(rulesSignal);
    const protos = await this.ready();
    const vs = await this.models.embed(headlines.map((h) => `query: ${h}`));
    return vs.map((v) => {
      const best = new Map<string, number>();
      for (const p of protos) best.set(p.kind, Math.max(best.get(p.kind) ?? -1, dot(v, p.v)));
      const other = best.get("other") ?? 0;
      let kind: SignalKind | null = null;
      let score = 0;
      for (const [k, s] of best) if (k !== "other" && s > score) [kind, score] = [k as SignalKind, s];
      const margin = score - other;
      const ok = score >= this.floor && margin >= this.margin;
      return { kind: ok ? kind : null, score: Math.round(score * 1000) / 1000, margin: Math.round(margin * 1000) / 1000, source: "e5" as const };
    });
  }
}
